#include "ShowLightPlayer.h"

void ShowLightPlayer::set_track(const ShowFile::LightEvent *lights, uint16_t count)
{
    _lights = lights;
    _light_count = count;
}

bool ShowLightPlayer::evaluate(uint32_t t_ms, uint8_t &r, uint8_t &g, uint8_t &b) const
{
    // no track loaded: light off
    if (_lights == nullptr || _light_count == 0) {
        return false;
    }
    // find the latest light event at or before t_ms.  the format requires
    // the light track to be in strictly increasing time order; nothing in
    // the load path enforces that yet, so the scan simply relies on the
    // track being ordered and keeps the last matching event.
    const ShowFile::LightEvent *current = nullptr;
    for (uint16_t i = 0; i < _light_count; i++) {
        const ShowFile::LightEvent &ev = _lights[i];
        if (ev.t_ms > t_ms) {
            break;      // time-ordered track: later events are in the future
        }
        current = &ev;
    }
    if (current == nullptr) {
        // before the first light event: light off
        return false;
    }
    r = current->r;
    g = current->g;
    b = current->b;
    return true;
}
