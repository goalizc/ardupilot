#pragma once

#include <stdint.h>

#include <AP_Math/AP_Math.h>

#include "ShowFile.h"

/*
  Player for a drone show trajectory track. Evaluates the choreography
  position samples with linear interpolation; pure logic, unit-tested with
  gtest.

  v3 stores positions only, so the player also derives the segment feedforward
  velocity from the same bracketing pair it interpolates.  Deriving both from
  one source is what keeps position and velocity from disagreeing about the
  geometry (spec 6.2).  The velocity is returned in the SHOW frame
  (x = east, y = north, z = up, mm/s) and is NOT scaled by SHOW_VEL_FF_GAIN
  here; the caller must put it through the same
  AC_ShowManager::show_xy_to_north_east() transform it uses for the position.
*/
class ShowPlayer {
public:

    // Constructor
    ShowPlayer(void) : _keyframes(nullptr), _count(0) {}

    // set the position track to play
    void set_track(const ShowFile::PositionFrame *keyframes, uint16_t count);

    // evaluate the track at time t_ms, clamping before the first and after
    // the last position sample. out is the interpolated position; vel_show is
    // the derived segment velocity in show-frame mm/s, zero before the first
    // sample and from the last sample on. returns false when no track is set.
    bool evaluate(uint32_t t_ms, ShowFile::PositionFrame &out, Vector3f &vel_show) const;

private:

    const ShowFile::PositionFrame *_keyframes;
    uint16_t _count;
};
