#include <AP_gtest.h>

#include <AP_HAL/AP_HAL.h>

#include <AC_ShowManager/ShowStreamReader.h>
#include <AC_ShowManager/ShowLightPlayer.h>

#include <vector>
#include <string.h>
#include <time.h>
#include <unistd.h>

const AP_HAL::HAL& hal = AP_HAL::get_HAL();

// ------------------------------------------------------------------ //
// byte writers (v3 file construction helpers, mirrored from the parser
// test so this file stays self-contained)
static void put_u8(std::vector<uint8_t> &b, uint8_t v) { b.push_back(v); }
static void put_u16(std::vector<uint8_t> &b, uint16_t v)
{
    b.push_back(v & 0xff);
    b.push_back((v >> 8) & 0xff);
}
static void put_u32(std::vector<uint8_t> &b, uint32_t v)
{
    for (int i = 0; i < 4; i++) {
        b.push_back((v >> (8 * i)) & 0xff);
    }
}
static void put_i16(std::vector<uint8_t> &b, int16_t v) { put_u16(b, (uint16_t)v); }
static void put_i32(std::vector<uint8_t> &b, int32_t v) { put_u32(b, (uint32_t)v); }

// v3 36-byte header with 'n_segments' declared in segment_count; the caller
// appends that many 12-byte segment entries before the frames.  The counts
// and the CRC are patched by finalise(); the stored crc32 is the last 4
// bytes, at absolute 36..39.  absolute offsets of the patched fields:
//   12 frame_count, 16 position_count, 20 light_count, 32 segment_count,
//   36 crc32
static std::vector<uint8_t> build_v3(uint32_t duration_ms, uint8_t n_segments = 0)
{
    std::vector<uint8_t> b;
    b.insert(b.end(), {'S', 'H', 'O', 'W'});
    put_u8(b, ShowFile::FORMAT_VERSION);
    put_u8(b, 0);
    put_u16(b, 7);
    put_u32(b, duration_ms);
    put_u32(b, 0);              // frame_count    (patched by finalise)
    put_u32(b, 0);              // position_count (patched by finalise)
    put_u32(b, 0);              // light_count    (patched by finalise)
    put_u32(b, 0);              // event_count
    put_u32(b, 0);              // max_dev_um
    put_u8(b, n_segments);      // segment_count
    b.insert(b.end(), 3, 0);    // reserved
    b.insert(b.end(), 4, 0);    // crc32 (patched by finalise)
    return b;
}

// 12-byte segment table entry (name[4] | start_ms | end_ms), inside the
// CRC span: it sits between the header and the event stream
static void put_segment(std::vector<uint8_t> &b, const char *name,
                        uint32_t start_ms, uint32_t end_ms)
{
    for (int i = 0; i < 4; i++) {
        put_u8(b, (uint8_t)name[i]);
    }
    put_u32(b, start_ms);
    put_u32(b, end_ms);
}

// 17-byte position frame
static void put_position(std::vector<uint8_t> &b, uint32_t t_ms, int32_t x)
{
    put_u8(b, ShowFile::EVENT_POSITION);
    put_u32(b, t_ms);
    put_i32(b, x);
    put_i32(b, 0);
    put_i32(b, -5000);
}

// 8-byte light frame (overall colour; v3 has no per-pixel index)
static void put_light(std::vector<uint8_t> &b, uint32_t t_ms, uint8_t r)
{
    put_u8(b, ShowFile::EVENT_LIGHT);
    put_u32(b, t_ms);
    put_u8(b, r);
    put_u8(b, 0);
    put_u8(b, 0);
}

// 13-byte EVENT_ACTION frame (type 3: code u16, p1/p2/p3 i16)
static void put_event(std::vector<uint8_t> &b, uint32_t t_ms, uint16_t code,
                      int16_t p1, int16_t p2, int16_t p3)
{
    put_u8(b, ShowFile::EVENT_ACTION);
    put_u32(b, t_ms);
    put_u16(b, code);
    put_i16(b, p1);
    put_i16(b, p2);
    put_i16(b, p3);
}

// n_event is the third count in the header's frame_count invariant
// (frame_count == position_count + light_count + event_count); the previous
// two-argument form left event_count at 0, which the parser rejects as soon
// as a file carries an EVENT_ACTION frame
static void finalise(std::vector<uint8_t> &b, uint32_t n_pos, uint32_t n_light,
                     uint32_t n_event = 0)
{
    const uint32_t n_frames = n_pos + n_light + n_event;
    for (int i = 0; i < 4; i++) {
        b[12 + i] = (n_frames >> (8 * i)) & 0xff;   // frame_count
        b[16 + i] = (n_pos >> (8 * i)) & 0xff;      // position_count
        b[20 + i] = (n_light >> (8 * i)) & 0xff;    // light_count
        b[24 + i] = (n_event >> (8 * i)) & 0xff;    // event_count
    }
    const uint32_t crc = ShowFileParser::crc_accumulate(b.data(), b.size(), 0, 0);
    for (int i = 0; i < 4; i++) {
        b[4 + ShowFile::CRC_OFFSET + i] = (crc >> (8 * i)) & 0xff;
    }
}

// n position frames at 10ms spacing plus one light frame near the end
static std::vector<uint8_t> make_file(uint32_t n_pos, uint32_t duration_ms)
{
    std::vector<uint8_t> b = build_v3(duration_ms);
    for (uint32_t i = 0; i < n_pos; i++) {
        put_position(b, i * 10, (int32_t)(i * 100));
    }
    put_light(b, duration_ms - 1, 255);
    finalise(b, n_pos, 1);
    return b;
}

// same as make_file() but with a real 12-byte segment entry between the
// header and the frames (segment_count == 1), so the file exercises the
// table the reader must skip
static std::vector<uint8_t> make_file_with_segment(uint32_t n_pos, uint32_t duration_ms)
{
    std::vector<uint8_t> b = build_v3(duration_ms, 1);
    put_segment(b, "TAKE", 0, duration_ms / 2);
    for (uint32_t i = 0; i < n_pos; i++) {
        put_position(b, i * 10, (int32_t)(i * 100));
    }
    put_light(b, duration_ms - 1, 255);
    finalise(b, n_pos, 1);
    return b;
}

// same as make_file() but with the v3 header fidelity metadata set: the flags
// byte (absolute offset 5) and max_dev_um (absolute 28..31).  Both sit inside
// the CRC span, so they are patched before finalise() computes the checksum.
static std::vector<uint8_t> make_file_with_metadata(uint8_t flags, uint32_t max_dev_um,
                                                    uint32_t n_pos = 10,
                                                    uint32_t duration_ms = 1000)
{
    std::vector<uint8_t> b = build_v3(duration_ms);
    b[5] = flags;
    for (int i = 0; i < 4; i++) {
        b[28 + i] = (max_dev_um >> (8 * i)) & 0xff;
    }
    for (uint32_t i = 0; i < n_pos; i++) {
        put_position(b, i * 10, (int32_t)(i * 100));
    }
    put_light(b, duration_ms - 1, 255);
    finalise(b, n_pos, 1);
    return b;
}

// ------------------------------------------------------------------ //
// in-memory BlockSource with failure injection
class MemSource : public ShowStreamReader::BlockSource {
public:
    MemSource(const std::vector<uint8_t> &data) : _data(data) {}

    // fail the next 'n' read() calls, then recover
    void fail_next_reads(uint32_t n) { _fail_remaining = n; }
    // let the next 'ok' read() calls through, then fail the following 'n' and
    // recover; used to hit a read at a known point in the byte stream (e.g.
    // after the reader has repositioned past the header)
    void fail_after_reads(uint32_t ok, uint32_t n) { _fail_after = ok; _fail_remaining = n; }
    // fail every read() from now on
    void fail_forever() { _fail_forever = true; }
    // simulate the storage being cut short mid-playback: reads past
    // 'limit' return EOF
    void truncate(uint32_t limit) { _limit = limit; }
    uint32_t read_calls() const { return _read_calls; }
    uint32_t pos() const { return _pos; }

    bool open() override { _pos = 0; return true; }
    int32_t read(void *buf, uint32_t len) override
    {
        _read_calls++;
        if (_fail_after > 0) {
            _fail_after--;
        } else if (_fail_forever || _fail_remaining > 0) {
            if (_fail_remaining > 0) {
                _fail_remaining--;
            }
            return -1;
        }
        const uint32_t end = _limit < _data.size() ? _limit : _data.size();
        const uint32_t avail = end - _pos;
        const uint32_t n = avail < len ? avail : len;
        if (n == 0) {
            return 0;    // EOF
        }
        memcpy(buf, _data.data() + _pos, n);
        _pos += n;
        return (int32_t)n;
    }
    bool rewind() override { _pos = 0; return true; }
    void close() override {}

private:
    const std::vector<uint8_t> &_data;
    uint32_t _pos = 0;
    uint32_t _limit = 0xffffffffU;
    uint32_t _fail_remaining = 0;
    uint32_t _fail_after = 0;
    bool _fail_forever = false;
    uint32_t _read_calls = 0;
};

// ------------------------------------------------------------------ //

TEST(ShowStreamReader, VerifyGoodFile)
{
    std::vector<uint8_t> f = make_file(10, 1000);
    MemSource src(f);
    ShowStreamReader r;
    EXPECT_TRUE(r.load_and_verify(src));
    EXPECT_EQ(r.position_count(), 10U);
    EXPECT_EQ(r.light_count(), 1U);
    EXPECT_TRUE(r.loaded());
    r.close();
}

TEST(ShowStreamReader, VerifyBadCrc)
{
    std::vector<uint8_t> f = make_file(10, 1000);
    f[f.size() - 8] ^= 0x55;    // corrupt a payload byte
    MemSource src(f);
    ShowStreamReader r;
    EXPECT_FALSE(r.load_and_verify(src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::BAD_CRC);
    r.close();
}

// spec 6.8: the v3 header's declared maximum path deviation and its flags byte
// must be readable through the reader, because AC_ShowManager warns on flags
// bit0 and the SHOW log records both.
TEST(ShowStreamReader, ReportsFidelityMetadata)
{
    const uint32_t max_dev_um = 250000;
    std::vector<uint8_t> f = make_file_with_metadata(ShowFile::FLAG_POSITION_VERIFIED,
                                                     max_dev_um);
    MemSource src(f);
    ShowStreamReader r;
    ASSERT_TRUE(r.load_and_verify(src));
    EXPECT_EQ(r.max_dev_um(), max_dev_um);
    EXPECT_EQ(r.flags(), ShowFile::FLAG_POSITION_VERIFIED);
    EXPECT_NE(r.flags() & ShowFile::FLAG_POSITION_VERIFIED, 0);
    r.close();
}

// the input of the load-time flags WARNING decision (spec 6.8): a file whose
// tool did not declare "verified to epsilon" (bit0 clear) must be loadable and
// report that, because the file is warned about and NOT rejected.  A tool that
// declared no deviation at all (0) must report that too.
TEST(ShowStreamReader, ReportsMissingPositionVerifiedFlag)
{
    std::vector<uint8_t> f = make_file_with_metadata(0, 0);
    MemSource src(f);
    ShowStreamReader r;
    ASSERT_TRUE(r.load_and_verify(src));
    EXPECT_EQ(r.flags() & ShowFile::FLAG_POSITION_VERIFIED, 0);
    EXPECT_EQ(r.max_dev_um(), 0U);
    EXPECT_TRUE(r.loaded());
    r.close();
}

// a v3 file that really carries a segment table (segment_count == 1) must
// verify and play from the first frame after the table.  The parser is
// handed only the 40-byte header, so it cannot compare the declared table
// against a file length it does not know; the reader skips the table with
// magic + header + segment_count * SEGMENT_SIZE.
TEST(ShowStreamReader, VerifyGoodFileWithSegmentTable)
{
    const uint32_t dur = 1000;
    std::vector<uint8_t> f = make_file_with_segment(10, dur);
    // the table really is on disk, between the header and the event stream
    EXPECT_EQ(f.size(), (size_t)(ShowFile::SEGMENT_TABLE_OFFSET
                                 + ShowFile::SEGMENT_SIZE
                                 + 10 * ShowFile::POSITION_FRAME_SIZE
                                 + ShowFile::LIGHT_FRAME_SIZE));
    MemSource src(f);
    ShowStreamReader r;
    EXPECT_TRUE(r.load_and_verify(src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::NONE);
    EXPECT_EQ(r.segment_count(), 1);
    EXPECT_EQ(r.position_count(), 10U);
    EXPECT_EQ(r.light_count(), 1U);
    // playback starts at the first frame after the table, not inside it
    ASSERT_TRUE(r.start());
    const ShowFile::PositionFrame *frames = nullptr;
    uint16_t count = 0;
    ASSERT_TRUE(r.position_view(frames, count));
    ASSERT_GT(count, 0U);
    EXPECT_EQ(frames[0].t_ms, 0U);
    EXPECT_EQ(frames[0].x_mm, 0);
    r.close();
}

// truncation is still detected once the parser no longer checks the table:
// a header that declares a segment table the file does not carry must be
// rejected as TRUNCATED (the reader runs off the end while skipping it)
TEST(ShowStreamReader, RejectsSegmentTablePastEof)
{
    // 4 segments (48 bytes) declared, only 2 (24 bytes) present, nothing
    // after them: magic+header+table wants 88 bytes from a 64-byte file
    std::vector<uint8_t> f = build_v3(1000, 4);
    put_segment(f, "TAKE", 0, 500);
    put_segment(f, "LAND", 500, 1000);
    finalise(f, 0, 0);
    MemSource src(f);
    ShowStreamReader r;
    EXPECT_FALSE(r.load_and_verify(src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::TRUNCATED);
    r.close();
}

// multi-block playback: window must advance and stay evaluable
TEST(ShowStreamReader, PlaysAcrossBlocks)
{
    // ~3 blocks of position frames
    const uint32_t n = 3 * SHOW_STREAM_WINDOW_FRAMES + 10;
    const uint32_t dur = n * 10;
    std::vector<uint8_t> f = make_file(n, dur);
    MemSource src(f);
    ShowStreamReader r;
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.start());
    const ShowFile::PositionFrame *frames = nullptr;
    uint16_t count = 0;
    uint8_t last_playing = r.test_playing();
    bool saw_anchor = false;
    uint32_t t = 0;
    while (t < dur + 20) {
        r.update(t);
        ASSERT_TRUE(r.can_evaluate(t));
        ASSERT_TRUE(r.position_view(frames, count));
        ASSERT_GT(count, 0U);
        // window must bracket t (modulo EOF clamp)
        ASSERT_LE(frames[0].t_ms, t);
        if (r.test_playing() != last_playing) {
            saw_anchor = true;
            last_playing = r.test_playing();
        }
        t += 100;   // 10Hz control steps
    }
    EXPECT_TRUE(saw_anchor);
    EXPECT_TRUE(r.eof());
    r.close();
}

// light frames near a block boundary survive a window switch
TEST(ShowStreamReader, CarriesLightAcrossBlocks)
{
    const uint32_t n = SHOW_STREAM_WINDOW_FRAMES + 5;
    const uint32_t dur = n * 10;
    std::vector<uint8_t> f = make_file(n, dur);   // light at dur-1 ms
    MemSource src(f);
    ShowStreamReader r;
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.start());

    const ShowFile::LightEvent *lights = nullptr;
    uint16_t count = 0;
    // push past the first block so a switch happens
    for (uint32_t t = 0; t <= (uint32_t)SHOW_STREAM_WINDOW_FRAMES * 10 + 100; t += 50) {
        r.update(t);
    }
    ASSERT_TRUE(r.light_view(lights, count));
    // the carried-over light (t = dur-1) must still be visible
    bool found = false;
    for (uint16_t i = 0; i < count; i++) {
        if (lights[i].t_ms == dur - 1) {
            found = true;
        }
    }
    EXPECT_TRUE(found);
    r.close();
}

// transient read failures must not stop playback (retry recovers)
TEST(ShowStreamReader, RecoversFromTransientReadFailure)
{
    const uint32_t n = 2 * SHOW_STREAM_WINDOW_FRAMES;
    const uint32_t dur = n * 10;
    std::vector<uint8_t> f = make_file(n, dur);
    MemSource src(f);
    ShowStreamReader r;
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.start());

    // after start, fail the refill reads a few times
    const uint32_t calls_before = src.read_calls();
    src.fail_next_reads(3);
    const ShowFile::PositionFrame *frames = nullptr;
    uint16_t count = 0;
    uint32_t t = 0;
    bool ever_exhausted = false;
    while (t < dur + 10) {
        r.update(t);
        if (!r.can_evaluate(t)) {
            ever_exhausted = true;
            break;
        }
        ASSERT_TRUE(r.position_view(frames, count));
        t += 100;
    }
    EXPECT_FALSE(ever_exhausted);
    EXPECT_GT(src.read_calls(), calls_before + 3);
    EXPECT_TRUE(r.eof());
    r.close();
}

// build a file whose first window is exactly SHOW_STREAM_WINDOW_FRAMES position
// frames, followed by a run of LIGHT frames and then the rest of the positions.
// The light run is longer than the SHOW_STREAM_IO_BUF staging buffer, so the
// first attempt at the second block parses lights only (no position frame yet)
// before it reaches the source
static std::vector<uint8_t> make_file_with_light_run_after_first_window(uint32_t n_lights)
{
    const uint32_t n = 2 * SHOW_STREAM_WINDOW_FRAMES;
    const uint32_t dur = n * 10;
    std::vector<uint8_t> b = build_v3(dur);
    for (uint32_t i = 0; i < SHOW_STREAM_WINDOW_FRAMES; i++) {
        put_position(b, i * 10, (int32_t)(i * 100));
    }
    for (uint32_t j = 0; j < n_lights; j++) {
        put_light(b, SHOW_STREAM_WINDOW_FRAMES * 10, (uint8_t)(j + 1));
    }
    for (uint32_t i = SHOW_STREAM_WINDOW_FRAMES; i < n; i++) {
        put_position(b, i * 10, (int32_t)(i * 100));
    }
    finalise(b, n, n_lights, 0);
    return b;
}

// A read error in the middle of filling a block must not discard the frames
// that attempt already parsed: their bytes are consumed from the staging buffer
// and the source has moved on, so no retry can ever re-parse them.  The header
// promises playback is unaffected by a failed refill, so this asserts frame
// continuity, not merely that the reader eventually reaches EOF.
TEST(ShowStreamReader, KeepsFrameContinuityAcrossTransientReadFailure)
{
    const uint32_t n = 2 * SHOW_STREAM_WINDOW_FRAMES;
    const uint32_t dur = n * 10;
    std::vector<uint8_t> f = make_file(n, dur);
    MemSource src(f);
    ShowStreamReader r;
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.start());

    // start() leaves the tail of the first read in the staging buffer, so the
    // first attempt at the second block parses those frames and only then hits
    // this failure
    src.fail_next_reads(1);

    const ShowFile::PositionFrame *frames = nullptr;
    uint16_t count = 0;
    std::vector<bool> seen(n, false);
    for (uint32_t t = 0; t <= dur + 500; t += 10) {
        r.update(t);
        if (!r.position_view(frames, count)) {
            continue;
        }
        for (uint16_t i = 0; i < count; i++) {
            const uint32_t idx = frames[i].t_ms / 10;
            if (idx < n) {
                seen[idx] = true;
            }
        }
    }
    uint32_t first_missing = n;
    uint32_t missing = 0;
    for (uint32_t i = 0; i < n; i++) {
        if (!seen[i]) {
            if (missing == 0) {
                first_missing = i;
            }
            missing++;
        }
    }
    EXPECT_EQ(missing, 0U)
        << missing << " authored position frames were skipped, starting at frame "
        << first_missing << " (t=" << first_missing * 10 << " ms)";
    EXPECT_TRUE(r.eof());
    r.close();
}

// The same failure can hit an attempt that has parsed only LIGHT frames: their
// block holds no position frame, so it cannot be promoted and the reader will
// come back to it.  Retrying must continue that block, not restart it, or the
// frames parsed before the error are thrown away.
TEST(ShowStreamReader, KeepsParsedLightsAcrossTransientReadFailure)
{
    // 100 lights: longer than the staging buffer, so the first attempt at the
    // second block parses lights only, and comfortably under the 128-frame cap
    const uint32_t n_lights = 100;
    std::vector<uint8_t> f = make_file_with_light_run_after_first_window(n_lights);
    MemSource src(f);
    ShowStreamReader r;
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.start());
    src.fail_next_reads(1);

    const ShowFile::LightEvent *lights = nullptr;
    uint16_t count = 0;
    std::vector<bool> seen(n_lights + 1, false);
    for (uint32_t t = 0; t <= 4000; t += 100) {
        r.update(t);
        if (!r.light_view(lights, count)) {
            continue;
        }
        for (uint16_t i = 0; i < count; i++) {
            if (lights[i].r >= 1 && lights[i].r <= n_lights) {
                seen[lights[i].r] = true;   // each light carries a unique colour
            }
        }
    }
    uint32_t missing = 0;
    for (uint32_t j = 1; j <= n_lights; j++) {
        if (!seen[j]) {
            missing++;
        }
    }
    EXPECT_EQ(missing, 0U) << missing << " of " << n_lights
                           << " light frames were discarded by the failed refill";
    r.close();
}

// The first IO-thread fill targets the PLAYING slot.  If that attempt yields
// nothing it must not hand the "first fill" privilege to the standby slot:
// nothing could ever be promoted from a standby block while the playing slot
// is empty, so ready_to_play()/can_evaluate() would say yes while
// position_view() stayed false for the whole show and the caller would hover.
// (Placed with the other threaded cases, which need the IO-thread waits below.)

// A block that holds no position frame can never be played, so the synchronous
// start() must not report success for one: the counts can now be non-zero with
// _block_count == 0 (a read error after only lights/events were parsed).
TEST(ShowStreamReader, StartRefusesWhenTheFirstBlockHasNoPositionFrame)
{
    const uint32_t n_pos = SHOW_STREAM_WINDOW_FRAMES;
    const uint32_t dur = n_pos * 10;
    std::vector<uint8_t> f = build_v3(dur);
    // 100 light frames is 800 bytes, more than the SHOW_STREAM_IO_BUF staging
    // buffer, so no single read can both exhaust them and reach a position
    // frame.  The array is also non-decreasing, which the whole-stream ordering
    // check requires.
    for (uint32_t j = 0; j < 100; j++) {
        put_light(f, 0, (uint8_t)(j + 1));
    }
    for (uint32_t i = 0; i < n_pos; i++) {
        put_position(f, i * 10, (int32_t)(i * 100));
    }
    finalise(f, n_pos, 100, 0);
    MemSource src(f);
    ShowStreamReader r;
    ASSERT_TRUE(r.load_and_verify(src));
    // The injection is relative to start(): its skip_header() takes two reads
    // (which are let through), the next read pulls in the 512 leading light
    // bytes and is consumed by the parse loop, and the read after that fails.
    // The attempt has already parsed those lights, so refill_block() returns 1
    // (not an IO error) with _block_count[0] == 0 - which makes the
    // `_block_count[0] == 0` guard, not the r < 0 test, the thing that refuses
    // start().  Removing that guard makes this test fail.
    src.fail_after_reads(3, 1);
    EXPECT_FALSE(r.start()) << "start() accepted a block with no position frame";
    EXPECT_FALSE(r.started());
    r.close();
}

// persistent read failure after the first block must exhaust
TEST(ShowStreamReader, ExhaustsOnPersistentFailure)
{
    const uint32_t n = 2 * SHOW_STREAM_WINDOW_FRAMES;
    const uint32_t dur = n * 10;
    std::vector<uint8_t> f = make_file(n, dur);
    MemSource src(f);
    ShowStreamReader r;
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.start());
    src.fail_forever();

    const ShowFile::PositionFrame *frames = nullptr;
    uint16_t count = 0;
    bool exhausted = false;
    // walk past the first window; the bytes start() left in the staging buffer
    // yield one short block, after which no refill ever succeeds
    for (uint32_t t = 0; t < 5 * SHOW_STREAM_WINDOW_FRAMES * 10; t += 100) {
        r.update(t);
        if (!r.can_evaluate(t)) {
            exhausted = true;
            break;
        }
        ASSERT_TRUE(r.position_view(frames, count));
    }
    EXPECT_TRUE(exhausted);
    r.close();
}

// EOF that arrives before the declared frame count (e.g. the storage was
// truncated mid-show on a frame boundary) must exhaust after the grace
// period, not clamp: the vehicle must not keep hovering on the last
// frame until the choreography duration has run out.
TEST(ShowStreamReader, ExhaustsOnPrematureEof)
{
    const uint32_t n = 3 * SHOW_STREAM_WINDOW_FRAMES + 10;   // ~3 blocks
    const uint32_t dur = n * 10;
    std::vector<uint8_t> f = make_file(n, dur);
    MemSource src(f);
    ShowStreamReader r;
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.start());
    // cut the file cleanly after 250 position frames (each 17 bytes, after
    // the 40-byte magic+header prefix): reads past that return EOF on
    // a frame boundary, so the reader sees a clean early EOF
    const uint32_t kept = 250;
    src.truncate(ShowFile::SEGMENT_TABLE_OFFSET + kept * ShowFile::POSITION_FRAME_SIZE);

    const ShowFile::PositionFrame *frames = nullptr;
    uint16_t count = 0;
    bool exhausted = false;
    // walk well past the truncated data + the 2s grace period
    for (uint32_t t = 0; t < dur + 6000; t += 100) {
        r.update(t);
        if (!r.can_evaluate(t)) {
            exhausted = true;
            break;
        }
        ASSERT_TRUE(r.position_view(frames, count));
    }
    EXPECT_TRUE(exhausted);
    r.close();
}


// microseconds elapsed on the host clock since 't0'
static int64_t real_us_since(const struct timespec &t0)
{
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    return (int64_t)(now.tv_sec - t0.tv_sec) * 1000000 +
           (now.tv_nsec - t0.tv_nsec) / 1000;
}

// Wait for the IO thread to have no refill in flight, on the real clock.
//
// hal.scheduler->delay() cannot be used to synchronise with the IO thread in
// a gtest/SITL binary: there the SITL scheduler has no SITL_State, so
// delay_microseconds() only pushes the simulated clock forward
// (Scheduler.cpp's stop_clock()) and neither sleeps nor yields - one timeout
// costs ~10us of wall time while advancing AP_HAL::millis() by a second.  The
// IO thread is a real pthread that has to be scheduled, so a wait driven by
// that clock lets can_evaluate()'s 2s grace expire before the thread has even
// started.  Poll the readiness condition with a host sleep instead.
static bool wait_io_idle(ShowStreamReader &r, uint32_t timeout_ms = 2000)
{
    struct timespec t0;
    clock_gettime(CLOCK_MONOTONIC, &t0);
    while (!r.test_io_idle()) {
        if (real_us_since(t0) >= (int64_t)timeout_ms * 1000) {
            return false;
        }
        usleep(100);
    }
    return true;
}

// Wait for the IO thread to have exited, on the real clock.  close()'s own
// wait is bounded and does not yield in this HAL, so a test that needs the
// thread gone has to poll for it rather than sleep for a guessed interval.
static bool wait_io_thread_exit(ShowStreamReader &r, uint32_t timeout_ms = 2000)
{
    struct timespec t0;
    clock_gettime(CLOCK_MONOTONIC, &t0);
    while (r.test_io_thread_alive()) {
        if (real_us_since(t0) >= (int64_t)timeout_ms * 1000) {
            return false;
        }
        usleep(100);
    }
    return true;
}

// threaded mode: refills happen on the IO thread; playback must start as
// soon as the first block is ready and run to EOF without exhaustion
TEST(ShowStreamReader, ThreadedPlaysToEof)
{
    const uint32_t n = 3 * SHOW_STREAM_WINDOW_FRAMES;
    const uint32_t dur = n * 10;
    std::vector<uint8_t> f = make_file(n, dur);
    MemSource src(f);
    ShowStreamReader r;
    r.enable_io_thread(true);
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.start());

    // wait for the first block (IO thread) then play through
    const ShowFile::PositionFrame *frames = nullptr;
    uint16_t count = 0;
    uint32_t t = 0;
    bool saw_data = false;
    bool exhausted = false;
    while (t < dur + 50) {
        r.update(t);
        // a timeout is a real failure: continuing would resurface it later as
        // the "no data / exhausted" symptom this wait exists to remove
        ASSERT_TRUE(wait_io_idle(r));
        if (r.ready_to_play()) {
            saw_data = true;
        }
        if (!r.can_evaluate(t)) {
            exhausted = true;
            break;
        }
        if (r.position_view(frames, count)) {
            ASSERT_GT(count, 0U);
        }
        t += 100;
    }
    EXPECT_TRUE(saw_data);
    EXPECT_FALSE(exhausted);
    EXPECT_TRUE(r.eof());
    r.close();
    // close() cannot force the thread to exit (bounded, non-yielding wait in
    // this HAL), and a thread that outlives the test would run against the
    // next test's reader, which reuses the same stack storage.  Wait for it.
    ASSERT_TRUE(wait_io_thread_exit(r));
}

// Regression for the close()/IO-thread race.  start() immediately followed by
// close() leaves the thread claimed but not yet scheduled.  Before the fix,
// close() believed there was nothing to wait for (_io_thread_alive was only
// set from inside the thread), returned without waiting and nulled _src, and
// the thread then faulted in _src->rewind() - in that state the only failure
// mode was the process dying (SIGSEGV in 100/100 runs pinned to one CPU).
// Once the thread is claimed before thread_create() that null dereference is
// gone, and close() must additionally leave the source alone while a thread is
// still alive: that is what the assertion below checks, and it fails without
// crashing if a live thread is left holding a nulled source.
TEST(ShowStreamReader, CloseImmediatelyAfterStartKeepsSourceAlive)
{
    const uint32_t n = SHOW_STREAM_WINDOW_FRAMES;
    std::vector<uint8_t> f = make_file(n, n * 10);
    MemSource src(f);
    ShowStreamReader r;
    r.enable_io_thread(true);
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.start());
    // deliberately no update()/wait_io_idle(): the IO thread has normally not
    // been scheduled yet at this point
    r.close();
    EXPECT_FALSE(r.started());
    EXPECT_FALSE(r.loaded());
    // the wait in close() is bounded and does not yield in this HAL, so the
    // thread is usually still alive here: a source it can still dereference
    // must not have been closed or nulled.  The check is conditional by
    // construction - if the thread won the race and exited first, close()
    // legitimately released the source, and the assertion would be vacuous.
    if (r.test_io_thread_alive()) {
        EXPECT_TRUE(r.test_has_source());
    }
    // ... and a thread that is still alive must observe the stop and exit
    ASSERT_TRUE(wait_io_thread_exit(r));
}

// start() must refuse to create a second IO thread while one from an earlier
// start() has not exited: close() cannot force that exit (the HAL has no
// join), so the two generations would share _src/_io/_last_refill_ms with no
// exclusion.  Failing to start is the safe outcome.
TEST(ShowStreamReader, SecondStartIsRefusedWhileTheIoThreadLives)
{
    const uint32_t n = SHOW_STREAM_WINDOW_FRAMES;
    std::vector<uint8_t> f = make_file(n, n * 10);
    MemSource src(f);
    ShowStreamReader r;
    r.enable_io_thread(true);
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.start());
    // the IO thread only exits once a stop has been requested, so it is alive
    ASSERT_TRUE(r.test_io_thread_alive());
    EXPECT_FALSE(r.start());      // must not create a second IO thread ...
    EXPECT_TRUE(r.started());     // ... and must not disturb the running one
    r.close();
    // the thread must observe the stop and exit before ~ShowStreamReader()
    ASSERT_TRUE(wait_io_thread_exit(r));
}

// load_and_verify() is public and, like start(), must not run against a live
// IO thread: it re-points _src and refills block 0 on the calling thread,
// while the thread is doing the same through the shared _io/_io_len/_io_pos.
// Both sides advance _io_len, so it can be pushed past the _io staging buffer
// and the next read length / end pointer go out of bounds.
TEST(ShowStreamReader, ReloadIsRefusedWhileTheIoThreadLives)
{
    const uint32_t n = SHOW_STREAM_WINDOW_FRAMES;
    std::vector<uint8_t> f = make_file(n, n * 10);
    MemSource src(f);
    MemSource src2(f);
    ShowStreamReader r;
    r.enable_io_thread(true);
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.start());
    ASSERT_TRUE(r.test_io_thread_alive());
    // must refuse, and must not touch the source it was handed
    EXPECT_FALSE(r.load_and_verify(src2));
    EXPECT_EQ(src2.pos(), 0U);
    r.close();
    ASSERT_TRUE(wait_io_thread_exit(r));
}

// ------------------------------------------------------------------ //
// v2 fixture and its CRC span (the two acceptance cases below are appended
// to the v3 cases above; the helpers stay local to this file)

// v2 stored crc32: span [4,28) union [32,EOF), same reflected polynomial
// 0xEDB88320, init 0, no final XOR.  Reimplemented here because the
// production crc_accumulate() knows only the v3 span (it skips [36,40)).
static void put_crc_v2(std::vector<uint8_t> &b)
{
    uint32_t crc = 0;
    for (size_t off = 0; off < b.size(); off++) {
        if (off < 4 || (off >= 28 && off < 32)) {
            continue;
        }
        crc ^= b[off];
        for (uint8_t i = 0; i < 8; i++) {
            crc = (crc >> 1) ^ (0xEDB88320 & -(crc & 1));
        }
    }
    for (int i = 0; i < 4; i++) {
        b[28 + i] = (crc >> (8 * i)) & 0xff;
    }
}

// a v2 file: 28 bytes of magic+header (version 2 at absolute byte 4), the
// stored crc32 at absolute 28..31, then 25-byte position frames and
// 9-byte light frames.  The firmware accepts only version 3.
static std::vector<uint8_t> make_v2_file()
{
    std::vector<uint8_t> b;
    b.insert(b.end(), {'S', 'H', 'O', 'W'});
    put_u8(b, 2);               // version 2
    put_u8(b, 0);               // flags
    put_u16(b, 7);              // drone_id
    put_u32(b, 1000);           // duration_ms
    put_u32(b, 2);              // frame_count
    put_u32(b, 1);              // position_count
    put_u32(b, 1);              // light_count
    put_u32(b, 0);              // event_count
    b.insert(b.end(), 4, 0);    // stored crc32 (patched below)
    // 25-byte position frame: type, t_ms, x/y/z i32 mm, vel i16 mm/s, yaw i16
    put_u8(b, 1);
    put_u32(b, 0);
    put_i32(b, 0);
    put_i32(b, 0);
    put_i32(b, -5000);
    put_i16(b, 0);
    put_i16(b, 0);
    put_i16(b, 0);
    put_i16(b, 0);
    // 9-byte light frame: type, t_ms, index, r/g/b
    put_u8(b, 2);
    put_u32(b, 999);
    put_u8(b, 0);
    put_u8(b, 255);
    put_u8(b, 0);
    put_u8(b, 0);
    put_crc_v2(b);
    return b;
}

// recompute the v3 stored crc32 after mutating the stream (the header
// counts are left as they are)
static void re_crc(std::vector<uint8_t> &b)
{
    const uint32_t crc = ShowFileParser::crc_accumulate(b.data(), b.size(), 0, 0);
    for (int i = 0; i < 4; i++) {
        b[4 + ShowFile::CRC_OFFSET + i] = (crc >> (8 * i)) & 0xff;
    }
}

// the firmware accepts only v3: a well-formed v2 file must be refused with
// UNSUPPORTED_VERSION, not parsed as if it were v3 (the frame sizes and
// the CRC span both differ).
TEST(ShowStreamReader, RejectsV2File)
{
    std::vector<uint8_t> f = make_v2_file();
    MemSource src(f);
    ShowStreamReader r;
    EXPECT_FALSE(r.load_and_verify(src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::UNSUPPORTED_VERSION);
    r.close();
}

// a frame that cannot be parsed while at least SHOW_MAX_FRAME_SIZE bytes
// are still buffered must be rejected as corrupt, NOT mistaken for a
// partial frame spanning a read boundary (which would wrongly let the
// load succeed).  The first frame parses, so the buffer really holds
// stream data when the corrupt frame is reached.
TEST(ShowStreamReader, RejectsCorruptFrame)
{
    std::vector<uint8_t> f = make_file(10, 1000);
    // unknown type byte on the second frame; the remaining frames (well
    // over SHOW_MAX_FRAME_SIZE bytes) still follow it
    const uint32_t corrupt_at = ShowFile::SEGMENT_TABLE_OFFSET + ShowFile::POSITION_FRAME_SIZE;
    f[corrupt_at] = 99;
    re_crc(f);      // keep the CRC valid so the frame walk is what rejects it
    MemSource src(f);
    ShowStreamReader r;
    EXPECT_FALSE(r.load_and_verify(src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::UNKNOWN_EVENT);
    r.close();
}

// ------------------------------------------------------------------ //
// v3 EVENT_ACTION delivery (spec 6.5): each typed action must reach the
// caller exactly once, including when its frame sits in a window that is
// switched away from before the event comes due.

// collector for the event callback; records the payload as well as the
// identity so the frame contents can be pinned, not just the count
struct EventSink {
    uint32_t t_ms[32];
    uint32_t codes[32];
    int16_t p1[32];
    int16_t p2[32];
    int16_t p3[32];
    uint16_t n;
};

static bool collect_event(const ShowFile::Event &ev, void *arg)
{
    EventSink *s = (EventSink *)arg;
    if (s->n < 32) {
        s->t_ms[s->n] = ev.t_ms;
        s->codes[s->n] = ev.code;
        s->p1[s->n] = ev.p1;
        s->p2[s->n] = ev.p2;
        s->p3[s->n] = ev.p3;
        s->n++;
    }
    return true;
}

// v3 file with n_pos position frames at 10 ms spacing plus a PAIR of
// EVENT_ACTION frames at every event time (offset + k * period) that falls
// inside the position span.  The pair shares one t_ms and two consecutive
// codes, which is what pins "a same-t_ms event is delivered in frame
// order".  The vectors describe the exact stream order the reader must
// reproduce; the position frames are interleaved in the same t_ms order so
// the file stays a well-formed time-ordered stream.
static std::vector<uint8_t> make_file_with_events(uint32_t n_pos, uint32_t duration_ms,
                                                  uint32_t event_period_ms, uint32_t event_offset_ms,
                                                  std::vector<uint32_t> &ev_times,
                                                  std::vector<uint16_t> &ev_codes)
{
    std::vector<uint8_t> b = build_v3(duration_ms);
    uint32_t next_event = event_offset_ms;
    uint32_t k = 0;
    for (uint32_t i = 0; i < n_pos; i++) {
        const uint32_t t = i * 10;
        while (next_event <= t && next_event < duration_ms) {
            for (uint16_t j = 0; j < 2; j++) {
                const uint16_t code = (uint16_t)(0x0100 + 2 * k + j);
                put_event(b, next_event, code, (int16_t)k, (int16_t)j, 0);
                ev_times.push_back(next_event);
                ev_codes.push_back(code);
            }
            k++;
            next_event += event_period_ms;
        }
        put_position(b, t, (int32_t)(i * 100));
    }
    finalise(b, n_pos, 0, (uint32_t)ev_times.size());
    return b;
}

TEST(ShowStreamReader, DeliversEachEventExactlyOnce)
{
    const uint32_t n = 2 * SHOW_STREAM_WINDOW_FRAMES;
    const uint32_t dur = n * 10;
    std::vector<uint32_t> times;
    std::vector<uint16_t> codes;
    std::vector<uint8_t> f = make_file_with_events(n, dur, 500, 0, times, codes);
    ASSERT_EQ(times.size(), 12U);       // 6 event times over 2.56 s, in pairs
    MemSource src(f);
    ShowStreamReader r;
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.start());

    EventSink sink {};
    uint32_t t = 0;
    while (t <= dur) {
        r.update(t);
        r.event_view(t, collect_event, &sink);
        t += 10;
    }
    ASSERT_EQ(sink.n, times.size());
    // every code appears exactly once
    for (uint16_t i = 0; i < sink.n; i++) {
        uint16_t repeats = 0;
        for (uint16_t j = 0; j < sink.n; j++) {
            if (sink.codes[j] == sink.codes[i]) {
                repeats++;
            }
        }
        EXPECT_EQ(repeats, 1) << "code " << sink.codes[i] << " fired " << repeats << " times";
    }
    // ... and all of them fired in frame order (non-decreasing t_ms, and a
    // same-t_ms pair in the order it appears in the file)
    for (uint16_t i = 1; i < sink.n; i++) {
        EXPECT_LE(sink.t_ms[i - 1], sink.t_ms[i]);
    }
    for (uint16_t i = 0; i < sink.n; i++) {
        EXPECT_EQ(sink.t_ms[i], times[i]) << "event " << i << " out of frame order";
        EXPECT_EQ(sink.codes[i], codes[i]) << "event " << i << " out of frame order";
    }
    r.close();
}

TEST(ShowStreamReader, FiredStateSurvivesWindowSwitch)
{
    // 3 windows of position frames (1280 ms each) and an event pair at
    // 1250/2450/3650 ms: inside its window, but after the last 100 ms
    // evaluation tick, so the switch to the next window happens before the
    // pair is due and the frames must be carried over rather than dropped.
    const uint32_t n = 3 * SHOW_STREAM_WINDOW_FRAMES;
    const uint32_t dur = n * 10;
    std::vector<uint32_t> times;
    std::vector<uint16_t> codes;
    std::vector<uint8_t> f = make_file_with_events(n, dur, 1200, 1250, times, codes);
    ASSERT_EQ(times.size(), 6U);        // 3 pairs
    MemSource src(f);
    ShowStreamReader r;
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.start());

    EventSink first {};
    uint32_t t = 0;
    bool saw_carry = false;
    while (t <= dur) {
        r.update(t);
        r.event_view(t, collect_event, &first);
        if (r.test_pending_event_count() > 0) {
            saw_carry = true;   // a not-yet-due pair migrated with the window
        }
        t += 100;
    }
    EXPECT_TRUE(saw_carry);
    ASSERT_EQ(first.n, times.size());
    for (uint16_t i = 0; i < first.n; i++) {
        EXPECT_EQ(first.t_ms[i], times[i]);
        EXPECT_EQ(first.codes[i], codes[i]);
    }

    // a second full pass over the same times must deliver nothing
    EventSink second {};
    t = 0;
    while (t <= dur) {
        r.update(t);
        r.event_view(t, collect_event, &second);
        t += 100;
    }
    EXPECT_EQ(second.n, 0U) << "events were re-delivered after a window switch";
    r.close();
}

TEST(ShowStreamReader, EventViewDeliversNothingBeforeItsTime)
{
    const uint32_t n = SHOW_STREAM_WINDOW_FRAMES;
    const uint32_t dur = n * 10;
    std::vector<uint32_t> times;
    std::vector<uint16_t> codes;
    // pairs at 0 ms and 1000 ms, both inside the single window
    std::vector<uint8_t> f = make_file_with_events(n, dur, 1000, 0, times, codes);
    ASSERT_EQ(times.size(), 4U);
    MemSource src(f);
    ShowStreamReader r;
    ASSERT_TRUE(r.load_and_verify(src));

    EventSink sink {};
    // the audit finding: event_view() must not read reader state before
    // start().  load_and_verify() has already buffered block 0, so without
    // the guard the 0 ms pair would be consumed and marked fired here.
    r.event_view(0, collect_event, &sink);
    EXPECT_EQ(sink.n, 0U) << "event_view delivered before start()";

    ASSERT_TRUE(r.start());
    // the first pair is due at t = 0, so it fires on the first tick ...
    r.event_view(0, collect_event, &sink);
    EXPECT_EQ(sink.n, 2U);
    // ... asking for the same time again must not re-deliver it ...
    r.event_view(0, collect_event, &sink);
    EXPECT_EQ(sink.n, 2U);
    // ... and no later pair may fire before its own time
    r.event_view(999, collect_event, &sink);
    EXPECT_EQ(sink.n, 2U);
    r.event_view(1000, collect_event, &sink);
    EXPECT_EQ(sink.n, 4U);
    r.close();
}

TEST(ShowStreamReader, UnknownEventCodeIsDeliveredForTheCallerToIgnore)
{
    // The reader does not know the tool's code space: it delivers every
    // well-formed event and leaves the "unknown code, warn once" policy to
    // AC_ShowManager.  This pins that contract.  0x4242 is not a firmware
    // builtin: 0x0100-0xFFFF is the tools/site custom range (ShowFile.h).
    std::vector<uint8_t> f = build_v3(1000);
    put_position(f, 0, 0);
    put_event(f, 0, 0x4242, 1, 2, 3);
    finalise(f, 1, 0, 1);
    MemSource src(f);
    ShowStreamReader r;
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_EQ(r.event_count(), 1U);
    EXPECT_EQ(r.test_event_count(0), 1U);   // parsed into the first block
    ASSERT_TRUE(r.start());
    EventSink sink {};
    r.event_view(0, collect_event, &sink);
    ASSERT_EQ(sink.n, 1U);
    EXPECT_EQ(sink.codes[0], 0x4242U);
    EXPECT_EQ(sink.p1[0], 1);
    EXPECT_EQ(sink.p2[0], 2);
    EXPECT_EQ(sink.p3[0], 3);
    r.close();
}

// Build the shape that used to lose events: position frames an exact
// multiple of SHOW_STREAM_WINDOW_FRAMES, followed by EVENT_ACTION frames that
// sit after the last position frame.  refill_block() stops as soon as it holds
// a full window of position frames, so those events are parsed into the NEXT
// block, which holds zero position frames.  Such a block can never become the
// playing window (the switch requires _block_count[_refilling] > 0) and
// event_view() only reads _pending_event + _event[_playing], so the events
// must be migrated somewhere reachable or they never fire at all.
static std::vector<uint8_t> make_file_with_trailing_events(uint32_t n_events)
{
    const uint32_t n = SHOW_STREAM_WINDOW_FRAMES;   // exactly one full window
    const uint32_t dur = n * 10;
    std::vector<uint8_t> b = build_v3(dur);
    for (uint32_t i = 0; i < n; i++) {
        put_position(b, i * 10, (int32_t)(i * 100));
    }
    for (uint32_t j = 0; j < n_events; j++) {
        // a show-end action set, all at t >= the last position frame
        put_event(b, dur, (uint16_t)(ShowFile::EVENT_CODE_CUSTOM_MIN + j),
                  1, 2, 3);
    }
    finalise(b, n, 0, n_events);
    return b;
}

TEST(ShowStreamReader, DeliversTrailingEventsWithNoPositionFrameOfTheirOwn)
{
    const uint32_t n_events = 2;
    const uint32_t dur = SHOW_STREAM_WINDOW_FRAMES * 10;
    std::vector<uint8_t> f = make_file_with_trailing_events(n_events);
    MemSource src(f);
    ShowStreamReader r;
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.start());

    // the trailing block is refilled on the first update; its events have to be
    // moved into the playing window, the only block event_view() reads besides
    // the pending array (which is where they must NOT go: it is emitted first,
    // so same-t_ms frames would come out in the wrong order - see
    // SameTimeEventsAcrossTheTailBoundaryKeepFrameOrder)
    r.update(0);
    EXPECT_EQ(r.test_event_count(r.test_playing()), n_events)
        << "trailing events were not moved into the playing window";

    EventSink sink {};
    for (uint32_t t = 0; t <= dur + 100; t += 10) {
        r.update(t);
        r.event_view(t, collect_event, &sink);
    }
    ASSERT_EQ(sink.n, n_events) << "trailing events after the last position frame were lost";
    for (uint16_t i = 0; i < sink.n; i++) {
        EXPECT_EQ(sink.t_ms[i], dur);
        EXPECT_EQ(sink.codes[i], (uint32_t)(ShowFile::EVENT_CODE_CUSTOM_MIN + i));
    }
    // exactly once: a second pass over the same times delivers nothing
    EventSink second {};
    for (uint32_t t = 0; t <= dur + 100; t += 10) {
        r.update(t);
        r.event_view(t, collect_event, &second);
    }
    EXPECT_EQ(second.n, 0U) << "trailing events were re-delivered";
    r.close();
}

TEST(ShowStreamReader, DeliversTrailingEventInAPartialFinalBlock)
{
    // The other trailing shape: the final block DOES hold position frames
    // (fewer than a full window) plus an event after the last position frame.
    // It is promoted normally, so its event must be delivered from the playing
    // window and must NOT be migrated early: anything moved into _pending_event
    // before the switch is wiped by the pending reset in switch_buffers_locked().
    const uint32_t n_pos = SHOW_STREAM_WINDOW_FRAMES + 5;
    const uint32_t dur = n_pos * 10;
    std::vector<uint8_t> f = build_v3(dur);
    for (uint32_t i = 0; i < n_pos; i++) {
        put_position(f, i * 10, (int32_t)(i * 100));
    }
    put_event(f, dur, ShowFile::EVENT_CODE_CUSTOM_MIN, 7, 8, 9);
    finalise(f, n_pos, 0, 1);
    MemSource src(f);
    ShowStreamReader r;
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.start());

    EventSink sink {};
    for (uint32_t t = 0; t <= dur + 100; t += 10) {
        r.update(t);
        r.event_view(t, collect_event, &sink);
    }
    ASSERT_EQ(sink.n, 1U) << "event in the promoted partial final block was lost";
    EXPECT_EQ(sink.t_ms[0], dur);
    EXPECT_EQ(sink.codes[0], (uint32_t)ShowFile::EVENT_CODE_CUSTOM_MIN);
    r.close();
}

TEST(ShowStreamReader, ThreadedDeliversTrailingEventsWithNoPositionFrameOfTheirOwn)
{
    // same shape with the refill on the IO thread: the migration has to happen
    // on the consuming thread under _sem, after the producer has stopped, so
    // that _pending_event keeps a single writer
    const uint32_t n_events = 1;
    const uint32_t dur = SHOW_STREAM_WINDOW_FRAMES * 10;
    std::vector<uint8_t> f = make_file_with_trailing_events(n_events);
    MemSource src(f);
    ShowStreamReader r;
    r.enable_io_thread(true);
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.start());

    EventSink sink {};
    bool io_idle_ok = true;
    for (uint32_t t = 0; t <= dur + 500; t += 10) {
        r.update(t);
        if (!wait_io_idle(r)) {
            io_idle_ok = false;
            break;
        }
        r.event_view(t, collect_event, &sink);
    }
    // no ASSERT before this point: an early return would leave the IO thread
    // running into the next test
    r.close();
    ASSERT_TRUE(wait_io_thread_exit(r));
    ASSERT_TRUE(io_idle_ok);
    ASSERT_EQ(sink.n, n_events) << "trailing events were lost with the IO thread refilling";
    EXPECT_EQ(sink.t_ms[0], dur);
    EXPECT_EQ(sink.codes[0], (uint32_t)ShowFile::EVENT_CODE_CUSTOM_MIN);
}

// The first IO-thread fill targets the PLAYING slot.  If that attempt yields
// nothing it must not hand the "first fill" privilege to the standby slot:
// nothing can ever be promoted from a standby block while the playing slot is
// empty, so ready_to_play()/can_evaluate() would say yes while position_view()
// stayed false for the whole show and the caller would hover forever.
TEST(ShowStreamReader, RecoversWhenTheFirstFillYieldsNothing)
{
    const uint32_t n = 3 * SHOW_STREAM_WINDOW_FRAMES;
    const uint32_t dur = n * 10;
    std::vector<uint8_t> f = make_file(n, dur);
    MemSource src(f);
    ShowStreamReader r;
    r.enable_io_thread(true);
    ASSERT_TRUE(r.load_and_verify(src));
    // load_and_verify() ends at EOF, so the first reads after start() are the
    // IO thread's: its skip_header() takes two, which the injection lets
    // through, and the third - the first read of its first refill_block() - is
    // the one that fails.  That attempt parses nothing and returns an IO error,
    // which is what the first fill must survive.  (Counting reads here would
    // pin the number of reads load_and_verify() makes, which is not what this
    // case is about: the injection is relative to start(), so any change to the
    // load pass keeps the same shape.)
    src.fail_after_reads(2, 1);
    ASSERT_TRUE(r.start());

    const ShowFile::PositionFrame *frames = nullptr;
    uint16_t count = 0;
    bool played_in_window = false;
    bool io_idle_ok = true;
    for (uint32_t t = 0; t < dur + 50; t += 100) {
        r.update(t);
        if (!wait_io_idle(r)) {
            io_idle_ok = false;
            break;
        }
        if (r.position_view(frames, count) && count > 0) {
            played_in_window = true;
            break;
        }
    }
    // no ASSERT before this point: an early return would leave the IO thread
    // running into the next test
    r.close();
    ASSERT_TRUE(wait_io_thread_exit(r));
    ASSERT_TRUE(io_idle_ok);
    EXPECT_TRUE(played_in_window)
        << "the reader stalled: the first fill failed and the playing slot was never filled";
}

// ------------------------------------------------------------------ //
// trailing LIGHT delivery: the same stranding shape as the trailing
// events, but the light track is consumed as an ordered array
// (ShowLightPlayer scans it forwards and holds the last sample at or
// before t), so where the rescued frames land in the sequence matters.

TEST(ShowStreamReader, DeliversTrailingLightWithNoPositionFrameOfItsOwn)
{
    // simplest trailing-light shape: exactly one window of position frames and
    // the show's final colour after the last position frame
    const uint32_t n = SHOW_STREAM_WINDOW_FRAMES;
    const uint32_t dur = n * 10;
    std::vector<uint8_t> f = build_v3(dur);
    for (uint32_t i = 0; i < n; i++) {
        put_position(f, i * 10, (int32_t)(i * 100));
    }
    put_light(f, dur, 255);
    finalise(f, n, 1, 0);
    MemSource src(f);
    ShowStreamReader r;
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.start());

    // the trailing block is refilled on the first update; its light has to be
    // reachable from the view, which the reader builds from the pending array
    // plus the playing window only
    r.update(0);
    const ShowFile::LightEvent *lights = nullptr;
    uint16_t count = 0;
    ASSERT_TRUE(r.light_view(lights, count))
        << "the trailing light never reached light_view()";
    uint16_t seen = 0;
    for (uint16_t i = 0; i < count; i++) {
        if (lights[i].t_ms == dur && lights[i].r == 255) {
            seen++;
        }
    }
    EXPECT_EQ(seen, 1U) << "the trailing light was carried more than once";

    // ... and it stays visible for the rest of the show
    bool found = false;
    for (uint32_t t = 0; t <= dur + 100; t += 10) {
        r.update(t);
        if (!r.light_view(lights, count)) {
            continue;
        }
        for (uint16_t i = 0; i < count; i++) {
            if (lights[i].t_ms == dur && lights[i].r == 255) {
                found = true;
            }
        }
    }
    EXPECT_TRUE(found) << "the trailing light disappeared again";
    r.close();
}

TEST(ShowStreamReader, AppliesTheAuthoredFinalColourFromATrailingLight)
{
    // Two windows of position frames, a mid-show colour inside the second
    // window and the show's final colour after the last position frame.  The
    // authored path ends on the final colour: the parsed path must too, which
    // means the rescued frame has to land at the END of the delivered track.
    const uint32_t n_pos = 2 * SHOW_STREAM_WINDOW_FRAMES;
    const uint32_t t_final = n_pos * 10;            // 2560, after the last position frame
    const uint32_t dur = t_final + 10;
    std::vector<uint8_t> f = build_v3(dur);
    for (uint32_t i = 0; i < n_pos; i++) {
        const uint32_t t = i * 10;
        if (t == 2000) {
            put_light(f, t, 10);                    // mid-show colour, in window 2
        }
        put_position(f, t, (int32_t)(i * 100));
    }
    put_light(f, t_final, 200);                     // the final colour, in the tail block
    finalise(f, n_pos, 2, 0);
    MemSource src(f);
    ShowStreamReader r;
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.start());

    const ShowFile::LightEvent *lights = nullptr;
    uint16_t count = 0;
    for (uint32_t t = 0; t <= dur + 400; t += 100) {
        r.update(t);
        if (!r.light_view(lights, count)) {
            continue;
        }
        // the track must stay in time order: ShowLightPlayer scans it forwards
        for (uint16_t i = 1; i < count; i++) {
            EXPECT_LE(lights[i - 1].t_ms, lights[i].t_ms)
                << "light track out of order at t=" << t;
        }
    }
    ASSERT_GT(count, 0U);
    EXPECT_EQ(lights[count - 1].t_ms, t_final)
        << "the trailing light is not the last sample of the track";
    EXPECT_EQ(lights[count - 1].r, 200);

    // and the player really applies it instead of holding the older colour
    ShowLightPlayer player;
    player.set_track(lights, count);
    uint8_t rr = 0, gg = 0, bb = 0;
    ASSERT_TRUE(player.evaluate(t_final + 100, rr, gg, bb));
    EXPECT_EQ(rr, 200) << "the authored final colour was not applied";
    r.close();
}

TEST(ShowStreamReader, SameTimeEventsAcrossTheTailBoundaryKeepFrameOrder)
{
    // event A is the last frame of the second position window, event B follows
    // the last position frame and lands in the never-played tail block, and
    // both carry the SAME t_ms: they must still be delivered in frame order
    const uint32_t n_pos = 2 * SHOW_STREAM_WINDOW_FRAMES;
    const uint32_t t_last = (n_pos - 1) * 10;       // 2550, the last position frame
    const uint32_t dur = t_last + 20;
    const uint16_t code_a = (uint16_t)ShowFile::EVENT_CODE_CUSTOM_MIN;
    const uint16_t code_b = (uint16_t)(ShowFile::EVENT_CODE_CUSTOM_MIN + 1);
    std::vector<uint8_t> f = build_v3(dur);
    for (uint32_t i = 0; i < n_pos; i++) {
        const uint32_t t = i * 10;
        if (t == t_last) {
            put_event(f, t, code_a, 1, 0, 0);
        }
        put_position(f, t, (int32_t)(i * 100));
    }
    put_event(f, t_last, code_b, 2, 0, 0);
    finalise(f, n_pos, 0, 2);
    MemSource src(f);
    ShowStreamReader r;
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.start());

    EventSink sink {};
    for (uint32_t t = 0; t <= dur + 100; t += 100) {
        r.update(t);
        r.event_view(t, collect_event, &sink);
    }
    ASSERT_EQ(sink.n, 2U);
    EXPECT_EQ(sink.t_ms[0], t_last);
    EXPECT_EQ(sink.t_ms[1], t_last);
    EXPECT_EQ(sink.codes[0], (uint32_t)code_a)
        << "same-t_ms events were reordered across the tail boundary";
    EXPECT_EQ(sink.codes[1], (uint32_t)code_b);
    r.close();
}

// ------------------------------------------------------------------ //
// load-time structural checks (spec 6.6): incremental checks performed as
// the stream is parsed, not in a whole-file pass.  These are the checks that
// earlier revisions only stated in a comment.  Each test rebuilds the CRC
// after editing, so a failure can only come from the structural check and
// not from the CRC pass.

TEST(ShowStreamReader, RejectsNonMonotonicPositionTimes)
{
    std::vector<uint8_t> b = build_v3(2000);
    put_position(b, 0, 0);
    put_position(b, 1000, 1000);
    put_position(b, 500, 2000);     // goes backwards
    finalise(b, 3, 0);
    re_crc(b);
    MemSource src(b);
    ShowStreamReader r;
    EXPECT_FALSE(r.load_and_verify(src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::BAD_TIME_ORDER);
    r.close();
}

TEST(ShowStreamReader, RejectsRepeatedPositionTime)
{
    // "strictly increasing": the same t twice is also a violation (the
    // segment length would be zero and the derived feedforward infinite)
    std::vector<uint8_t> b = build_v3(2000);
    put_position(b, 0, 0);
    put_position(b, 1000, 1000);
    put_position(b, 1000, 2000);
    finalise(b, 3, 0);
    re_crc(b);
    MemSource src(b);
    ShowStreamReader r;
    EXPECT_FALSE(r.load_and_verify(src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::BAD_TIME_ORDER);
    r.close();
}

// set the t_ms of the first frame of the second window in place.  The stream
// data lives in the caller's vector and MemSource reads through it, so mutating
// it after a load is how a playback-only failure is reached now that the load
// itself walks the whole file.
static void break_first_frame_of_block1(std::vector<uint8_t> &b, uint32_t t_ms)
{
    const uint32_t at = ShowFile::SEGMENT_TABLE_OFFSET
                        + SHOW_STREAM_WINDOW_FRAMES * ShowFile::POSITION_FRAME_SIZE;
    for (int i = 0; i < 4; i++) {
        b[at + 1 + i] = (uint8_t)((t_ms >> (8 * i)) & 0xff);
    }
}

TEST(ShowStreamReader, PlaybackRefillRejectsRepeatedTimeAcrossABlockBoundary)
{
    // The check state has to survive a refill, not just cover one block: this
    // compares the first frame of the second window against the last frame of
    // the first.  The file is valid when it is loaded (the whole-file walk
    // accepts it) and the second window is broken before start(), so the load
    // never sees it and the violation is first seen by the PLAYBACK refill.
    const uint32_t n = SHOW_STREAM_WINDOW_FRAMES;
    std::vector<uint8_t> b = build_v3(4000);
    for (uint32_t i = 0; i < n + 1; i++) {
        put_position(b, i * 10, (int32_t)(i * 100));
    }
    finalise(b, n + 1, 0);
    re_crc(b);

    // 1) the file as authored loads and its failure state is clean ...
    MemSource src(b);
    ShowStreamReader r;
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.loaded());
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::NONE);
    // (no close(): close() clears _loaded, and start() below re-parses through
    // the same source)

    // 2) ... the first frame of the second window now repeats the last time of
    // the first.  The load above would reject it now that it walks the whole
    // stream, so it is applied only after the load, and start() re-parses from
    // byte 0 (which is why the checks are reset there).
    break_first_frame_of_block1(b, (n - 1) * 10);

    // start() re-parses from byte 0 through the same source, so block 0 is
    // rebuilt from the unbroken frames and the standby refill is the first to
    // read the broken one
    ASSERT_TRUE(r.start());
    r.update(0);   // fills the standby block, which steps back in time
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::BAD_TIME_ORDER);
    r.close();
}

TEST(ShowStreamReader, RejectsNonMonotonicLightTimes)
{
    std::vector<uint8_t> b = build_v3(2000);
    put_position(b, 0, 0);
    put_position(b, 2000, 2000);
    put_light(b, 1000, 10);
    put_light(b, 500, 20);          // goes backwards
    finalise(b, 2, 2);
    re_crc(b);
    MemSource src(b);
    ShowStreamReader r;
    EXPECT_FALSE(r.load_and_verify(src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::BAD_TIME_ORDER);
    r.close();
}

TEST(ShowStreamReader, RejectsNonMonotonicEventTimes)
{
    // the event track is ordered too; a same-time pair is legitimate (the
    // exactly-once delivery contract covers events that share a t_ms), so
    // only a backwards step is a violation
    std::vector<uint8_t> b = build_v3(2000);
    put_position(b, 0, 0);
    put_position(b, 2000, 2000);
    put_event(b, 1000, 1, 0, 0, 0);
    put_event(b, 500, 2, 0, 0, 0);  // goes backwards
    finalise(b, 2, 0, 2);
    re_crc(b);
    MemSource src(b);
    ShowStreamReader r;
    EXPECT_FALSE(r.load_and_verify(src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::BAD_TIME_ORDER);
    r.close();
}

TEST(ShowStreamReader, RejectsFirstPositionFrameNotAtZero)
{
    std::vector<uint8_t> b = build_v3(2000);
    put_position(b, 100, 0);        // must be exactly t == 0
    put_position(b, 2000, 1000);
    finalise(b, 2, 0);
    re_crc(b);
    MemSource src(b);
    ShowStreamReader r;
    EXPECT_FALSE(r.load_and_verify(src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::BAD_FIRST_FRAME);
    r.close();
}

TEST(ShowStreamReader, AcceptsFirstLightFrameNotAtZero)
{
    // spec 5.3.5: the light track is not required to have a frame at t == 0.
    // The fixture used to put the light at 900 ms after a position frame at
    // 2000 ms, which is a cross-track inversion; the light now sits between two
    // position frames, so the same "no light at t=0" shape is exercised by a
    // legal stream.
    std::vector<uint8_t> b = build_v3(2000);
    put_position(b, 0, 0);
    put_light(b, 900, 10);
    put_position(b, 2000, 1000);
    finalise(b, 2, 1);
    re_crc(b);
    MemSource src(b);
    ShowStreamReader r;
    EXPECT_TRUE(r.load_and_verify(src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::NONE);
    r.close();
}

TEST(ShowStreamReader, SpeedGateRejectsAnImpliedSpeedOverTheLimit)
{
    // 10 m in 1 s = 10 m/s; gate at 5 m/s -> reject and say which segment
    std::vector<uint8_t> b = build_v3(2000);
    put_position(b, 0, 0);
    put_position(b, 1000, 10000);   // 10000 mm in 1000 ms
    finalise(b, 2, 0);
    re_crc(b);
    MemSource src(b);
    ShowStreamReader r;
    r.set_max_speed_mms(5000);      // 5 m/s
    EXPECT_FALSE(r.load_and_verify(src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::BAD_SPEED);
    EXPECT_EQ(r.failure_segment_index(), 1U);
    r.close();
}

TEST(ShowStreamReader, SpeedGateReportsTheSegmentThatTrippedIt)
{
    // three position segments; the third is the fast one
    std::vector<uint8_t> b = build_v3(3000);
    put_position(b, 0, 0);
    put_position(b, 1000, 1000);    // segment 1: 1 m/s
    put_position(b, 2000, 2000);    // segment 2: 1 m/s
    put_position(b, 3000, 20000);   // segment 3: 18 m/s
    finalise(b, 4, 0);
    re_crc(b);
    MemSource src(b);
    ShowStreamReader r;
    r.set_max_speed_mms(15000);
    EXPECT_FALSE(r.load_and_verify(src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::BAD_SPEED);
    EXPECT_EQ(r.failure_segment_index(), 3U);
    r.close();
}

TEST(ShowStreamReader, SpeedGateAcceptsAnImpliedSpeedUnderTheLimit)
{
    std::vector<uint8_t> b = build_v3(2000);
    put_position(b, 0, 0);
    put_position(b, 1000, 4000);    // 4 m/s
    finalise(b, 2, 0);
    re_crc(b);
    MemSource src(b);
    ShowStreamReader r;
    r.set_max_speed_mms(5000);
    EXPECT_TRUE(r.load_and_verify(src));
    r.close();
}

TEST(ShowStreamReader, SpeedGateOffWhenUnset)
{
    std::vector<uint8_t> b = build_v3(2000);
    put_position(b, 0, 0);
    put_position(b, 1000, 100000);  // 100 m/s, nonsense but the gate is off
    finalise(b, 2, 0);
    re_crc(b);
    MemSource src(b);
    ShowStreamReader r;
    EXPECT_TRUE(r.load_and_verify(src));
    r.close();
}

TEST(ShowStreamReader, SpeedGateUsesThe3DSegmentLength)
{
    // a purely vertical move must be gated too: dz = 10 m over 1 s in show
    // coords (z is up-positive)
    std::vector<uint8_t> b = build_v3(2000);
    put_u8(b, ShowFile::EVENT_POSITION);
    put_u32(b, 0);
    put_i32(b, 0); put_i32(b, 0); put_i32(b, 0);
    put_u8(b, ShowFile::EVENT_POSITION);
    put_u32(b, 1000);
    put_i32(b, 0); put_i32(b, 0); put_i32(b, 10000);
    finalise(b, 2, 0);
    re_crc(b);
    MemSource src(b);
    ShowStreamReader r;
    r.set_max_speed_mms(5000);
    EXPECT_FALSE(r.load_and_verify(src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::BAD_SPEED);
    r.close();
}

// The checks are per-load state: a reused reader must report the current
// load's failure, and a second start() (which re-parses from byte 0) must not
// compare the first frame against the previous run's last frame.
TEST(ShowStreamReader, LoadChecksRestartForEveryLoadAndStart)
{
    // load 1 ends on a time-order violation ...
    std::vector<uint8_t> bad = build_v3(2000);
    put_position(bad, 0, 0);
    put_position(bad, 1000, 1000);
    put_position(bad, 500, 2000);
    finalise(bad, 3, 0);
    re_crc(bad);
    MemSource bad_src(bad);
    ShowStreamReader r;
    EXPECT_FALSE(r.load_and_verify(bad_src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::BAD_TIME_ORDER);

    // ... and a second, good file must load and play cleanly on the same
    // reader instance
    std::vector<uint8_t> good = make_file(10, 1000);
    MemSource good_src(good);
    EXPECT_TRUE(r.load_and_verify(good_src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::NONE);
    EXPECT_TRUE(r.start());
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::NONE);

    // a second start() re-parses from byte 0; it must not compare frame 0
    // against the last frame of the previous run
    EXPECT_TRUE(r.start());
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::NONE);
    r.close();
}

// The format orders ONE stream by t_ms (ShowFile.h: "frame_count frames
// ordered by t_ms"), so no frame of any type may carry an earlier time than a
// frame already parsed.  Checking each track only against its own predecessor
// misses the cross-track inversion below: both tracks look ordered on their
// own, yet the light is dated before the position frame that precedes it.  Such
// a file reaches playback and makes ShowLightPlayer hold an earlier colour than
// the author wrote.
TEST(ShowStreamReader, RejectsACrossTrackTimeInversion)
{
    std::vector<uint8_t> b = build_v3(2000);
    put_position(b, 0, 0);
    put_position(b, 2000, 1000);
    put_light(b, 500, 10);          // earlier than the position frame before it
    finalise(b, 2, 1);
    re_crc(b);
    MemSource src(b);
    ShowStreamReader r;
    EXPECT_FALSE(r.load_and_verify(src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::BAD_TIME_ORDER);
    r.close();
}

// Equal t_ms across the tracks stays legal: ShowFile.h calls the stream merely
// "ordered by t_ms", and existing fixtures rely on a light and a position frame
// sharing one instant.
TEST(ShowStreamReader, AcceptsACrossTrackTimeTie)
{
    std::vector<uint8_t> b = build_v3(2000);
    put_position(b, 0, 0);
    put_position(b, 1000, 1000);
    put_light(b, 1000, 200);        // same instant as the position frame before it
    put_position(b, 2000, 2000);
    finalise(b, 3, 1);
    re_crc(b);
    MemSource src(b);
    ShowStreamReader r;
    EXPECT_TRUE(r.load_and_verify(src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::NONE);
    r.close();
}

// The load walk covers the WHOLE file, not only the first window: a violation
// in block k > 0 must be rejected before flight rather than discovered by the
// refill that reaches it during the show.
TEST(ShowStreamReader, RejectsATimeOrderViolationInALaterBlock)
{
    const uint32_t n = SHOW_STREAM_WINDOW_FRAMES;
    std::vector<uint8_t> b = build_v3(10000);
    for (uint32_t i = 0; i <= n; i++) {
        put_position(b, i * 10, (int32_t)(i * 100));
    }
    // first frame of block 1 steps back: block 0 on its own is perfectly ordered
    put_position(b, (n - 5) * 10, (int32_t)((n + 1) * 100));
    finalise(b, n + 2, 0);
    re_crc(b);
    MemSource src(b);
    ShowStreamReader r;
    EXPECT_FALSE(r.load_and_verify(src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::BAD_TIME_ORDER);
    r.close();
}

TEST(ShowStreamReader, RejectsASpeedViolationInALaterBlock)
{
    const uint32_t n = SHOW_STREAM_WINDOW_FRAMES;
    std::vector<uint8_t> b = build_v3(10000);
    for (uint32_t i = 0; i <= n; i++) {
        put_position(b, i * 10, (int32_t)(i * 100));
    }
    // 100 m in 10 ms = 10 km/s, in the first segment of block 1
    put_position(b, (n + 1) * 10, (int32_t)(n * 100 + 100000));
    finalise(b, n + 2, 0);
    re_crc(b);
    MemSource src(b);
    ShowStreamReader r;
    r.set_max_speed_mms(15000);
    EXPECT_FALSE(r.load_and_verify(src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::BAD_SPEED);
    EXPECT_EQ(r.failure_segment_index(), n + 1U);
    r.close();
}

// Assert that the failure gate installed by can_evaluate()/ready_to_play()
// really is the thing that stops playback: with the gate present both must say
// no the moment a refill has rejected the stream, instead of leaving the caller
// on the 2s grace period.
TEST(ShowStreamReader, ViewsStopAsSoonAsARefillRejectsTheStream)
{
    const uint32_t n = 2 * SHOW_STREAM_WINDOW_FRAMES;
    const uint32_t dur = n * 10;
    std::vector<uint8_t> f = make_file(n, dur);
    MemSource src(f);
    ShowStreamReader r;
    ASSERT_TRUE(r.load_and_verify(src));
    ASSERT_TRUE(r.start());

    // the load would reject the broken window now that it walks the whole
    // stream, so the file is loaded first and broken afterwards; start() then
    // re-parses from byte 0 and the playback refill is the first to see it
    ASSERT_TRUE(r.load_and_verify(src));
    // t_ms = 0 on a frame that is not the first of the stream
    break_first_frame_of_block1(f, 0);
    ASSERT_TRUE(r.start());
    // the standby refill runs here and rejects the broken block
    r.update(0);
    ASSERT_EQ(r.failure(), ShowFileParser::Failure::BAD_TIME_ORDER);
    // the reader must not keep offering data now: the caller has to stop on the
    // tick the rejection is seen, not after the 2s grace period
    EXPECT_FALSE(r.ready_to_play());
    EXPECT_FALSE(r.can_evaluate(0));
    r.close();
}

// The load walk must survive a reader that has already played a performance to
// the end.  _eof is the walk's terminator, so a stale true left by the previous
// run would end the walk after the first block and the structural checks would
// cover only that block (or nothing, if a slot still holds a full window).
// AC_ShowManager::load_from_file() closes the reader and then reloads it, so
// this is the ordinary reload path.
TEST(ShowStreamReader, ReloadAfterEofStillWalksTheWholeStream)
{
    const uint32_t n = 2 * SHOW_STREAM_WINDOW_FRAMES;
    std::vector<uint8_t> good = build_v3(n * 10);
    for (uint32_t i = 0; i < n; i++) {
        put_position(good, i * 10, (int32_t)(i * 100));
    }
    finalise(good, n, 0);

    ShowStreamReader r;
    {
        MemSource src(good);
        ASSERT_TRUE(r.load_and_verify(src));
        ASSERT_TRUE(r.start());
        // play the whole show, as a completed performance does
        for (uint32_t t = 0; t <= n * 10 + 1000; t += 100) {
            r.update(t);
        }
        ASSERT_TRUE(r.eof());     // the precondition of the bug
        r.close();                // exactly what AC_ShowManager::load_from_file() does
    }

    // the same 256-frame prefix, plus one position frame whose t_ms steps back
    // inside block 1: block 0 alone is perfectly ordered
    const uint32_t m = SHOW_STREAM_WINDOW_FRAMES;
    std::vector<uint8_t> bad = build_v3(10000);
    for (uint32_t i = 0; i <= m; i++) {
        put_position(bad, i * 10, (int32_t)(i * 100));
    }
    put_position(bad, (m - 5) * 10, (int32_t)((m + 1) * 100));
    finalise(bad, m + 2, 0);
    re_crc(bad);

    MemSource bad_src(bad);
    EXPECT_FALSE(r.load_and_verify(bad_src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::BAD_TIME_ORDER);
    r.close();
}

// mirror of the above for the SHOW_MAX_SPEED gate (spec 6.6.3)
TEST(ShowStreamReader, ReloadAfterEofStillAppliesTheSpeedGate)
{
    const uint32_t n = 2 * SHOW_STREAM_WINDOW_FRAMES;
    std::vector<uint8_t> good = build_v3(n * 10);
    for (uint32_t i = 0; i < n; i++) {
        put_position(good, i * 10, (int32_t)(i * 100));
    }
    finalise(good, n, 0);

    ShowStreamReader r;
    {
        MemSource src(good);
        ASSERT_TRUE(r.load_and_verify(src));
        ASSERT_TRUE(r.start());
        for (uint32_t t = 0; t <= n * 10 + 1000; t += 100) {
            r.update(t);
        }
        ASSERT_TRUE(r.eof());
        r.close();
    }

    const uint32_t m = SHOW_STREAM_WINDOW_FRAMES;
    std::vector<uint8_t> bad = build_v3(10000);
    for (uint32_t i = 0; i <= m; i++) {
        put_position(bad, i * 10, (int32_t)(i * 100));
    }
    // 100 m in 10 ms = 10 km/s, in the first segment of block 1
    put_position(bad, (m + 1) * 10, (int32_t)(m * 100 + 100000));
    finalise(bad, m + 2, 0);
    re_crc(bad);

    r.set_max_speed_mms(15000);
    MemSource bad_src(bad);
    EXPECT_FALSE(r.load_and_verify(bad_src));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::BAD_SPEED);
    EXPECT_EQ(r.failure_segment_index(), SHOW_STREAM_WINDOW_FRAMES + 1U);
    r.close();
}

// a reload after a completed run must still ACCEPT a well-formed file, so the
// two tests above cannot be satisfied by a walk that rejects every reload
TEST(ShowStreamReader, ReloadAfterEofAcceptsAWellFormedFile)
{
    const uint32_t n = 2 * SHOW_STREAM_WINDOW_FRAMES;
    std::vector<uint8_t> good = build_v3(n * 10);
    for (uint32_t i = 0; i < n; i++) {
        put_position(good, i * 10, (int32_t)(i * 100));
    }
    finalise(good, n, 0);

    ShowStreamReader r;
    {
        MemSource src(good);
        ASSERT_TRUE(r.load_and_verify(src));
        ASSERT_TRUE(r.start());
        for (uint32_t t = 0; t <= n * 10 + 1000; t += 100) {
            r.update(t);
        }
        ASSERT_TRUE(r.eof());
        r.close();
    }

    MemSource again(good);
    EXPECT_TRUE(r.load_and_verify(again));
    EXPECT_EQ(r.failure(), ShowFileParser::Failure::NONE);
    r.close();
}

AP_GTEST_PANIC()
AP_GTEST_MAIN()
