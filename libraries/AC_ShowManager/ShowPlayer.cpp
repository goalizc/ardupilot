#include "ShowPlayer.h"

// set_track - set the position track to play
void ShowPlayer::set_track(const ShowFile::PositionFrame *keyframes, uint16_t count)
{
    _keyframes = keyframes;
    _count = count;
}

// evaluate - linearly interpolate the track at t_ms and derive the segment
// velocity feedforward at t_ms
bool ShowPlayer::evaluate(uint32_t t_ms, ShowFile::PositionFrame &out, Vector3f &vel_show) const
{
    vel_show.zero();
    if (_count == 0 || _keyframes == nullptr) {
        return false;
    }
    if (t_ms <= _keyframes[0].t_ms) {
        out = _keyframes[0];
        return true;
    }
    if (t_ms >= _keyframes[_count - 1].t_ms) {
        out = _keyframes[_count - 1];
        return true;
    }

    // find the bracketing positions
    uint16_t i = 0;
    while (i + 1 < _count && _keyframes[i + 1].t_ms < t_ms) {
        i++;
    }
    const ShowFile::PositionFrame &a = _keyframes[i];
    const ShowFile::PositionFrame &b = _keyframes[i + 1];
    const float frac = (float)(t_ms - a.t_ms) / (float)(b.t_ms - a.t_ms);

    out.t_ms = t_ms;
    out.x_mm = a.x_mm + (int32_t)((b.x_mm - a.x_mm) * frac);
    out.y_mm = a.y_mm + (int32_t)((b.y_mm - a.y_mm) * frac);
    out.z_mm = a.z_mm + (int32_t)((b.z_mm - a.z_mm) * frac);

    // derived feedforward: the segment's constant velocity in show-frame
    // mm/s.  The bracket search above stops with a.t_ms < t_ms <= b.t_ms, so
    // the segment is never zero-length even when the track carries duplicate
    // timestamps.  The format's time-order requirement is a load-time check:
    // ShowStreamReader::load_and_verify() walks the whole stream and rejects a
    // file whose position samples do not increase strictly.  It is not enforced
    // here, so this function still defends itself against a zero-length
    // segment.
    const float dt_s = (float)(b.t_ms - a.t_ms) * 0.001f;
    vel_show.x = (float)(b.x_mm - a.x_mm) / dt_s;
    vel_show.y = (float)(b.y_mm - a.y_mm) / dt_s;
    vel_show.z = (float)(b.z_mm - a.z_mm) / dt_s;
    return true;
}
