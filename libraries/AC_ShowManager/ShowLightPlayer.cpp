#include "ShowLightPlayer.h"

// set_track - set the overall-colour light track to play
void ShowLightPlayer::set_track(const ShowFile::LightEvent *lights, uint16_t count)
{
    _lights = lights;
    _light_count = count;
}

// interpolate one colour channel between two samples, truncating to an
// integer the same way ShowPlayer truncates interpolated positions
static uint8_t lerp_u8(uint8_t a, uint8_t b, float frac)
{
    return (uint8_t)(a + (float)((int)b - (int)a) * frac);
}

bool ShowLightPlayer::evaluate(uint32_t t_ms, uint8_t &r, uint8_t &g, uint8_t &b) const
{
    // no track loaded: light off
    if (_lights == nullptr || _light_count == 0) {
        return false;
    }
    // before the first sample: light off
    if (t_ms < _lights[0].t_ms) {
        return false;
    }
    // find the latest sample at or before t_ms.  The load path enforces the
    // stream rule this scan relies on: every frame, lights included, is held
    // to t_ms >= the last frame of any type (ShowStreamReader::
    // check_time_order), so the light track is a non-decreasing subsequence of
    // the ordered stream.  Equal light t_ms is legal (the strict rule belongs
    // to the position track), and on a tie the scan advances to the last
    // sample at that time.
    uint16_t i = 0;
    while (i + 1 < _light_count && _lights[i + 1].t_ms <= t_ms) {
        i++;
    }
    const ShowFile::LightEvent &a = _lights[i];
    if (i + 1 >= _light_count) {
        // at or after the last sample: hold its colour
        r = a.r;
        g = a.g;
        b = a.b;
        return true;
    }
    // between two samples: interpolate each channel independently
    const ShowFile::LightEvent &b_ev = _lights[i + 1];
    const float frac = (float)(t_ms - a.t_ms) / (float)(b_ev.t_ms - a.t_ms);
    r = lerp_u8(a.r, b_ev.r, frac);
    g = lerp_u8(a.g, b_ev.g, frac);
    b = lerp_u8(a.b, b_ev.b, frac);
    return true;
}
