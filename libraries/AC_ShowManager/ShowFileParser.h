#pragma once

#include <stdint.h>
#include "ShowFile.h"

/*
  Parser for the drone show v3 event-stream file format.  Pure logic
  with no HAL dependencies so it can be unit-tested with gtest.

  The v3 file is streamed from storage (see ShowStreamReader); this
  parser only:
    - parses the fixed 36-byte header and the segment table (metadata),
    - walks the event stream one frame at a time (parse_event),
    - accumulates the file CRC over streaming blocks (crc_accumulate).
  It does NOT hold the frames in memory.
*/
class ShowFileParser {
public:

    // failure reasons reported by the parser / streaming verifier
    enum class Failure : uint8_t {
        NONE = 0,
        INVALID_MAGIC,
        UNSUPPORTED_VERSION,
        BAD_CRC,
        TRUNCATED,
        EXTRA_DATA,
        UNKNOWN_EVENT,
        BAD_FRAME_COUNT,
        // structural checks done incrementally while streaming
        BAD_TIME_ORDER,     // t_ms not strictly increasing
        BAD_FIRST_FRAME,    // first position frame is not at t == 0
        BAD_SPEED,          // implied speed between samples > SHOW_MAX_SPEED
    };

    // parse magic + the 36-byte header + the segment table length from the
    // start of the file.  data must hold at least the header; the segment
    // table contents are skipped by the reader (only their count is kept).
    // Length checks beyond the header and the CRC are handled by the
    // streaming verifier.  returns true on success.
    bool parse_header(const uint8_t *data, uint32_t len);

    // reset all state so a new parse can be attempted
    void reset();

    bool loaded() const { return _loaded; }
    Failure failure() const { return _failure; }

    uint16_t drone_id() const { return _drone_id; }
    uint32_t duration_ms() const { return _duration_ms; }
    uint32_t frame_count() const { return _frame_count; }
    uint32_t position_count() const { return _position_count; }
    uint32_t light_count() const { return _light_count; }
    uint32_t event_count() const { return _event_count; }
    uint8_t segment_count() const { return _segment_count; }
    uint32_t max_dev_um() const { return _max_dev_um; }
    uint8_t flags() const { return _flags; }

    // crc32 (init 0, no final xor, poly 0xEDB88320) over one block of
    // the file at the given absolute file offset.  The magic bytes
    // [0,4) and the stored-crc field [36,40) are skipped so the caller
    // can feed arbitrary read blocks in order.
    static uint32_t crc_accumulate(const uint8_t *data, uint32_t len,
                                   uint32_t file_offset, uint32_t crc);

    // parse one frame from the stream, advancing p past the whole frame.
    // On success sets type and t_ms and fills the payload struct matching
    // the frame type.  Returns false - WITHOUT advancing p and WITHOUT
    // consuming any byte - when the frame is incomplete (the bytes left
    // cannot hold the frame its type implies), when the type is unknown or
    // when an EVENT_ACTION carries the illegal code 0x0000.  That contract
    // is what lets ShowStreamReader distinguish a partial frame (retry after
    // the next read) from a corrupt one; the reader classifies with
    // SHOW_MAX_FRAME_SIZE, because a complete frame may legitimately be
    // shorter than that (an EVENT_ACTION at the end of the stream).
    bool parse_event(const uint8_t *&p, const uint8_t *end,
                     uint8_t &type, uint32_t &t_ms,
                     ShowFile::PositionFrame &pf,
                     ShowFile::LightEvent &le,
                     ShowFile::Event &ev) const;

private:

    // bounds-checked little-endian readers; return false on overrun
    bool read_u8(const uint8_t *&p, const uint8_t *end, uint8_t &v) const;
    bool read_u16(const uint8_t *&p, const uint8_t *end, uint16_t &v) const;
    bool read_u32(const uint8_t *&p, const uint8_t *end, uint32_t &v) const;
    bool read_i16(const uint8_t *&p, const uint8_t *end, int16_t &v) const;
    bool read_i32(const uint8_t *&p, const uint8_t *end, int32_t &v) const;

    uint16_t _drone_id;
    uint32_t _duration_ms;
    uint32_t _frame_count;
    uint32_t _position_count;
    uint32_t _light_count;
    uint32_t _event_count;
    uint8_t _segment_count;
    uint32_t _max_dev_um;
    uint8_t _flags;
    bool _loaded;
    Failure _failure;
};
