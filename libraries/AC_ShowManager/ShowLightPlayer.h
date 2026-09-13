#pragma once

#include <stdint.h>

#include "ShowFile.h"

/*
  ShowLightPlayer - evaluates the overall-colour light track of a
  choreography at a given show-clock position.

  The light track is a list of discrete samples (ShowFile::LightEvent).
  v3 has no per-pixel index: every frame is an overall-colour sample,
  and the colour is linearly interpolated between two adjacent samples,
  channel by channel, on the sRGB byte values, so a gradient needs only
  its two endpoints.  Before the first sample the light is off (evaluate
  returns false); from the last sample on the colour is held.
*/
class ShowLightPlayer {
public:
    // constructor: no track loaded yet
    ShowLightPlayer(void) : _lights(nullptr), _light_count(0) {}

    // load the overall-colour light track; the caller must keep the
    // buffer alive while the player is used (same contract as ShowPlayer)
    void set_track(const ShowFile::LightEvent *lights, uint16_t count);

    // evaluate the overall colour at show-clock time t_ms.
    // returns false (light off) before the first light event;
    // otherwise fills r/g/b and returns true.
    bool evaluate(uint32_t t_ms, uint8_t &r, uint8_t &g, uint8_t &b) const;

private:
    const ShowFile::LightEvent *_lights;
    uint16_t _light_count;
};
