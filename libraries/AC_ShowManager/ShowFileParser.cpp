#include "ShowFileParser.h"

#include <AP_Math/crc.h>

bool ShowFileParser::read_u8(const uint8_t *&p, const uint8_t *end, uint8_t &v) const
{
    if (p >= end) {
        return false;
    }
    v = *p++;
    return true;
}

bool ShowFileParser::read_u16(const uint8_t *&p, const uint8_t *end, uint16_t &v) const
{
    if (end - p < 2) {
        return false;
    }
    v = (uint16_t)p[0] | ((uint16_t)p[1] << 8);
    p += 2;
    return true;
}

bool ShowFileParser::read_u32(const uint8_t *&p, const uint8_t *end, uint32_t &v) const
{
    if (end - p < 4) {
        return false;
    }
    v = (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
    p += 4;
    return true;
}

bool ShowFileParser::read_i16(const uint8_t *&p, const uint8_t *end, int16_t &v) const
{
    uint16_t tmp;
    if (!read_u16(p, end, tmp)) {
        return false;
    }
    v = (int16_t)tmp;
    return true;
}

bool ShowFileParser::read_i32(const uint8_t *&p, const uint8_t *end, int32_t &v) const
{
    uint32_t tmp;
    if (!read_u32(p, end, tmp)) {
        return false;
    }
    v = (int32_t)tmp;
    return true;
}

// reset all state so a new parse can be attempted
void ShowFileParser::reset()
{
    _loaded = false;
    _failure = Failure::NONE;
    _drone_id = 0;
    _duration_ms = 0;
    _frame_count = 0;
    _position_count = 0;
    _light_count = 0;
    _event_count = 0;
    _segment_count = 0;
    _max_dev_um = 0;
    _flags = 0;
}

// parse_header - magic, the 36-byte v3 header and the segment table count;
// metadata only (the segment bytes themselves are skipped by the caller)
bool ShowFileParser::parse_header(const uint8_t *data, uint32_t len)
{
    reset();

    const uint8_t *p = data;
    const uint8_t *end = data + len;

    // magic (not covered by the CRC)
    if (len < 4 || p[0] != ShowFile::MAGIC[0] || p[1] != ShowFile::MAGIC[1] ||
        p[2] != ShowFile::MAGIC[2] || p[3] != ShowFile::MAGIC[3]) {
        _failure = Failure::INVALID_MAGIC;
        return false;
    }
    p += 4;
    if (len < 4 + ShowFile::HEADER_SIZE) {
        _failure = Failure::TRUNCATED;
        return false;
    }

    uint8_t version;
    // absolute 4..28 (header 0..23): version, flags, drone_id, duration_ms,
    // frame_count, position_count, light_count, event_count
    if (!read_u8(p, end, version) || !read_u8(p, end, _flags) ||
        !read_u16(p, end, _drone_id) || !read_u32(p, end, _duration_ms) ||
        !read_u32(p, end, _frame_count) || !read_u32(p, end, _position_count) ||
        !read_u32(p, end, _light_count) || !read_u32(p, end, _event_count)) {
        _failure = Failure::TRUNCATED;
        return false;
    }
    // absolute 28..31 (header 24..27): max_dev_um, a full u32
    if (!read_u32(p, end, _max_dev_um)) {
        _failure = Failure::TRUNCATED;
        return false;
    }
    // absolute 32 (header 28): segment_count
    if (!read_u8(p, end, _segment_count)) {
        _failure = Failure::TRUNCATED;
        return false;
    }
    // absolute 33..35 (header 29..31): three reserved bytes, written as 0 and
    // not interpreted.  They are also outside the CRC span [4,36).
    if (end - p < 3) {
        _failure = Failure::TRUNCATED;
        return false;
    }
    p += 3;
    // absolute 36..39 (header 32..35): the stored crc32.  It is verified by
    // ShowStreamReader against the whole-file CRC pass; not interpreted here.
    if (end - p < 4) {
        _failure = Failure::TRUNCATED;
        return false;
    }
    p += 4;

    if (version != ShowFile::FORMAT_VERSION) {
        _failure = Failure::UNSUPPORTED_VERSION;
        return false;
    }
    if (_frame_count != (uint64_t)_position_count + _light_count + _event_count) {
        _failure = Failure::BAD_FRAME_COUNT;
        return false;
    }
    // the segment table is display metadata inside the CRC-covered span; the
    // firmware does not interpret it, but the count must still fit in the
    // buffer handed to us so a truncated file is reported as TRUNCATED.
    if ((uint64_t)len < (uint64_t)ShowFile::SEGMENT_TABLE_OFFSET +
                        (uint64_t)_segment_count * ShowFile::SEGMENT_SIZE) {
        _failure = Failure::TRUNCATED;
        return false;
    }

    _loaded = true;
    return true;
}

// crc_accumulate - crc32 over one block at a known file offset, skipping
// the magic bytes [0,4) and the stored-crc field [36,40) (absolute file
// offsets).  This is the CRC span of spec 3: [4,36) union [40,EOF).
uint32_t ShowFileParser::crc_accumulate(const uint8_t *data, uint32_t len,
                                        uint32_t file_offset, uint32_t crc)
{
    for (uint32_t i = 0; i < len; i++) {
        const uint32_t off = file_offset + i;
        if (off < 4 || (off >= 4 + ShowFile::CRC_OFFSET &&
                        off < 4 + ShowFile::CRC_OFFSET + 4)) {
            continue;
        }
        crc ^= data[i];
        for (uint8_t b = 0; b < 8; b++) {
            crc = (crc >> 1) ^ (0xEDB88320 & -(crc & 1));
        }
    }
    return crc;
}

// parse_event - parse one frame and advance p past it.  See the header
// comment for the "no partial consumption" contract.
bool ShowFileParser::parse_event(const uint8_t *&p, const uint8_t *end,
                                 uint8_t &type, uint32_t &t_ms,
                                 ShowFile::PositionFrame &pf,
                                 ShowFile::LightEvent &le,
                                 ShowFile::Event &ev) const
{
    // parse into q and only commit p once the whole frame is known to be
    // there, so a frame that spans the read boundary consumes nothing
    const uint8_t *q = p;
    if (!read_u8(q, end, type) || !read_u32(q, end, t_ms)) {
        return false;
    }
    switch (type) {
    case ShowFile::EVENT_POSITION: {
        // payload: x/y/z int32 = 12 bytes (frame total 17)
        pf.t_ms = t_ms;
        if (!read_i32(q, end, pf.x_mm) || !read_i32(q, end, pf.y_mm) ||
            !read_i32(q, end, pf.z_mm)) {
            return false;
        }
        p = q;
        return true;
    }
    case ShowFile::EVENT_LIGHT: {
        // payload: r/g/b uint8 = 3 bytes (frame total 8)
        le.t_ms = t_ms;
        if (!read_u8(q, end, le.r) || !read_u8(q, end, le.g) ||
            !read_u8(q, end, le.b)) {
            return false;
        }
        le.fired = false;
        p = q;
        return true;
    }
    case ShowFile::EVENT_ACTION: {
        // payload: code u16, p1/p2/p3 i16 = 10 bytes (frame total 13)
        ev.t_ms = t_ms;
        if (!read_u16(q, end, ev.code) || ev.code == 0x0000) {
            // 0x0000 is not a legal event code (spec 6.5)
            return false;
        }
        if (!read_i16(q, end, ev.p1) || !read_i16(q, end, ev.p2) ||
            !read_i16(q, end, ev.p3)) {
            return false;
        }
        ev.fired = false;
        p = q;
        return true;
    }
    default:
        return false;
    }
}
