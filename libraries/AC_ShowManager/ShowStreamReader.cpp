#include "ShowStreamReader.h"


#include <math.h>
#include <string.h>

#include <AP_HAL/AP_HAL.h>

extern const AP_HAL::HAL& hal;

ShowStreamReader::ShowStreamReader()
{
    _src = nullptr;
    _playing = 0;
    _refilling = 1;
    _refill_pending = false;
    _started = false;
    _eof = false;
    _eof_premature = false;
    _loaded = false;
    _expected_kf = 0;
    _kf_filled = 0;
    _have_anchor = false;
    _pending_light_count = 0;
    _block_count[0] = _block_count[1] = 0;
    _light_count[0] = _light_count[1] = 0;
    _event_count[0] = _event_count[1] = 0;
    _pending_event_count = 0;
    _last_refill_ms = 0;
    _io_len = 0;
    _io_pos = 0;
    _threaded = false;
    _io_stop = false;
    _io_busy = false;
    _fill_first = false;
    _io_thread_alive = false;
    _last_success_ms = 0;
    _failure = ShowFileParser::Failure::NONE;
    _max_speed_mms = 0;
    reset_structural_checks();
}

// reset_structural_checks - clear the incremental structural-check state
// (spec 6.6).  Every place that starts a new parse from byte 0 calls this:
// the constructor, load_and_verify() before each of its walks and start().
// refill_block() deliberately does NOT call it, because a retry continues the
// block it was filling.  _max_speed_mms is NOT cleared: it is configuration
// (set_max_speed_mms()) that outlives a single load, while everything reset
// here is per-parse state.
void ShowStreamReader::reset_structural_checks()
{
    _have_any_frame = false;
    _last_any_t_ms = 0;
    _have_last_pos = false;
    _pos_segments = 0;
    _failure_segment = 0;
}

// The destructor asks the IO thread to stop.  That is not a join: the HAL
// offers none, so a thread that outlives the bounded wait in close() can
// still be running when the object (including _sem) is freed.  What this
// class guarantees is only that it never invalidates _src out from under a
// live thread; stopping the thread itself is best effort.
ShowStreamReader::~ShowStreamReader()
{
    close();
}

// skip_header - discard magic + header + segments so the source is
// positioned at the first event frame.
bool ShowStreamReader::skip_header()
{
    uint32_t to_skip = 4 + ShowFile::HEADER_SIZE + (uint32_t)segment_count() * ShowFile::SEGMENT_SIZE;
    uint8_t skip_buf[32];
    while (to_skip > 0) {
        const uint32_t n = to_skip < sizeof(skip_buf) ? to_skip : sizeof(skip_buf);
        const int32_t skip_got = _src->read(skip_buf, n);
        if (skip_got <= 0) {
            return false;
        }
        to_skip -= (uint32_t)skip_got;
    }
    return true;
}

// load_and_verify - verify the file in three passes, as one operation:
//   pass 1: parse the header and CRC the whole file (sequential read);
//   pass 2: rewind to the head, skip the header and run the incremental
//           structural checks (spec 6.6) over the WHOLE event stream,
//           keeping no frames;
//   pass 3: rewind again, skip the header and fill block 0 by parsing real
//           frames into the buffer, ready for playback.
// The walk in pass 2 is sequential and never seeks to the tail, so a file
// whose violation sits in a later block is rejected here rather than during
// the show.  A parse failure in pass 3 fails the verification too, so a
// successful load means the file is valid AND the first playback block is
// ready.  Refused (false) while an IO thread from an earlier start() is alive.
bool ShowStreamReader::load_and_verify(BlockSource &src)
{
    {
        WITH_SEMAPHORE(_sem);
        if (_threaded && _io_thread_alive) {
            // An IO thread created by an earlier start() has not exited: it
            // is still reading through _src/_io, and it and this call would
            // each compute a read offset and length from the same _io_len.
            // Both then advance _io_len, which can be pushed past the _io
            // staging buffer and turn into an out-of-bounds read (end = _io +
            // _io_len) and write.  Refuse, and leave every field (including
            // _src and the parse state) untouched.  The previous run's reason
            // is cleared so the caller cannot report a rejection that belongs
            // to a file this call never read; the false return is the signal.
            _failure = ShowFileParser::Failure::NONE;
            _failure_segment = 0;
            return false;
        }
    }

    _src = &src;
    if (!src.open()) {
        _failure = ShowFileParser::Failure::TRUNCATED;
        return false;
    }

    // v3: the header (36 bytes) plus the magic is 40 bytes, so the first
    // read must cover 4 + HEADER_SIZE to parse the header in one go
    uint8_t hdr[4 + ShowFile::HEADER_SIZE];
    int32_t got = src.read(hdr, sizeof(hdr));
    if (got < (int32_t)sizeof(hdr)) {
        _failure = ShowFileParser::Failure::TRUNCATED;
        src.close();
        return false;
    }
    if (!_parser.parse_header(hdr, got)) {
        _failure = _parser.failure();
        src.close();
        return false;
    }

    // ---- pass 1: CRC the whole file in chunks ----
    uint8_t buf[SHOW_STREAM_IO_BUF];
    uint32_t crc = ShowFileParser::crc_accumulate(hdr, got, 0, 0);
    uint32_t offset = got;
    for (;;) {
        got = src.read(buf, sizeof(buf));
        if (got < 0) {
            _failure = ShowFileParser::Failure::TRUNCATED;
            src.close();
            return false;
        }
        if (got == 0) {
            break;
        }
        crc = ShowFileParser::crc_accumulate(buf, got, offset, crc);
        offset += got;
    }

    if (offset < 4 + ShowFile::CRC_OFFSET + 4) {
        _failure = ShowFileParser::Failure::TRUNCATED;
        src.close();
        return false;
    }
    uint32_t stored_crc;
    memcpy(&stored_crc, hdr + 4 + ShowFile::CRC_OFFSET, 4);
    if (stored_crc != crc) {
        _failure = ShowFileParser::Failure::BAD_CRC;
        src.close();
        return false;
    }

    // ---- pass 2: rewind to the head and check the whole event stream ----
    _expected_kf = _parser.position_count();
    if (!src.rewind()) {
        _failure = ShowFileParser::Failure::TRUNCATED;
        src.close();
        return false;
    }
    if (!skip_header()) {
        _failure = ShowFileParser::Failure::TRUNCATED;
        src.close();
        return false;
    }
    _io_len = 0;
    _io_pos = 0;
    // the structural checks restart for the walk, and the failure is cleared
    // with them: refill_block()'s corrupt-frame path returns -2 without setting
    // a reason, and the rejection the *previous* load reported must not be read
    // back as this one's
    reset_structural_checks();
    _failure = ShowFileParser::Failure::NONE;
    // the walk re-parses the stream from byte 0, so the rest of the parse state
    // has to restart with it.  _eof is the functional one: walk_structural_checks()
    // uses it as its "the stream was walked" terminator, so the true a completed
    // performance (or a short boot load) left behind would end the walk after the
    // first block and the checks would silently cover only that part of the file.
    // The six counts are the parse stacks the walk reuses as scratch: refill_block()
    // APPENDS, so a slot still holding a full window would make the walk's first
    // refills return without parsing a byte.
    _eof = false;
    _eof_premature = false;
    _block_count[0] = _block_count[1] = 0;
    _light_count[0] = _light_count[1] = 0;
    _event_count[0] = _event_count[1] = 0;
    if (!walk_structural_checks()) {
        src.close();
        return false;
    }

    // ---- pass 3: rewind again and fill block 0 for playback ----
    // The walk consumed the source to EOF, so this is a second sequential read
    // of the head; it does not seek to the tail, and the frames of block 0 are
    // parsed exactly as they would have been without the walk.
    if (!src.rewind()) {
        _failure = ShowFileParser::Failure::TRUNCATED;
        src.close();
        return false;
    }
    if (!skip_header()) {
        _failure = ShowFileParser::Failure::TRUNCATED;
        src.close();
        return false;
    }
    _io_len = 0;
    _io_pos = 0;
    // a reload starts a fresh block 0: refill_block() appends, so the counts
    // this slot may still hold from an earlier load (or from the walk, which
    // used both slots as scratch) must be cleared here
    _block_count[0] = 0;
    _light_count[0] = 0;
    _event_count[0] = 0;
    // the walk left the checks at the end of the stream; block 0 re-parses from
    // the first frame, so they start over.  _kf_filled is reset with them
    // because pass 3 only parses block 0: a file shorter than one window would
    // otherwise look truncated to the first refill and set _eof_premature on a
    // perfectly good stream (start() resets it for the same reason).
    reset_structural_checks();
    _failure = ShowFileParser::Failure::NONE;
    _kf_filled = 0;
    const int8_t r = refill_block(0);
    if (r < 0) {
        // a structural check that rejected a frame has already left its
        // reason in _failure; anything else is a frame that cannot be parsed
        if (_failure == ShowFileParser::Failure::NONE) {
            _failure = ShowFileParser::Failure::UNKNOWN_EVENT;
        }
        src.close();
        return false;
    }
    if (_block_count[0] == 0) {
        // the file carries no position frame at all, so there is nothing to
        // play: not usable
        _failure = ShowFileParser::Failure::UNKNOWN_EVENT;
        src.close();
        return false;
    }
    _loaded = true;
    return true;
}

// start - begin playback.  In threaded mode the IO thread fills block 0
// and all later blocks; in synchronous mode (unit tests) block 0 is
// refilled here.
bool ShowStreamReader::start()
{
    if (!_loaded) {
        return false;
    }

    {
        WITH_SEMAPHORE(_sem);
        if (_threaded && _io_thread_alive) {
            // an IO thread from an earlier start() has not exited.  close()
            // cannot force it to (the HAL offers no join), so it is still
            // able to read the source; clearing _io_stop here would also
            // erase the stop request that is the only thing still bounding
            // it.  Refuse to start rather than run two threads over the same
            // _src/_io/_last_refill_ms with no exclusion.
            return false;
        }
    }

    _have_anchor = false;
    _pending_light_count = 0;
    _block_count[0] = _block_count[1] = 0;
    _light_count[0] = _light_count[1] = 0;
    _event_count[0] = _event_count[1] = 0;
    _pending_event_count = 0;
    _eof = false;
    _eof_premature = false;
    _kf_filled = 0;
    _refill_pending = true;
    _io_len = 0;
    _io_pos = 0;
    // start() re-parses from byte 0, so the structural checks have to begin
    // again from the first frame: without this the first frame of the new walk
    // would be compared against the last frame of the previous one and report
    // a time-order failure that is not in the file
    reset_structural_checks();
    _failure = ShowFileParser::Failure::NONE;

    if (_threaded) {
        {
            // clear the stop request of the previous (now finished) run and
            // claim the thread as alive *before* it exists.  close() waits
            // on this flag and the thread only sets it from inside itself,
            // so without the claim a close() racing the first scheduling of
            // the thread would not wait at all and would then null _src
            // under it.
            WITH_SEMAPHORE(_sem);
            _io_stop = false;
            _io_busy = false;
            _io_thread_alive = true;
        }
        _fill_first = true;
        _last_success_ms = AP_HAL::millis();   // startup grace period
        _started = true;
        if (!hal.scheduler->thread_create(
                FUNCTOR_BIND_MEMBER(&ShowStreamReader::io_thread_main, void),
                "show-io", 4096, AP_HAL::Scheduler::PRIORITY_IO, 0)) {
            WITH_SEMAPHORE(_sem);
            _io_thread_alive = false;   // no thread: nothing to wait for
            _started = false;
            return false;
        }
        return true;
    }

    if (!_src->rewind() || !skip_header()) {
        return false;
    }
    _io_len = 0;
    _io_pos = 0;
    const int8_t r = refill_block(0);
    if (r < 0 || _block_count[0] == 0) {
        // a block with no position frame can never be played (the window switch
        // needs _block_count[_playing] > 0), so accepting it would report a
        // started reader whose position_view() never returns frames
        return false;
    }
    _started = true;
    return true;
}

// io_thread_main - the IO thread loop: poll for refill requests and read
// the next block off the file.  File IO happens here, off the main thread,
// which is the only place ArduPilot permits file access while armed.
void ShowStreamReader::io_thread_main()
{
    {
        WITH_SEMAPHORE(_sem);
        // a stop request may already be pending: close() can have run in the
        // window between start() claiming this thread and the thread being
        // scheduled.  In that case _src may already be closed and nulled, so
        // the first thing this thread does is check, *before* touching the
        // source, and leave without doing anything.
        if (_io_stop) {
            _io_thread_alive = false;
            return;
        }
        _io_thread_alive = true;
    }
    // all file operations live on this thread: reposition the file to
    // the event stream start before the first refill
    _src->rewind();
    skip_header();
    for (;;) {
        {
            WITH_SEMAPHORE(_sem);
            if (_io_stop) {
                break;
            }
        }
        hal.scheduler->delay(5);
        uint8_t target = 255;
        {
            WITH_SEMAPHORE(_sem);
            if (_io_stop) {
                break;
            }
            const uint8_t want = _fill_first ? _playing : _refilling;
            if (_refill_pending && !_io_busy &&
                _block_count[want] == 0 && !_eof) {
                _io_busy = true;
                target = want;
            }
        }
        if (target == 255) {
            continue;
        }
        const uint32_t now_ms = AP_HAL::millis();
        if (_last_refill_ms != 0 && now_ms - _last_refill_ms < 100) {
            // rate limit retries after failures
            hal.scheduler->delay(100 - (now_ms - _last_refill_ms));
            WITH_SEMAPHORE(_sem);
            if (_io_stop) {
                break;
            }
        }
        _last_refill_ms = AP_HAL::millis();
        // stop_aware: a stop request seen before a new read is started
        // abandons the block instead of finishing it, so the exposure after
        // a stop request is at most the one read already in flight
        const int8_t r = refill_block(target, true);
        {
            WITH_SEMAPHORE(_sem);
            _io_busy = false;
            _refill_pending = false;
            if (r == REFILL_STOPPED) {
                // stopping: do not publish a partial block, and leave the whole
                // slot empty (all three counts) rather than, say, a light count
                // with no position frames
                _block_count[target] = 0;
                _light_count[target] = 0;
                _event_count[target] = 0;
                break;
            }
            if (r < 0) {
                _block_count[target] = 0;   // retried on the next request
            } else if (_block_count[target] > 0) {
                _last_success_ms = AP_HAL::millis();
            }
            if (_fill_first && target == _playing && _block_count[_playing] > 0) {
                // The first fill only counts as done once the playing slot can
                // actually be played.  An attempt that produced no position
                // frame (an IO error, or only lights/events) must leave
                // _fill_first set, or the next fill would land in the standby
                // slot: nothing can be promoted out of standby while _playing is
                // empty, so ready_to_play()/can_evaluate() would report a
                // playable reader whose position_view() never returns frames.
                _fill_first = false;
            }
        }
    }
    {
        WITH_SEMAPHORE(_sem);
        _io_thread_alive = false;
    }
}

// implied_speed_ok - spec 6.6.3: the speed implied by the segment from the
// previous position sample to this one must not exceed _max_speed_mms (mm/s).
// A first frame opens no segment, and 0 disables the gate.  The caller has
// already checked that t_ms increases strictly, so dt > 0 here; the position
// difference is taken over all three axes (the vehicle flies a 3D path).
bool ShowStreamReader::implied_speed_ok(const ShowFile::PositionFrame &pf) const
{
    if (!_have_last_pos || _max_speed_mms == 0) {
        return true;
    }
    const float dx = (float)(pf.x_mm - _last_pos.x_mm);
    const float dy = (float)(pf.y_mm - _last_pos.y_mm);
    const float dz = (float)(pf.z_mm - _last_pos.z_mm);
    const float dt_s = (float)(pf.t_ms - _last_pos.t_ms) * 0.001f;
    const float speed_mms = sqrtf(dx * dx + dy * dy + dz * dz) / dt_s;
    return speed_mms <= (float)_max_speed_mms;
}

// check_time_order - spec 6.6.1.  The file is ONE stream ordered by t_ms
// (ShowFile.h), so every parsed frame is held against the last frame of ANY
// type: a lower t_ms is a cross-track inversion.  Equality is not a violation
// (a light and a position frame may share an instant; the authoring side puts
// the position frame first on a tie, but both orders are accepted here).
// Returns false with _failure set when the frame is out of order.
bool ShowStreamReader::check_time_order(uint32_t t_ms)
{
    if (_have_any_frame && t_ms < _last_any_t_ms) {
        _failure = ShowFileParser::Failure::BAD_TIME_ORDER;
        return false;
    }
    return true;
}

// walk_structural_checks - run the structural checks over the whole event
// stream without keeping any frames: the parse stacks are the two block slots
// and are discarded.  The source must already be positioned at the first frame.
// Returns false with _failure set when a check rejects, when the stream cannot
// be parsed, or when it is truncated.  It never seeks to the tail: the walk is
// the same sequential read the CRC pass already performs, so the only extra
// cost is parsing.
bool ShowStreamReader::walk_structural_checks()
{
    // block 0 is the first stop; buffer 1 is scratch.  All six counts are
    // cleared by pass 2 before the walk (and pass 3 clears block 0 again for
    // the playback fill), so the walk always starts from an empty pair of
    // slots however much of the file the previous run parsed.
    uint8_t buf = 0;
    for (;;) {
        const int8_t r = refill_block(buf);
        if (r < 0) {
            if (_failure == ShowFileParser::Failure::NONE) {
                _failure = ShowFileParser::Failure::UNKNOWN_EVENT;
            }
            return false;
        }
        if (r == 0) {
            break;      // EOF with an empty block: the stream was walked
        }
        if (_eof) {
            // the short block was the last one: the stream has been walked
            break;
        }
        if (_block_count[buf] < SHOW_STREAM_WINDOW_FRAMES) {
            // a short block with no EOF behind it: the producer gave up (a read
            // error that still yielded frames, or a stop request), so the walk
            // cannot certify the file
            _failure = ShowFileParser::Failure::TRUNCATED;
            return false;
        }
        // a full block: this was scratch, throw it away and continue
        _block_count[buf] = 0;
        _light_count[buf] = 0;
        _event_count[buf] = 0;
        buf = (uint8_t)(1 - buf);
    }
    // the walk consumed the stream to EOF; playback has not started, so the
    // flag has to go back to false for the block-0 fill and the first refill
    _eof = false;
    _eof_premature = false;
    return true;
}

// refill_block - parse events into 'buf' until it holds
// SHOW_STREAM_WINDOW_FRAMES position frames, EOF or error.
// Any unconsumed bytes already read from the source stay in the
// persistent _io buffer for the next refill.
//
// It APPENDS to the block already in 'buf': a retry after a recoverable error
// must continue that block, because the frames a failed attempt parsed have
// already been consumed from _io and the source.  The owner of the slot resets
// the counts when it starts a new block there (start(), load_and_verify(),
// switch_buffers_locked(), walk_structural_checks()).
//
// With 'stop_aware' set (the IO thread), a stop request seen before a new
// read is issued abandons the block and returns REFILL_STOPPED, so at most
// the read already in flight is left to finish after a stop request.
int8_t ShowStreamReader::refill_block(uint8_t buf, bool stop_aware)
{
    for (;;) {
        if (stop_aware) {
            bool stop;
            {
                WITH_SEMAPHORE(_sem);
                stop = _io_stop;
            }
            if (stop) {
                return REFILL_STOPPED;
            }
        }
        // parse complete frames out of the buffered bytes
        bool any = true;
        while (any && _block_count[buf] < SHOW_STREAM_WINDOW_FRAMES) {
            any = false;
            const uint8_t *p = _io + _io_pos;
            const uint8_t *end = _io + _io_len;
            uint8_t type;
            uint32_t t_ms;
            ShowFile::PositionFrame pf;
            ShowFile::LightEvent le;
            ShowFile::Event ev;
            if (_parser.parse_event(p, end, type, t_ms, pf, le, ev)) {
                _io_pos = p - _io;
                any = true;
                if (type == ShowFile::EVENT_POSITION) {
                    // spec 6.6.2: the very first position frame is at t == 0
                    if (!_have_last_pos && pf.t_ms != 0) {
                        _failure = ShowFileParser::Failure::BAD_FIRST_FRAME;
                        return REFILL_BAD_FIRST_FRAME;
                    }
                    // spec 6.6.1 against every frame parsed so far, of any type
                    if (!check_time_order(pf.t_ms)) {
                        return REFILL_BAD_TIME_ORDER;
                    }
                    // ... and strictly within the position track: two samples
                    // at one instant would give the segment between them a
                    // zero length
                    if (_have_last_pos && pf.t_ms <= _last_pos.t_ms) {
                        _failure = ShowFileParser::Failure::BAD_TIME_ORDER;
                        return REFILL_BAD_TIME_ORDER;
                    }
                    // spec 6.6.3: implied speed over the segment (the first
                    // frame opens no segment, so the count starts at the
                    // second frame)
                    if (_have_last_pos) {
                        _pos_segments++;
                    }
                    if (!implied_speed_ok(pf)) {
                        _failure = ShowFileParser::Failure::BAD_SPEED;
                        _failure_segment = _pos_segments;
                        return REFILL_BAD_SPEED;
                    }
                    _last_pos = pf;
                    _have_last_pos = true;
                    _last_any_t_ms = pf.t_ms;
                    _have_any_frame = true;
                    _block[buf][_block_count[buf]] = pf;
                    _block_count[buf]++;
                    _kf_filled++;
                } else if (type == ShowFile::EVENT_LIGHT) {
                    // spec 6.6.1: a light is held against the whole stream
                    // (its t_ms is not independent of the position track's),
                    // and equality is legal - a colour change may share the
                    // instant of a position sample
                    if (!check_time_order(le.t_ms)) {
                        return REFILL_BAD_TIME_ORDER;
                    }
                    _last_any_t_ms = le.t_ms;
                    _have_any_frame = true;
                    if (_light_count[buf] < SHOW_STREAM_WINDOW_FRAMES) {
                        _light[buf][_light_count[buf]] = le;
                        _light_count[buf]++;
                    }
                } else if (type == ShowFile::EVENT_ACTION) {
                    // spec 6.6.1: same rule as the light track.  A same-t_ms
                    // pair is legitimate (see event_view()).
                    if (!check_time_order(ev.t_ms)) {
                        return REFILL_BAD_TIME_ORDER;
                    }
                    _last_any_t_ms = ev.t_ms;
                    _have_any_frame = true;
                    if (_event_count[buf] < SHOW_STREAM_WINDOW_FRAMES) {
                        _event[buf][_event_count[buf]] = ev;
                        _event_count[buf]++;
                    }
                }
            } else if (_io_len - _io_pos >= ShowFile::SHOW_MAX_FRAME_SIZE) {
                // more than a full (largest) frame is buffered but the
                // frame could not be parsed: unknown event type or
                // corrupt frame (a shorter tail is a partial frame that
                // spans the read boundary and will continue next read)
                return -2;
            }
        }
        if (_block_count[buf] >= SHOW_STREAM_WINDOW_FRAMES) {
            return 1;
        }
        // consumed everything buffered and still need more frames: read
        if (_io_pos >= _io_len) {
            _io_len = 0;
            _io_pos = 0;
        } else {
            // partial frame at the tail: move it to the front
            const uint32_t leftover = _io_len - _io_pos;
            memmove(_io, _io + _io_pos, leftover);
            _io_len = leftover;
            _io_pos = 0;
        }
        const int32_t got = _src->read(_io + _io_len, sizeof(_io) - _io_len);
        if (got < 0) {
            // A read error must not throw away the frames this attempt already
            // parsed: their bytes are consumed from _io and the source has moved
            // on, so the caller dropping them would skip that part of the show
            // for good.  Hand them back as a usable (short) block, the same
            // shape as a short final block at EOF; only an attempt that parsed
            // nothing at all is an IO error.  The next attempt continues this
            // block, because the counts survive it now.
            if (_block_count[buf] > 0 || _light_count[buf] > 0 || _event_count[buf] > 0) {
                return 1;
            }
            return -1;
        }
        if (got == 0) {
            _eof = true;
            // an EOF before the declared position-frame count means the
            // storage ended early (corrupted/truncated mid-playback) - the
            // playback must exhaust instead of clamping on the last frame
            _eof_premature = (_kf_filled < _expected_kf);
            return _block_count[buf] > 0 ? 1 : 0;   // partial final block
        }
        _io_len += got;
    }
}

// update - advance the window and keep the standby buffer full
void ShowStreamReader::update(uint32_t t_ms)
{
    if (!_started) {
        return;
    }
    if (_threaded) {
        WITH_SEMAPHORE(_sem);
        if (_block_count[_refilling] == 0 && !_eof) {
            _refill_pending = true;
        }
        switch_buffers_locked(t_ms);
        return;
    }

    // synchronous path (unit tests): refill inline
    if (_refill_pending && _block_count[_refilling] == 0 && !_eof) {
        if (_last_refill_ms == 0 || t_ms - _last_refill_ms >= 100) {
            _last_refill_ms = t_ms;
            const int8_t r = refill_block(_refilling);
            if (r < 0) {
                _block_count[_refilling] = 0;
            } else if (_block_count[_refilling] > 0) {
                _last_success_ms = t_ms;
            }
        }
    }
    switch_buffers_locked(t_ms);
}

// rescue_tail_block_locked - a refill that ended at EOF without a position
// frame can never become the playing window (switch_buffers_locked() requires
// _block_count[_refilling] > 0) and the views only expose the pending arrays
// plus the playing slot, so the frames of such a block would never be seen.
// That is the trailing shape: position_count an exact multiple of
// SHOW_STREAM_WINDOW_FRAMES with LIGHT and/or EVENT_ACTION frames after the
// last position frame - the show's final colour, a show-end action.
//
// The frames are APPENDED to the playing window's own arrays rather than
// prepended to _pending_light/_pending_event.  The tail block comes last in the
// stream and both views emit the pending arrays before the playing slot, so
// parking these frames there would deliver them ahead of earlier frames of the
// playing block: same-t_ms events would come out in the wrong frame order, and
// ShowLightPlayer - which scans the track forwards and holds the last sample at
// or before t - would hold the older colour instead of the authored final one.
// Appending keeps the delivered sequence in stream order.
//
// This runs on the consuming thread under _sem, not on the refilling thread:
// the IO thread only ever fills the _refilling slot - except for the first fill,
// where _fill_first points it at the playing slot - and every fill holds
// _io_busy, so checking !_io_busy here means the slot is quiescent and the
// playing slot keeps its single-writer property (the views read it without
// _sem).  _eof guarantees the producer has stopped, that
// no later refill can clear the slot and that no later switch can wipe either
// the playing slot or the pending arrays (a switch needs
// _block_count[_refilling] > 0, which stays 0 at EOF).  Keeping this away from a
// final block that DOES hold position frames is what makes it safe: that block
// is promoted normally, so zeroing its counts here would erase frames the
// switch is about to make playable.
void ShowStreamReader::rescue_tail_block_locked()
{
    if (!_eof || _io_busy || _block_count[_refilling] != 0) {
        return;
    }
    if (_event_count[_refilling] == 0 && _light_count[_refilling] == 0) {
        return;
    }
    // events: the 'fired' filter is defensive only, a block that was never
    // played cannot hold a delivered frame
    for (uint16_t i = 0; i < _event_count[_refilling]; i++) {
        if (!_event[_refilling][i].fired &&
            _event_count[_playing] < SHOW_STREAM_WINDOW_FRAMES) {
            _event[_playing][_event_count[_playing]++] = _event[_refilling][i];
        }
    }
    _event_count[_refilling] = 0;
    // lights carry no 'fired' state in the delivery contract - the parser only
    // initialises that field, light_view() returns every pending and playing
    // frame, the switch carry filters on time rather than on 'fired', and the
    // player consumes the whole ordered track - so every frame of a block that
    // was never visible has to be copied
    for (uint16_t i = 0; i < _light_count[_refilling]; i++) {
        if (_light_count[_playing] < SHOW_STREAM_WINDOW_FRAMES) {
            _light[_playing][_light_count[_playing]++] = _light[_refilling][i];
        }
    }
    _light_count[_refilling] = 0;
}

// switch_buffers_locked - swap windows when the playing window has been
// consumed and the standby block is ready.  Caller holds _sem.
void ShowStreamReader::switch_buffers_locked(uint32_t t_ms)
{
    rescue_tail_block_locked();

    const uint16_t pc = _block_count[_playing];
    if (pc > 0 && t_ms >= _block[_playing][pc - 1].t_ms &&
        _block_count[_refilling] > 0 && !_io_busy) {
        // keep the last frame of the old window as interpolation anchor
        _anchor = _block[_playing][pc - 1];
        _have_anchor = true;
        // carry light frames that have not fired yet across the switch
        _pending_light_count = 0;
        for (uint16_t i = 0; i < _light_count[_playing]; i++) {
            if (_light[_playing][i].t_ms > t_ms) {
                if (_pending_light_count < SHOW_STREAM_WINDOW_FRAMES) {
                    _pending_light[_pending_light_count++] = _light[_playing][i];
                }
            }
        }
        // carry events that have not fired yet across the switch; the
        // 'fired' flag is part of the copied frame
        _pending_event_count = 0;
        for (uint16_t i = 0; i < _event_count[_playing]; i++) {
            if (!_event[_playing][i].fired) {
                if (_pending_event_count < SHOW_STREAM_WINDOW_FRAMES) {
                    _pending_event[_pending_event_count++] = _event[_playing][i];
                }
            }
        }
        _playing = _refilling;
        _refilling = 1 - _playing;
        _block_count[_refilling] = 0;
        _light_count[_refilling] = 0;
        _event_count[_refilling] = 0;
        _refill_pending = true;
    }
}

// position_view - playing window as a contiguous array; when an anchor
// from the previous block is present it is prepended.
bool ShowStreamReader::position_view(const ShowFile::PositionFrame *&frames,
                                     uint16_t &count) const
{
    if (!_started || _block_count[_playing] == 0) {
        return false;
    }
    uint16_t n = 0;
    if (_have_anchor) {
        _view[n++] = _anchor;
    }
    for (uint16_t i = 0; i < _block_count[_playing]; i++) {
        _view[n++] = _block[_playing][i];
    }
    frames = _view;
    count = n;
    return true;
}

bool ShowStreamReader::light_view(const ShowFile::LightEvent *&frames,
                                  uint16_t &count) const
{
    if (!_started) {
        return false;
    }
    uint16_t n = 0;
    for (uint16_t i = 0; i < _pending_light_count; i++) {
        _light_view[n++] = _pending_light[i];
    }
    for (uint16_t i = 0; i < _light_count[_playing]; i++) {
        _light_view[n++] = _light[_playing][i];
    }
    frames = _light_view;
    count = n;
    return count > 0;
}

// event_view - deliver every event that has come due and has not been
// delivered yet.  In frame order: the events carried over from the previous
// window first (they appear earlier in the stream), then the playing block's
// own events.  A delivered event is marked so it can never fire again, even
// after the window that held it has been switched away from.
void ShowStreamReader::event_view(uint32_t t_ms,
                                  bool (*cb)(const ShowFile::Event &ev, void *arg),
                                  void *arg)
{
    if (!_started) {
        return;
    }
    for (uint16_t i = 0; i < _pending_event_count; i++) {
        ShowFile::Event &ev = _pending_event[i];
        if (!ev.fired && ev.t_ms <= t_ms) {
            ev.fired = true;
            if (cb != nullptr) {
                cb(ev, arg);
            }
        }
    }
    for (uint16_t i = 0; i < _event_count[_playing]; i++) {
        ShowFile::Event &ev = _event[_playing][i];
        if (!ev.fired && ev.t_ms <= t_ms) {
            ev.fired = true;
            if (cb != nullptr) {
                cb(ev, arg);
            }
        }
    }
}

// ready_to_play - first block available?
bool ShowStreamReader::ready_to_play() const
{
    WITH_SEMAPHORE(_sem);
    if (!_started) {
        return false;
    }
    if (_failure != ShowFileParser::Failure::NONE) {
        // a refill has rejected the stream: there is nothing to take off for,
        // and the _eof disjunct below must not vouch for a stream that was
        // rejected (a tail that ends in lights only sets _eof with no position
        // frame buffered)
        return false;
    }
    return _block_count[_playing] > 0 || _block_count[_refilling] > 0 || _eof;
}

// can_evaluate - can the reader supply a position frame at time t?
bool ShowStreamReader::can_evaluate(uint32_t t_ms) const
{
    WITH_SEMAPHORE(_sem);
    if (!_started) {
        return false;
    }
    if (_failure != ShowFileParser::Failure::NONE) {
        // the stream was rejected (a structural check, or a frame that cannot
        // be parsed): stop at once instead of riding out the grace period
        // below, so the caller aborts on the next tick and lands the vehicle
        return false;
    }
    if (_eof) {
        if (_eof_premature) {
            // the storage ended before the declared frame count (truncated
            // mid-playback): fall through to the exhaustion grace check so
            // the vehicle stops instead of hovering on the last frame
        } else {
            // natural end of the file; the show end is judged by duration
            // upstream and the last frame is clampable
            return true;
        }
    }
    const uint16_t pc = _block_count[_playing];
    if (pc > 0 && t_ms <= _block[_playing][pc - 1].t_ms) {
        return true;   // covered by the playing window
    }
    if (_block_count[_refilling] > 0) {
        return true;   // standby block ready
    }
    // nothing playable right now: give a grace period of 2s since the
    // last successful refill (covers the startup fill and transient IO
    // failures); past that the stream is considered exhausted.  The
    // synchronous path (unit tests) clocks on the simulated show time,
    // the threaded path on wall time.
    const uint32_t now_ms = _threaded ? AP_HAL::millis() : t_ms;
    return (now_ms - _last_success_ms) <= 2000;
}

uint32_t ShowStreamReader::window_end_ms() const
{
    if (_block_count[_playing] == 0) {
        return 0;
    }
    return _block[_playing][_block_count[_playing] - 1].t_ms;
}

void ShowStreamReader::close()
{
    {
        WITH_SEMAPHORE(_sem);
        _io_stop = true;
    }

    bool thread_alive = false;
    if (_threaded) {
        // wait for the IO thread to observe the stop flag and exit.  The
        // flag was set before thread_create() (see start()) and is only
        // cleared by the thread itself as its last act, so a false value
        // means the thread has already returned - either it saw the stop at
        // entry and never touched the source, or it finished its loop.
        for (uint8_t i = 0; i < 100; i++) {
            {
                WITH_SEMAPHORE(_sem);
                thread_alive = _io_thread_alive;
            }
            if (!thread_alive) {
                break;
            }
            // NOTE: in the gtest/SITL HAL this does not sleep or yield, so
            // the loop can run out while the thread is still executing
            hal.scheduler->delay(5);
        }
    }

    if (thread_alive) {
        // The wait above is bounded and the HAL offers no join: the thread is
        // still running (or has not been scheduled yet) and may still be
        // inside _src->read().  This class must never invalidate a pointer
        // the thread can still dereference, so the source is left open and
        // _src is left alone; only the playback state is torn down.  _io_stop
        // stays set, which is now the only thing bounding the thread.
        WITH_SEMAPHORE(_sem);
        _started = false;
        _loaded = false;
        return;
    }

    if (_src != nullptr) {
        _src->close();
    }
    _src = nullptr;
    _started = false;
    _loaded = false;
    // _io_stop is deliberately left set: a thread that has not been
    // scheduled yet must still see the stop request when it runs, otherwise
    // it would touch the source that was just closed.  start() clears it for
    // the next run (or refuses to run while the thread is still alive).
}
