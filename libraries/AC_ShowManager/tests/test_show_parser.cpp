#include <AP_gtest.h>

#include <AP_HAL/AP_HAL.h>

#include <AC_ShowManager/ShowFileParser.h>

#include <vector>

const AP_HAL::HAL& hal = AP_HAL::get_HAL();

// --- v3 little-endian byte writers ---------------------------------- //
static void put_u8(std::vector<uint8_t> &b, uint8_t v)
{
    b.push_back(v);
}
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
static void put_i16(std::vector<uint8_t> &b, int16_t v)
{
    put_u16(b, (uint16_t)v);
}
static void put_i32(std::vector<uint8_t> &b, int32_t v)
{
    put_u32(b, (uint32_t)v);
}

// v3 file builder.  The header is emitted with zero counts, the caller
// appends frames and then calls finalise(), which patches the counts and
// computes the CRC over [4,36) union [40,EOF) - exactly what the firmware
// verifies.
struct Builder {
    std::vector<uint8_t> b;
    uint8_t flags;

    explicit Builder(uint16_t drone_id, uint32_t duration_ms, uint8_t flags_in = 0)
    {
        this->flags = flags_in;
        b.insert(b.end(), {'S', 'H', 'O', 'W'});
        put_u8(b, ShowFile::FORMAT_VERSION);
        put_u8(b, flags_in);
        put_u16(b, drone_id);
        put_u32(b, duration_ms);
        put_u32(b, 0);              // frame_count    (patched by finalise)
        put_u32(b, 0);              // position_count (patched by finalise)
        put_u32(b, 0);              // light_count    (patched by finalise)
        put_u32(b, 0);              // event_count    (patched by finalise)
        put_u32(b, 0);              // max_dev_um     (patched by set_max_dev_um)
        put_u8(b, 0);               // segment_count
        b.insert(b.end(), 3, 0);    // reserved
        b.insert(b.end(), 4, 0);    // crc32 (patched by finalise)
    }

    // append one segment (12 bytes: name[4] | start_ms | end_ms)
    void segment(const char name[5], uint32_t start_ms, uint32_t end_ms)
    {
        for (int i = 0; i < 4; i++) {
            put_u8(b, (uint8_t)name[i]);
        }
        put_u32(b, start_ms);
        put_u32(b, end_ms);
        b[4 + 28] = (uint8_t)(b[4 + 28] + 1);   // segment_count (header 28)
    }

    // 17-byte position frame
    void position(uint32_t t_ms, int32_t x, int32_t y, int32_t z)
    {
        put_u8(b, ShowFile::EVENT_POSITION);
        put_u32(b, t_ms);
        put_i32(b, x);
        put_i32(b, y);
        put_i32(b, z);
    }

    // 8-byte light frame (overall colour; v3 has no per-pixel index)
    void light(uint32_t t_ms, uint8_t r, uint8_t g, uint8_t bl)
    {
        put_u8(b, ShowFile::EVENT_LIGHT);
        put_u32(b, t_ms);
        put_u8(b, r);
        put_u8(b, g);
        put_u8(b, bl);
    }

    // 13-byte event frame
    void event(uint32_t t_ms, uint16_t code, int16_t p1, int16_t p2, int16_t p3)
    {
        put_u8(b, ShowFile::EVENT_ACTION);
        put_u32(b, t_ms);
        put_u16(b, code);
        put_i16(b, p1);
        put_i16(b, p2);
        put_i16(b, p3);
    }

    // patch max_dev_um.  It is the full u32 at header offset 24, i.e.
    // absolute bytes 28..31 (b[28..31]) - the four bytes right after
    // event_count and right before segment_count.
    void set_max_dev_um(uint32_t um)
    {
        for (int i = 0; i < 4; i++) {
            b[28 + i] = (um >> (8 * i)) & 0xff;
        }
    }

    void finalise(uint32_t n_pos, uint32_t n_light, uint32_t n_event)
    {
        const uint32_t n_frames = n_pos + n_light + n_event;
        for (int i = 0; i < 4; i++) {
            b[4 + 8 + i]  = (n_frames >> (8 * i)) & 0xff;   // frame_count
            b[4 + 12 + i] = (n_pos >> (8 * i)) & 0xff;      // position_count
            b[4 + 16 + i] = (n_light >> (8 * i)) & 0xff;    // light_count
            b[4 + 20 + i] = (n_event >> (8 * i)) & 0xff;    // event_count
        }
        const uint32_t crc = ShowFileParser::crc_accumulate(b.data(), b.size(), 0, 0);
        for (int i = 0; i < 4; i++) {
            b[4 + ShowFile::CRC_OFFSET + i] = (crc >> (8 * i)) & 0xff;
        }
    }
};

// 3 position + 2 light + 1 event, one 12-byte segment, 2000 ms show.
static std::vector<uint8_t> simple_file()
{
    Builder f(7, 2000, 0x01);
    f.segment("intro", 0, 1000);
    f.position(0, 0, 0, 5000);
    f.light(0, 255, 0, 0);
    f.position(1000, 1000, 2000, 5000);
    f.light(1000, 0, 255, 0);
    f.position(2000, 2000, 4000, 5000);
    f.event(1500, 0x0001, 7, -3, 0);
    f.set_max_dev_um(9876);
    f.finalise(3, 2, 1);
    return f.b;
}

TEST(ShowFileParser, HeaderFields)
{
    std::vector<uint8_t> b = simple_file();
    ShowFileParser p;
    ASSERT_TRUE(p.parse_header(b.data(), b.size()));
    EXPECT_TRUE(p.loaded());
    EXPECT_EQ(p.drone_id(), 7);
    EXPECT_EQ(p.duration_ms(), 2000U);
    EXPECT_EQ(p.frame_count(), 6U);
    EXPECT_EQ(p.position_count(), 3U);
    EXPECT_EQ(p.light_count(), 2U);
    EXPECT_EQ(p.event_count(), 1U);
    EXPECT_EQ(p.segment_count(), 1U);
    EXPECT_EQ(p.max_dev_um(), 9876U);
    EXPECT_EQ(p.flags(), 0x01);
    EXPECT_EQ(p.failure(), ShowFileParser::Failure::NONE);
}

TEST(ShowFileParser, HeaderIs36BytesAndSegmentTableStartsAt40)
{
    EXPECT_EQ(ShowFile::HEADER_SIZE, 36);
    EXPECT_EQ(ShowFile::CRC_OFFSET, 32);
    EXPECT_EQ(ShowFile::MAX_DEV_OFFSET, 24);
    EXPECT_EQ(ShowFile::SEGMENT_SIZE, 12);
    EXPECT_EQ(ShowFile::SEGMENT_TABLE_OFFSET, 40);
    // the disk layout is fixed at 12 bytes; the non-NUL-terminated name is
    // deliberate (do not "fix" it to name[5])
    EXPECT_EQ(sizeof(ShowFile::Segment), 12U);
}

TEST(ShowFileParser, RejectsBadMagic)
{
    std::vector<uint8_t> b = simple_file();
    b[0] = 'X';
    ShowFileParser p;
    EXPECT_FALSE(p.parse_header(b.data(), b.size()));
    EXPECT_EQ(p.failure(), ShowFileParser::Failure::INVALID_MAGIC);
}

TEST(ShowFileParser, RejectsV2Version)
{
    std::vector<uint8_t> b = simple_file();
    b[4] = 2;
    ShowFileParser p;
    EXPECT_FALSE(p.parse_header(b.data(), b.size()));
    EXPECT_EQ(p.failure(), ShowFileParser::Failure::UNSUPPORTED_VERSION);
}

TEST(ShowFileParser, RejectsTruncatedHeader)
{
    std::vector<uint8_t> b = simple_file();
    b.resize(4 + 8);    // header cut short
    ShowFileParser p;
    EXPECT_FALSE(p.parse_header(b.data(), b.size()));
    EXPECT_EQ(p.failure(), ShowFileParser::Failure::TRUNCATED);
}

TEST(ShowFileParser, RejectsBadFrameCount)
{
    std::vector<uint8_t> b = simple_file();
    b[4 + 8] = 99;      // frame_count = 99 while pos+light+event = 6
    ShowFileParser p;
    EXPECT_FALSE(p.parse_header(b.data(), b.size()));
    EXPECT_EQ(p.failure(), ShowFileParser::Failure::BAD_FRAME_COUNT);
}

TEST(ShowFileParser, ParsesAllThreeFrameTypes)
{
    std::vector<uint8_t> b = simple_file();
    ShowFileParser p;
    ASSERT_TRUE(p.parse_header(b.data(), b.size()));
    const uint8_t *pos = b.data() + ShowFile::SEGMENT_TABLE_OFFSET
                         + (uint32_t)p.segment_count() * ShowFile::SEGMENT_SIZE;
    const uint8_t *end = b.data() + b.size();
    uint8_t type;
    uint32_t t_ms;
    ShowFile::PositionFrame pf;
    ShowFile::LightEvent le;
    ShowFile::Event ev;

    ASSERT_TRUE(p.parse_event(pos, end, type, t_ms, pf, le, ev));
    EXPECT_EQ(type, ShowFile::EVENT_POSITION);
    EXPECT_EQ(t_ms, 0U);
    EXPECT_EQ(pf.x_mm, 0);
    EXPECT_EQ(pf.z_mm, 5000);

    ASSERT_TRUE(p.parse_event(pos, end, type, t_ms, pf, le, ev));
    EXPECT_EQ(type, ShowFile::EVENT_LIGHT);
    EXPECT_EQ(le.r, 255);

    ASSERT_TRUE(p.parse_event(pos, end, type, t_ms, pf, le, ev));
    EXPECT_EQ(type, ShowFile::EVENT_POSITION);
    EXPECT_EQ(t_ms, 1000U);
    EXPECT_EQ(pf.y_mm, 2000);

    ASSERT_TRUE(p.parse_event(pos, end, type, t_ms, pf, le, ev));
    EXPECT_EQ(type, ShowFile::EVENT_LIGHT);
    EXPECT_EQ(le.g, 255);

    ASSERT_TRUE(p.parse_event(pos, end, type, t_ms, pf, le, ev));
    EXPECT_EQ(type, ShowFile::EVENT_POSITION);
    EXPECT_EQ(t_ms, 2000U);

    ASSERT_TRUE(p.parse_event(pos, end, type, t_ms, pf, le, ev));
    EXPECT_EQ(type, ShowFile::EVENT_ACTION);
    EXPECT_EQ(t_ms, 1500U);
    EXPECT_EQ(ev.code, 0x0001);
    EXPECT_EQ(ev.p1, 7);
    EXPECT_EQ(ev.p2, -3);
    EXPECT_EQ(ev.p3, 0);

    // the whole stream is consumed exactly
    EXPECT_EQ(pos, end);
}

TEST(ShowFileParser, RejectsUnknownEventType)
{
    Builder f(7, 1000);
    f.position(0, 0, 0, 5000);
    put_u8(f.b, 99);            // unknown event type
    put_u32(f.b, 100);
    f.finalise(1, 0, 0);
    ShowFileParser p;
    ASSERT_TRUE(p.parse_header(f.b.data(), f.b.size()));
    const uint8_t *pos = f.b.data() + ShowFile::SEGMENT_TABLE_OFFSET;
    const uint8_t *end = f.b.data() + f.b.size();
    uint8_t type;
    uint32_t t_ms;
    ShowFile::PositionFrame pf;
    ShowFile::LightEvent le;
    ShowFile::Event ev;
    ASSERT_TRUE(p.parse_event(pos, end, type, t_ms, pf, le, ev));
    EXPECT_FALSE(p.parse_event(pos, end, type, t_ms, pf, le, ev));
    // a rejected frame must not consume bytes: the caller relies on this
    // to tell "partial frame" from "corrupt frame"
    EXPECT_EQ(pos, f.b.data() + ShowFile::SEGMENT_TABLE_OFFSET + ShowFile::POSITION_FRAME_SIZE);
}

TEST(ShowFileParser, RejectsEventCodeZero)
{
    Builder f(7, 1000);
    f.position(0, 0, 0, 5000);
    f.event(100, 0x0000, 0, 0, 0);
    f.finalise(1, 0, 1);
    ShowFileParser p;
    ASSERT_TRUE(p.parse_header(f.b.data(), f.b.size()));
    const uint8_t *pos = f.b.data() + ShowFile::SEGMENT_TABLE_OFFSET;
    const uint8_t *end = f.b.data() + f.b.size();
    uint8_t type;
    uint32_t t_ms;
    ShowFile::PositionFrame pf;
    ShowFile::LightEvent le;
    ShowFile::Event ev;
    ASSERT_TRUE(p.parse_event(pos, end, type, t_ms, pf, le, ev));
    // 0x0000 is not a legal event code (spec 6.5)
    EXPECT_FALSE(p.parse_event(pos, end, type, t_ms, pf, le, ev));
}

TEST(ShowFileParser, AcceptsCustomEventCodes)
{
    Builder f(7, 1000);
    f.position(0, 0, 0, 5000);
    f.event(100, 0x0100, 1, 2, 3);
    f.event(200, 0xffff, -1, -2, -3);
    f.finalise(1, 0, 2);
    ShowFileParser p;
    ASSERT_TRUE(p.parse_header(f.b.data(), f.b.size()));
    const uint8_t *pos = f.b.data() + ShowFile::SEGMENT_TABLE_OFFSET;
    const uint8_t *end = f.b.data() + f.b.size();
    uint8_t type;
    uint32_t t_ms;
    ShowFile::PositionFrame pf;
    ShowFile::LightEvent le;
    ShowFile::Event ev;
    ASSERT_TRUE(p.parse_event(pos, end, type, t_ms, pf, le, ev));
    ASSERT_TRUE(p.parse_event(pos, end, type, t_ms, pf, le, ev));
    EXPECT_EQ(ev.code, 0x0100);
    ASSERT_TRUE(p.parse_event(pos, end, type, t_ms, pf, le, ev));
    EXPECT_EQ(ev.code, 0xffff);
    EXPECT_EQ(ev.p3, -3);
}

TEST(ShowFileParser, CrcSkipsMagicAndStoredCrcField)
{
    std::vector<uint8_t> b = simple_file();
    const uint32_t crc = ShowFileParser::crc_accumulate(b.data(), b.size(), 0, 0);
    uint32_t stored = 0;
    for (int i = 0; i < 4; i++) {
        stored |= (uint32_t)b[4 + ShowFile::CRC_OFFSET + i] << (8 * i);
    }
    EXPECT_EQ(crc, stored);

    // chunked accumulation (the streaming verifier feeds arbitrary read
    // blocks) must equal the single pass
    uint32_t c2 = ShowFileParser::crc_accumulate(b.data(), 10, 0, 0);
    c2 = ShowFileParser::crc_accumulate(b.data() + 10, b.size() - 10, 10, c2);
    EXPECT_EQ(c2, stored);
}

TEST(ShowFileParser, CrcIgnoresStoredCrcValue)
{
    std::vector<uint8_t> b = simple_file();
    const uint32_t crc = ShowFileParser::crc_accumulate(b.data(), b.size(), 0, 0);
    // corrupt the stored CRC field itself: the computed CRC must not move
    b[4 + ShowFile::CRC_OFFSET] ^= 0xff;
    EXPECT_EQ(ShowFileParser::crc_accumulate(b.data(), b.size(), 0, 0), crc);
}

TEST(ShowFileParser, CrcSpanIs36To40Not32To36)
{
    // spec 3: the CRC covers [4,36) union [40,EOF).  Byte 40.. is the first
    // byte AFTER the stored crc32 (the start of the segment table / event
    // stream) and MUST be covered; byte 28..31 is max_dev_um and must also
    // be covered.  A v2-style span (skip [32,36)) would leak.
    std::vector<uint8_t> b = simple_file();
    const uint32_t crc = ShowFileParser::crc_accumulate(b.data(), b.size(), 0, 0);
    b[ShowFile::SEGMENT_TABLE_OFFSET] ^= 0x01;      // byte 40: covered
    EXPECT_NE(ShowFileParser::crc_accumulate(b.data(), b.size(), 0, 0), crc);
    b[ShowFile::SEGMENT_TABLE_OFFSET] ^= 0x01;
    b[28] ^= 0x01;                                   // max_dev_um: covered
    EXPECT_NE(ShowFileParser::crc_accumulate(b.data(), b.size(), 0, 0), crc);
    b[28] ^= 0x01;
    b[4] ^= 0x01;                                    // version byte: covered
    EXPECT_NE(ShowFileParser::crc_accumulate(b.data(), b.size(), 0, 0), crc);
    b[4] ^= 0x01;
    b[3] ^= 0x01;                                    // magic: NOT covered
    EXPECT_EQ(ShowFileParser::crc_accumulate(b.data(), b.size(), 0, 0), crc);
    b[3] ^= 0x01;
    // the three reserved bytes (absolute 33..35) sit inside [4,36) and are
    // therefore covered: only the 4 magic bytes and the 4 stored-crc bytes
    // (absolute 36..39) are skipped
    b[33] ^= 0x01;
    EXPECT_NE(ShowFileParser::crc_accumulate(b.data(), b.size(), 0, 0), crc);
    b[33] ^= 0x01;
    b[39] ^= 0x01;                                   // crc32 field: NOT covered
    EXPECT_EQ(ShowFileParser::crc_accumulate(b.data(), b.size(), 0, 0), crc);
    b[39] ^= 0x01;
}

TEST(ShowFileParser, CrcAlgorithmIsReflected0xEDB88320)
{
    // pin the algorithm independently of the file builder: CRC of "ABCD"
    // with init 0, no final xor, poly 0xEDB88320 is 0xfa53ffb9.  The bytes
    // are fed at file offset 4, not 0: offset 0 is the magic, which
    // crc_accumulate skips (feeding them at 0 would CRC nothing at all).
    const uint8_t d[4] = {'A', 'B', 'C', 'D'};
    EXPECT_EQ(ShowFileParser::crc_accumulate(d, sizeof(d), 4, 0), 0xfa53ffb9U);
}

TEST(ShowFileParser, FrameLengthConstants)
{
    EXPECT_EQ(ShowFile::POSITION_FRAME_SIZE, 17);
    EXPECT_EQ(ShowFile::LIGHT_FRAME_SIZE, 8);
    EXPECT_EQ(ShowFile::EVENT_FRAME_SIZE, 13);
    EXPECT_EQ(ShowFile::SHOW_MAX_FRAME_SIZE, 17);
    EXPECT_EQ(ShowFile::EVENT_CODE_BUILTIN_MIN, 1);
    EXPECT_EQ(ShowFile::EVENT_CODE_BUILTIN_MAX, 0xFF);
    EXPECT_EQ(ShowFile::EVENT_CODE_CUSTOM_MIN, 0x100);
    // the parser must be able to parse the largest frame in one go
    EXPECT_GE(ShowFile::SHOW_MAX_FRAME_SIZE, ShowFile::POSITION_FRAME_SIZE);
    EXPECT_GE(ShowFile::SHOW_MAX_FRAME_SIZE, ShowFile::LIGHT_FRAME_SIZE);
    EXPECT_GE(ShowFile::SHOW_MAX_FRAME_SIZE, ShowFile::EVENT_FRAME_SIZE);
}

AP_GTEST_PANIC()
AP_GTEST_MAIN()
