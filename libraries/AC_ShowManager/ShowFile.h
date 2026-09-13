#pragma once

#include <stdint.h>

/*
  Drone show choreography file format v3 - time-ordered event stream.

  The definitions in this header are normative: they state what the bytes
  mean and what any reader must do with them to reproduce the designed
  path.  They are not a description of the current state of any particular
  implementation in this tree.

  File layout (little-endian, fixed-size integers, no padding):
    magic:        "SHOW" (4 bytes, NOT covered by the CRC)
    header:       36 bytes (version, flags, drone_id, duration_ms,
                   frame_count, position_count, light_count, event_count,
                   max_dev_um, segment_count, reserved[3], crc32)
    segments:     segment_count x 12 bytes (name[4] | start_ms | end_ms)
    event stream: frame_count frames ordered by t_ms

  The header field offsets are listed in ShowFileParser::parse_header; the
  segment table starts at absolute byte 4 + HEADER_SIZE = 40.

  Each frame:
    type(1B) t_ms(4B) <payload>
      type 1 = POSITION (17 bytes): x/y/z int32 mm
      type 2 = LIGHT    ( 8 bytes): r/g/b uint8
      type 3 = EVENT_ACTION (13 bytes): code uint16, p1/p2/p3 int16
    Unknown types are rejected at parse time; SHOW_MAX_FRAME_SIZE must be
    raised in the same commit as any new, larger frame type, because the
    streaming reader uses it to tell a partial frame from a corrupt one.

  The crc32 field holds the CRC of bytes [4,36) concatenated with
  bytes [40, end of file) - i.e. everything except the 4 magic bytes and
  the 4 stored-crc bytes themselves.  This is deliberately NOT the CRC of
  the whole file (see spec 3): it can therefore NOT be compared directly
  against MAVLink FTP CalcFileCRC32, which covers the whole file.

  Coordinates are in the show frame: x = east, y = north, z = up,
  millimetres.  The show frame is rotated onto the field by
  AC_ShowManager::show_xy_to_north_east(); POSITION and any velocity
  feedforward derived from it must go through that one transform.

  The stream is played sequentially from storage with a sliding window
  (see ShowStreamReader); no frame count limit is imposed beyond the
  uint32 header fields and what fits on the storage medium.  A reader
  must perform the load-time structural checks (strictly increasing
  t_ms, first position frame at t == 0, implied speed) before playing;
  the rest of the semantic validation (tolerance, last sample >=
  duration_ms, feasibility) is the responsibility of the show authoring
  tool.
*/

namespace ShowFile {

    static const uint8_t MAGIC[4] = { 'S', 'H', 'O', 'W' };
    static const uint8_t FORMAT_VERSION = 3;

    // frame types
    static const uint8_t EVENT_POSITION = 1;
    static const uint8_t EVENT_LIGHT = 2;
    static const uint8_t EVENT_ACTION = 3;

    // on-disk frame sizes (bytes, type + t_ms + payload)
    static const uint8_t POSITION_FRAME_SIZE = 17;
    static const uint8_t LIGHT_FRAME_SIZE = 8;
    static const uint8_t EVENT_FRAME_SIZE = 13;

    // the largest frame on disk.  The streaming reader treats "at least
    // this many buffered bytes that will not parse" as corruption, so a
    // new frame type larger than this must bump the constant.
    static const uint8_t SHOW_MAX_FRAME_SIZE = 17;

    // header field offsets (bytes after the magic).  max_dev_um gets a full
    // u32 rather than being packed into the three reserved bytes: a 24-bit
    // field would have to be hand-assembled in C++, JS and Python, which is
    // exactly the cross-language drift this format exists to avoid.  The
    // cost is 4 bytes per file (negligible in a ~29 KB show).  The three
    // reserved bytes stay reserved for future use.
    static const uint8_t HEADER_SIZE = 36;
    static const uint8_t MAX_DEV_OFFSET = 24;   // offset of max_dev_um (u32)
    static const uint8_t CRC_OFFSET = 32;       // offset of the stored crc32
    static const uint8_t FLAGS_OFFSET = 1;
    static const uint8_t SEGMENT_SIZE = 12;
    static const uint8_t SEGMENT_TABLE_OFFSET = 4 + HEADER_SIZE;    // 40

    // flags bits (header byte 5; only bit0 is defined in v3)
    static const uint8_t FLAG_POSITION_VERIFIED = 0x01;

    // event code allocation (spec 6.5): 0x0000 is invalid, 0x0001-0x00FF
    // is reserved for firmware built-ins, 0x0100-0xFFFF for tools/site
    static const uint16_t EVENT_CODE_BUILTIN_MIN = 0x0001;
    static const uint16_t EVENT_CODE_BUILTIN_MAX = 0x00FF;
    static const uint16_t EVENT_CODE_CUSTOM_MIN = 0x0100;

    // per-field range limits (enforced by the authoring tool)
    static const int32_t POS_LIMIT_MM = 10000000;   // 10 km

    // a single trajectory sample (POSITION frame payload).  v3 has no
    // velocity and no yaw: the feedforward velocity is derived on board
    // from the segment between two samples (ShowPlayer).
    struct PositionFrame {
        uint32_t t_ms;          // time since show start
        int32_t x_mm;           // show coords: x = east, millimetres
        int32_t y_mm;           // show coords: y = north, millimetres
        int32_t z_mm;           // show coords: z = up, millimetres
    };

    // a single light frame (LIGHT payload): one overall colour sample.
    // The colour is linearly interpolated between frames.
    struct LightEvent {
        uint32_t t_ms;
        uint8_t r;
        uint8_t g;
        uint8_t b;
        // reader state, not part of the file: the parser initialises it to
        // false, and the light delivery path does not consult it (the player
        // consumes the whole ordered track).  Event::fired is the flag the
        // event path actually acts on.
        bool fired;
    };

    // a single typed one-shot action (EVENT_ACTION payload)
    struct Event {
        uint32_t t_ms;
        uint16_t code;          // 0x0000 invalid; see the code ranges above
        int16_t p1;
        int16_t p2;
        int16_t p3;
        // reader state: this event has already been delivered once.  The
        // flag travels with the frame when it is carried across a window
        // switch, which is what makes "fire once" survive a window switch.
        bool fired;
    };

    // a show segment (12 bytes on disk) - display metadata only, the
    // firmware skips it.  The name is NOT NUL terminated; do not add a
    // fifth byte, that would desynchronise the on-disk layout.
    struct Segment {
        char name[4];
        uint32_t start_ms;
        uint32_t end_ms;
    };
    static_assert(sizeof(Segment) == 12, "Segment must match the 12-byte disk layout");
}
