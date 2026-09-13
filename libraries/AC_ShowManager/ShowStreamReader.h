#pragma once

#include <stdint.h>

#include <AP_HAL/AP_HAL.h>

#include "ShowFile.h"
#include "ShowFileParser.h"

/*
  ShowStreamReader - windowed, dual-buffered reader for the v3
  event-stream show file.

  The whole file is verified (CRC) and its structural checks are run over the
  whole stream before flight, then it is played by reading one block at a time
  sequentially from storage.  A block is up to SHOW_STREAM_WINDOW_FRAMES
  position frames plus the light frames that fall inside that span.  Two
  buffers alternate in a pipeline: while one buffer is being played the other
  is being refilled, so playback never waits on IO unless both buffers are
  exhausted.

  Failure model:
    - a failed refill is retried (rate limited) while the playing
      window still covers the show time.  A read error never discards the
      frames the failed attempt already parsed: they are handed to the caller
      as a short (still usable) block, so playback continues without skipping
      any frame.  Only an attempt that parsed nothing is reported as an IO
      error.
    - a failed structural check is different from either: the frame that broke
      it has been consumed, so the stream cannot be resumed.  It sets _failure,
      and can_evaluate()/ready_to_play() then report false immediately so the
      caller aborts on the next tick instead of waiting out the grace period.
    - a corrupt or unparsable frame is the third case: refill_block() returns -2
      without setting _failure, and the attempt is not compacted, so the position
      frames that attempt had already parsed are dropped.  The caller sees only
      the delay (the retry is rate limited) and no failure, so this case rides the
      grace period in can_evaluate() rather than stopping the show at once.
    - before the first block is in place there is no playing window to cover
      the show time, so nothing can be promoted and playing cannot begin.  The
      first fill therefore keeps targeting the playing slot until it yields a
      position frame: an error on the very first read only delays readiness,
      and the caller sees ready_to_play() false for that period rather than a
      reader that claims to be playable while position_view() has nothing to
      show.  A stream that never yields a position frame (a file whose whole
      stream is lights/events, or one truncated before its first position
      frame) does not reach playback at all: load_and_verify()'s pass-3 gate
      rejects an empty block 0 with UNKNOWN_EVENT, so the reader is never
      loaded, never started, and ready_to_play() is false from the start -
      its _eof disjunct is never what stands between such a file and takeoff.
      Once _failure *is* set during playback, can_evaluate()/ready_to_play()
      report false immediately (their _failure gate), not after the grace
      period in can_evaluate() expires.
    - can_evaluate(t) reports whether the next frame at time t is
      available; the caller (ModeShow) aborts the show when it is not
      (i.e. the position window is truly exhausted and not at EOF).
    - light frames are best effort: if unreadable the last colour
      simply holds (no safety impact).

  Pure logic apart from the injected BlockSource, so it is unit-tested
  with gtest using an in-memory source that can inject read failures.
*/

#ifndef SHOW_STREAM_WINDOW_FRAMES
#define SHOW_STREAM_WINDOW_FRAMES 128
#endif

// size of the byte staging buffer used while parsing frames from storage
#ifndef SHOW_STREAM_IO_BUF
#define SHOW_STREAM_IO_BUF 512
#endif

class ShowStreamReader {
public:

    // sequential byte source abstraction (real FS or test double)
    class BlockSource {
    public:
        virtual ~BlockSource() {}
        // open the file and position at byte 0; false on error
        virtual bool open() = 0;
        // read up to len bytes at the current position; returns bytes
        // read (>0), 0 on EOF, -1 on error
        virtual int32_t read(void *buf, uint32_t len) = 0;
        // reposition to byte 0 (after verification, before playback)
        virtual bool rewind() = 0;
        virtual void close() = 0;
    };

    ShowStreamReader();
    CLASS_NO_COPY(ShowStreamReader);
    // asks the IO thread to stop; the HAL has no join, so shutting the thread
    // down is best effort (see close())
    ~ShowStreamReader();

    // run the refills on a dedicated IO thread (required in flight:
    // ArduPilot forbids file IO on the main thread while armed).  When
    // disabled (default) refills happen synchronously inside update(),
    // which keeps the logic unit-testable without threads.
    void enable_io_thread(bool enable) { _threaded = enable; }
    bool io_thread_enabled() const { return _threaded; }

    // verify the whole file (header + CRC) and then run the incremental
    // structural checks of spec 6.6 over the WHOLE event stream before
    // playback.  On success the source is left OPEN at the position pass 3 read
    // to (pass 3 reads ahead of block 0), not rewound: every start() rewinds it
    // itself, synchronously or on the IO thread.  Closes it on failure.  The
    // stream is ordered by t_ms (ShowFile.h), so a frame of any type may not
    // carry an earlier time than a frame already parsed; the first position
    // frame must sit at t == 0; the position track must increase strictly; and
    // no two adjacent position samples may imply a speed above the limit set by
    // set_max_speed_mms().  A rejected file leaves _failure set and loaded()
    // false.
    bool load_and_verify(BlockSource &src);

    // Implied-speed gate (spec 6.6.3): reject a file whose consecutive
    // position samples imply a speed above max_speed_mms (mm/s).  0
    // disables the gate.  Must be called before load_and_verify().
    void set_max_speed_mms(uint32_t max_speed_mms) { _max_speed_mms = max_speed_mms; }

    // start streaming: read block 0; the standby refill starts on the
    // first update().
    bool start();

    // 50Hz: switch windows when consumed and keep the standby full
    // (rate-limited retries on IO failure).
    void update(uint32_t t_ms);

    // assemble the playing window (previous block's last position frame
    // as anchor, then this block's frames) into a contiguous view.
    bool position_view(const ShowFile::PositionFrame *&frames, uint16_t &count) const;
    // light frames of the playing block (best effort, no anchor)
    bool light_view(const ShowFile::LightEvent *&frames, uint16_t &count) const;

    // deliver every event whose time has been reached and that has not been
    // delivered yet (t_ms >= event time, spec 6.5), in frame order, calling
    // cb once per event.  A delivered event is marked and can never be
    // delivered again, including across a window switch: the "already fired"
    // flag travels with the frame when it is carried over as a pending event.
    // cb == nullptr is allowed (the event is still consumed, so the caller
    // cannot use this to peek).  Does nothing before start().
    void event_view(uint32_t t_ms, bool (*cb)(const ShowFile::Event &ev, void *arg), void *arg);

    // true once the first block is playable (started and at least one
    // position frame is buffered, or EOF) and no structural check has failed.
    // ModeShow requires this before beginning the performance.
    bool ready_to_play() const;

    // true while a position frame at time t is (or will be) available: the
    // playing window covers t, or the standby block is ready, or the source is
    // at EOF (end of show is judged by duration upstream).  False once a
    // structural check has failed: the stream it described is gone, so the
    // caller must stop instead of riding out the grace period below.
    bool can_evaluate(uint32_t t_ms) const;

    bool started() const { return _started; }
    bool loaded() const { return _loaded; }
    bool eof() const { return _eof; }
    uint32_t window_end_ms() const;

    ShowFileParser::Failure failure() const { return _failure; }
    // which position segment tripped the implied-speed gate (1-based); 0 when
    // the failure was not BAD_SPEED
    uint16_t failure_segment_index() const { return _failure_segment; }
    uint16_t drone_id() const { return _parser.drone_id(); }
    uint32_t duration_ms() const { return _parser.duration_ms(); }
    uint32_t position_count() const { return _parser.position_count(); }
    uint32_t light_count() const { return _parser.light_count(); }
    uint8_t segment_count() const { return _parser.segment_count(); }
    uint32_t event_count() const { return _parser.event_count(); }

    // file fidelity metadata (spec 6.8): the tool's declared maximum path
    // deviation in micrometres (0 when it declared none), and the v3 header
    // flags byte (bit0 = FLAG_POSITION_VERIFIED)
    uint32_t max_dev_um() const { return _parser.max_dev_um(); }
    uint8_t flags() const { return _parser.flags(); }

    void close();

    // unit-test accessors.  The three IO-thread flags are read under _sem:
    // the thread writes them under _sem, so a plain read here would be a data
    // race and could sample a stale value
    uint8_t test_playing() const { return _playing; }
    uint16_t test_block_count(uint8_t buf) const { return _block_count[buf]; }
    uint16_t test_light_count(uint8_t buf) const { return _light_count[buf]; }
    uint16_t test_event_count(uint8_t buf) const { return _event_count[buf]; }
    uint16_t test_pending_event_count() const { return _pending_event_count; }
    bool test_anchor() const { return _have_anchor; }
    bool test_busy() const
    {
        WITH_SEMAPHORE(_sem);
        return _io_busy;
    }
    bool test_fill_first() const
    {
        WITH_SEMAPHORE(_sem);
        return _fill_first;
    }
    bool test_refill_pending() const
    {
        WITH_SEMAPHORE(_sem);
        return _refill_pending;
    }
    // true when the IO thread has no refill in flight; both flags are sampled
    // together under _sem so a poll cannot mix a stale value with a fresh one
    bool test_io_idle() const
    {
        WITH_SEMAPHORE(_sem);
        return !_io_busy && !_refill_pending;
    }
    // true while an IO thread exists and has not exited
    bool test_io_thread_alive() const
    {
        WITH_SEMAPHORE(_sem);
        return _io_thread_alive;
    }
    // true while the reader still holds a source it may hand to the thread
    bool test_has_source() const { return _src != nullptr; }

private:

    // parse events from the source into buffer 'buf' until it holds
    // SHOW_STREAM_WINDOW_FRAMES position frames, EOF or error.
    // returns 1 block complete, 0 EOF, -1 IO error, -2 buffered data
    // that cannot be parsed and is not a partial frame, and REFILL_STOPPED
    // when 'stop_aware' is set and a stop request was seen before a new read
    // was started (the caller must abandon the block, not retry it).
    // REFILL_BAD_TIME_ORDER / REFILL_BAD_FIRST_FRAME / REFILL_BAD_SPEED (spec
    // 6.6) report a structural rejection; each leaves the reason in _failure.
    // A retry cannot make the block playable: the frame that was rejected has
    // already been consumed from the source, so the stream it belonged to is
    // gone either way.
    int8_t refill_block(uint8_t buf, bool stop_aware = false);

    // the shared time-order check (spec 6.6.1) for ONE parsed frame: it may not
    // carry an earlier t_ms than any frame already parsed, of any type
    // (equality is legal).  Leaves the reason in _failure; true when the frame
    // is in order.
    bool check_time_order(uint32_t t_ms);

    // implied speed between this position frame and the previous one, against
    // _max_speed_mms; called with the ordering checks already passed, so
    // dt > 0 when it divides.  true when the segment is acceptable.
    bool implied_speed_ok(const ShowFile::PositionFrame &pf) const;

    // drop the incremental structural-check state so a new parse starts clean
    void reset_structural_checks();

    // run the structural checks over the whole event stream, keeping no frames
    // (the parse stacks land in the two block slots and are discarded).  Returns
    // false with _failure set when a check rejects, or when the stream cannot
    // be parsed or is truncated.
    bool walk_structural_checks();

    // refill_block() result meaning "the IO thread was asked to stop"; it is
    // deliberately distinct from -2 (corrupt data) because the caller must
    // stop rather than retry
    static constexpr int8_t REFILL_STOPPED = -3;
    // structural-check rejections (spec 6.6).  The reason is in _failure; they
    // are distinct from -2 so the caller does not report a structural failure
    // as a corrupt frame.
    static constexpr int8_t REFILL_BAD_TIME_ORDER = -4;
    static constexpr int8_t REFILL_BAD_FIRST_FRAME = -5;
    static constexpr int8_t REFILL_BAD_SPEED = -6;

    void io_thread_main();
    void switch_buffers_locked(uint32_t t_ms);   // caller holds _sem
    // move the frames of a block that can never become the playing window
    // (a tail block holding no position frame) into the playing slot
    void rescue_tail_block_locked();             // caller holds _sem
    // read past magic + header + segments to the event stream start
    bool skip_header();

    ShowFileParser _parser;
    BlockSource *_src;
    mutable HAL_Semaphore _sem;
    bool _threaded;          // refill on an IO thread
    bool _io_stop;           // stop request for the IO thread
    bool _io_busy;           // IO thread is currently refilling
    bool _fill_first;        // the first refill fills the playing slot
    bool _io_thread_alive;   // an IO thread exists (or a start() has claimed
                             // one) and has not exited yet; set under _sem
                             // before thread_create(), cleared by the thread
                             // itself just before it exits.  While it is true
                             // _src must not be closed or nulled, and no
                             // second IO thread may be created.

    // per-buffer block data.  Capacity is SHOW_STREAM_WINDOW_FRAMES (128)
    // frames per window for each kind, independent of how many position frames
    // the block holds.  rescue_tail_block_locked() may append a trailing
    // block's frames to the playing slot, which shares the same 128-frame
    // budget, so a window carrying more than that silently loses the excess
    // (every append is capacity-guarded; the stream stays well-formed).  That
    // is the accepted trade-off from the design; the constant is not widened
    // here.  Note the rescue appends to the playing slot, so a playing window
    // already holding 128 light frames has no room for the rescued ones - and
    // those are the frames the stream ends on, so what the cap costs can be the
    // authored final colour.  (Keeping the rescue on the pending array would
    // leave that margin, but it is provably wrong for frame order; see
    // rescue_tail_block_locked().)
    //
    // Known loss, recorded rather than left implicit: switch_buffers_locked()
    // unconditionally resets _pending_light_count/_pending_event_count and
    // re-carries only from the playing slot, so a pending frame is dropped if
    // the caller skips light_view()/event_view() for a whole window.
    // (A file whose t_ms is not ordered, or that breaks any other structural
    // check, no longer reaches playback: load_and_verify() walks the whole
    // stream and rejects it before start().)
    ShowFile::PositionFrame _block[2][SHOW_STREAM_WINDOW_FRAMES];
    uint16_t _block_count[2];
    ShowFile::LightEvent _light[2][SHOW_STREAM_WINDOW_FRAMES];
    uint16_t _light_count[2];
    ShowFile::Event _event[2][SHOW_STREAM_WINDOW_FRAMES];
    uint16_t _event_count[2];

    // interpolation anchor: last position frame of the previous block
    // (kept across a window switch so cross-block interpolation works)
    ShowFile::PositionFrame _anchor;
    bool _have_anchor;

    // assembled contiguous views for position_view()/light_view()
    mutable ShowFile::PositionFrame _view[SHOW_STREAM_WINDOW_FRAMES + 1];
    mutable ShowFile::LightEvent _light_view[2 * SHOW_STREAM_WINDOW_FRAMES];
    // light frames of the previous window that were still in the future when
    // the window switched (t_ms > current show time); carried over.  Lights
    // carry no 'fired' state in the delivery contract - the player consumes the
    // whole ordered track - so the switch filters them by time, not by 'fired'
    ShowFile::LightEvent _pending_light[SHOW_STREAM_WINDOW_FRAMES];
    uint16_t _pending_light_count;
    // events from the previous window that had not fired when the window
    // switched; the 'fired' flag travels with the frame, which is what makes
    // "fire once" survive the switch
    ShowFile::Event _pending_event[SHOW_STREAM_WINDOW_FRAMES];
    uint16_t _pending_event_count;

    // slot indices.  Only the constructor initialises these; start() does not,
    // and the synchronous path always refills block 0, so a synchronous-mode
    // restart after a window switch would leave _playing on an empty slot.  Not
    // reachable in flight - AC_ShowManager always enables the IO thread, whose
    // first fill targets _fill_first ? _playing : _refilling - so it is recorded
    // here rather than fixed.
    uint8_t _playing;
    uint8_t _refilling;
    bool _refill_pending;      // standby buffer needs (re)filling
    bool _started;
    bool _eof;
    bool _eof_premature;       // EOF before the declared frame count
                               // (storage truncated mid-playback)
    bool _loaded;

    uint32_t _expected_kf;     // position frames declared in the header
    uint32_t _kf_filled;       // position frames parsed since start()

    uint32_t _last_refill_ms;
    uint32_t _last_success_ms;    // last successful refill (main-loop ms)

    // _sem covers the published control flags (_io_stop, _io_busy,
    // _refill_pending, _fill_first, _playing/_refilling, _started, _loaded,
    // _io_thread_alive).  It does NOT cover the parse state.  The IO thread
    // writes these fields WITHOUT holding it (the refill takes the lock only to
    // publish its result), and the loading thread writes them in
    // load_and_verify() while no thread exists:
    //   _eof, _eof_premature,
    //   the target slot's _block_count/_light_count/_event_count,
    //   _io_len, _io_pos, _kf_filled,
    //   _last_any_t_ms, _have_any_frame, _last_pos, _have_last_pos,
    //   _pos_segments, _failure, _failure_segment.
    // _last_refill_ms is unlocked as well, but the IO thread writes it in its
    // loop body rather than inside refill_block(), and the synchronous update()
    // path writes it too.
    // The real mutual exclusion for "which slot is being written" is _io_busy:
    // the thread claims a slot under _sem (seeing an empty count there) before
    // it enters refill_block(), and the read side takes _sem for the flags
    // only.  These members are not atomic, so a read concurrent with an
    // unfenced write is a data race in the formal sense; this is documented
    // rather than hidden.
    //
    // _io_len and _io_pos are private to whichever context is refilling (the IO
    // thread when threaded), so they are not read on the flight path at all.
    //
    // The read side *is* on the flight path: AC_ShowManager::stream_can_evaluate()
    // reaches can_evaluate() at control rate during a performance, and
    // ready_to_play() is read at the takeoff gate.  A stale read is benign
    // because the fields are monotonic within a run apart from a terminal
    // failure: _eof/_eof_premature go false -> true, the counts only grow
    // within a block, and _failure only goes NONE -> rejected.  What a stale
    // read can therefore cost is one polling interval of delay - a takeoff held
    // one tick longer, or an abort seen on the next tick instead of this one
    // (the locked readers of these fields, update(), ready_to_play(),
    // can_evaluate() and rescue_tail_block_locked(), inherit that same bound).
    // It is benign on the supported targets also because _failure is a single
    // byte (stored without tearing), the only consumer compares it against NONE,
    // and a stale NONE can only delay the abort by that one interval.  A caller
    // must still not treat any of these as a lock-protected value.
    ShowFileParser::Failure _failure;
    uint16_t _failure_segment;           // segment that tripped the gate

    // incremental structural checks (spec 6.6).  The format orders ONE stream
    // by t_ms (ShowFile.h), so the tracks are not ordered independently:
    // check_time_order() holds every parsed frame, of any type, to
    // t_ms >= _last_any_t_ms (equality is legal, an inversion is not), and the
    // position track additionally has to increase strictly, which is what keeps
    // a segment's length non-zero.  The state deliberately persists across
    // refill_block() calls (a block boundary is not a check boundary): only
    // reset_structural_checks() clears it, from the constructor,
    // load_and_verify() before its walks and start(), which all begin a new
    // parse at byte 0.
    uint32_t _last_any_t_ms;             // time of the last frame of any type
    bool _have_any_frame;
    ShowFile::PositionFrame _last_pos;   // last position frame parsed
    bool _have_last_pos;
    uint32_t _max_speed_mms;             // 0 = gate disabled
    uint16_t _pos_segments;              // position segments seen so far
    // (the light track needs no state of its own: a light is checked against
    // the whole stream, and the position track's strict rule uses _last_pos)

    // persistent IO staging buffer: bytes read from the source that have
    // not been consumed by the current block are carried across refills
    uint8_t _io[SHOW_STREAM_IO_BUF];
    uint32_t _io_len;
    uint32_t _io_pos;
};
