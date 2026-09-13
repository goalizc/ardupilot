#include <AP_gtest.h>

#include <AP_HAL/AP_HAL.h>

#include <AC_ShowManager/ShowPlayer.h>

#include <AC_ShowManager/AC_ShowManager.h>

const AP_HAL::HAL& hal = AP_HAL::get_HAL();

// show-frame track (x=east, y=north, z=up), millimetres:
//   t=0     pos(0, 0, 0)
//   t=10000 pos(10000, 0, 5000)       segment velocity = (1000, 0, 500) mm/s
//   t=20000 pos(20000, 10000, -10000) segment velocity = (1000, 1000, -1500) mm/s
static ShowFile::PositionFrame track[3];

static void init_track()
{
    track[0] = {0,     0,     0,     0};
    track[1] = {10000, 10000, 0,     5000};
    track[2] = {20000, 20000, 10000, -10000};
}

TEST(ShowPlayer, ClampsBeforeFirstFrame)
{
    init_track();
    ShowPlayer player;
    player.set_track(track, 3);
    ShowFile::PositionFrame out;
    Vector3f vel;
    ASSERT_TRUE(player.evaluate(0, out, vel));
    EXPECT_EQ(out.x_mm, 0);
    EXPECT_EQ(out.y_mm, 0);
    // before the first sample there is no segment: no feedforward
    EXPECT_FLOAT_EQ(vel.x, 0.0f);
    EXPECT_FLOAT_EQ(vel.y, 0.0f);
    EXPECT_FLOAT_EQ(vel.z, 0.0f);
}

TEST(ShowPlayer, InterpolatesPositionInSegment)
{
    init_track();
    ShowPlayer player;
    player.set_track(track, 3);
    ShowFile::PositionFrame out;
    Vector3f vel;
    ASSERT_TRUE(player.evaluate(5000, out, vel));   // halfway through segment 0
    EXPECT_EQ(out.x_mm, 5000);
    EXPECT_EQ(out.y_mm, 0);
    EXPECT_EQ(out.z_mm, 2500);
    EXPECT_EQ(out.t_ms, 5000U);
    // inside a segment the feedforward is the segment's constant velocity
    EXPECT_FLOAT_EQ(vel.x, 1000.0f);
    EXPECT_FLOAT_EQ(vel.y, 0.0f);
    EXPECT_FLOAT_EQ(vel.z, 500.0f);
}

TEST(ShowPlayer, FeedforwardIsConstantWithinASegmentAndChangesBetween)
{
    init_track();
    ShowPlayer player;
    player.set_track(track, 3);
    ShowFile::PositionFrame out;
    Vector3f vel;
    ASSERT_TRUE(player.evaluate(1, out, vel));
    EXPECT_FLOAT_EQ(vel.x, 1000.0f);
    ASSERT_TRUE(player.evaluate(9999, out, vel));
    EXPECT_FLOAT_EQ(vel.x, 1000.0f);      // still segment 0
    ASSERT_TRUE(player.evaluate(15000, out, vel));
    // the position is still interpolated inside segment 1 (z: +5000 -> -10000)
    EXPECT_EQ(out.x_mm, 15000);
    EXPECT_EQ(out.y_mm, 5000);
    EXPECT_EQ(out.z_mm, -2500);
    EXPECT_FLOAT_EQ(vel.x, 1000.0f);      // segment 1
    EXPECT_FLOAT_EQ(vel.y, 1000.0f);
    EXPECT_FLOAT_EQ(vel.z, -1500.0f);     // (v3 z is up-positive: -10 m ends below)
}

TEST(ShowPlayer, FeedforwardIsZeroAfterLastFrame)
{
    init_track();
    ShowPlayer player;
    player.set_track(track, 3);
    ShowFile::PositionFrame out;
    Vector3f vel;
    ASSERT_TRUE(player.evaluate(20000, out, vel));   // exactly on the last frame
    EXPECT_EQ(out.x_mm, 20000);
    EXPECT_EQ(out.y_mm, 10000);
    EXPECT_EQ(out.z_mm, -10000);
    // spec 6.2: after the last sample the feedforward is zero
    EXPECT_FLOAT_EQ(vel.x, 0.0f);
    EXPECT_FLOAT_EQ(vel.y, 0.0f);
    EXPECT_FLOAT_EQ(vel.z, 0.0f);
    ASSERT_TRUE(player.evaluate(99999, out, vel));
    EXPECT_EQ(out.x_mm, 20000);
    EXPECT_FLOAT_EQ(vel.length(), 0.0f);
}

TEST(ShowPlayer, ClampsAfterLastFrame)
{
    init_track();
    ShowPlayer player;
    player.set_track(track, 3);
    ShowFile::PositionFrame out;
    Vector3f vel;
    ASSERT_TRUE(player.evaluate(30000, out, vel));
    EXPECT_EQ(out.x_mm, 20000);
    EXPECT_EQ(out.y_mm, 10000);
    EXPECT_EQ(out.z_mm, -10000);
}

TEST(ShowPlayer, EmptyTrackFails)
{
    ShowPlayer player;
    ShowFile::PositionFrame out;
    Vector3f vel;
    EXPECT_FALSE(player.evaluate(0, out, vel));
}

TEST(ShowPlayer, SingleFrameTrackHasNoFeedforward)
{
    ShowFile::PositionFrame one = {0, 1000, 2000, 3000};
    ShowPlayer player;
    player.set_track(&one, 1);
    ShowFile::PositionFrame out;
    Vector3f vel;
    ASSERT_TRUE(player.evaluate(0, out, vel));
    EXPECT_EQ(out.x_mm, 1000);
    EXPECT_FLOAT_EQ(vel.length(), 0.0f);
    ASSERT_TRUE(player.evaluate(5000, out, vel));
    EXPECT_EQ(out.x_mm, 1000);
    EXPECT_FLOAT_EQ(vel.length(), 0.0f);
}

TEST(ShowCoordinate, RotateZeroOrientation)
{
    float north, east;
    AC_ShowManager::rotate_show_NE_mm(0.0f, 1000, 0, north, east);
    EXPECT_NEAR(north, 1.0f, 0.001f);
    EXPECT_NEAR(east, 0.0f, 0.001f);
}

TEST(ShowCoordinate, RotateNinetyDegrees)
{
    float north, east;
    AC_ShowManager::rotate_show_NE_mm(90.0f, 1000, 0, north, east);
    EXPECT_NEAR(north, 0.0f, 0.001f);
    EXPECT_NEAR(east, 1.0f, 0.001f);
}

TEST(ShowCoordinate, YAxisPointsEast)
{
    float north, east;
    AC_ShowManager::rotate_show_NE_mm(0.0f, 0, 1000, north, east);
    EXPECT_NEAR(north, 0.0f, 0.001f);
    EXPECT_NEAR(east, 1.0f, 0.001f);
}

// show 坐标 helper (新约定 pos_x=东, pos_y=北 -> 场地 north/east).
TEST(ShowCoordinate, ShowEastMapsToEastAtOri0)
{
    float north, east;
    AC_ShowManager::show_xy_to_north_east(0.0f, 1000 /*x=east*/, 0 /*y=north*/, north, east);
    EXPECT_NEAR(north, 0.0f, 0.001f);
    EXPECT_NEAR(east, 1.0f, 0.001f);
}

TEST(ShowCoordinate, ShowNorthMapsToNorthAtOri0)
{
    float north, east;
    AC_ShowManager::show_xy_to_north_east(0.0f, 0 /*x=east*/, 1000 /*y=north*/, north, east);
    EXPECT_NEAR(north, 1.0f, 0.001f);
    EXPECT_NEAR(east, 0.0f, 0.001f);
}

// ori=90: 设计正东1000mm 落场地 north=-1.0(南), east=0 (顺时针场地北轴转90)
TEST(ShowCoordinate, ShowEastMapsToSouthAtOri90)
{
    float north, east;
    AC_ShowManager::show_xy_to_north_east(90.0f, 1000 /*x=east*/, 0 /*y=north*/, north, east);
    EXPECT_NEAR(north, -1.0f, 0.001f);
    EXPECT_NEAR(east, 0.0f, 0.001f);
}

// spec 6.2: position and the derived feedforward MUST go through the same
// transform.  Reconstructing the velocity from the transformed positions
// must give the transformed velocity - this is the structural fix for D2.
TEST(ShowCoordinate, PositionAndVelocityShareOneTransform)
{
    init_track();
    ShowPlayer player;
    player.set_track(track, 3);
    ShowFile::PositionFrame out;
    Vector3f vel_show;
    ASSERT_TRUE(player.evaluate(4000, out, vel_show));
    ShowFile::PositionFrame out2;
    Vector3f vel2;
    ASSERT_TRUE(player.evaluate(6000, out2, vel2));   // same segment

    // transform both samples and the velocity with the position transform
    const float ori = 37.0f;
    float n1, e1, n2, e2, vn, ve;
    AC_ShowManager::show_xy_to_north_east(ori, out.x_mm, out.y_mm, n1, e1);
    AC_ShowManager::show_xy_to_north_east(ori, out2.x_mm, out2.y_mm, n2, e2);
    AC_ShowManager::show_xy_to_north_east(ori, (int32_t)vel_show.x, (int32_t)vel_show.y, vn, ve);

    // d(position)/dt over the 2000 ms step must equal the transformed
    // velocity: 1000 mm/s transforms to 1.0 m, i.e. the same number as m/s
    const float dt_s = (6000.0f - 4000.0f) * 0.001f;
    EXPECT_NEAR((n2 - n1) / dt_s, vn, 1e-6f);
    EXPECT_NEAR((e2 - e1) / dt_s, ve, 1e-6f);
    EXPECT_NEAR(vel_show.z, vel2.z, 1e-6f);
}

// show_velocity_to_ned_m must consume mm/s and produce m/s: the horizontal
// axes come out of show_xy_to_north_east() already in metres, so scaling them
// by 0.001 again would attenuate a purely horizontal segment by 1000x.
TEST(ShowCoordinate, VelocityHorizontalIsMetresPerSecond)
{
    Vector3f vel_ned;
    AC_ShowManager::show_velocity_to_ned_m(0.0f, Vector3f(1000.0f, 0.0f, 0.0f), 1.0f, vel_ned);
    // 1000 mm/s due east must be 1 m/s north=0, east=+1 -- not 0.001
    EXPECT_NEAR(vel_ned.x, 0.0f, 1e-6f);
    EXPECT_NEAR(vel_ned.y, 1.0f, 1e-6f);
    EXPECT_NEAR(vel_ned.z, 0.0f, 1e-6f);
}

// the raw z is mm/s up-positive and must convert once (mm -> m) and flip sign
// (up -> down); it must be full scale, not attenuated
TEST(ShowCoordinate, VelocityVerticalUpBecomesNegativeDown)
{
    Vector3f vel_ned;
    AC_ShowManager::show_velocity_to_ned_m(0.0f, Vector3f(0.0f, 0.0f, 1000.0f), 1.0f, vel_ned);
    // +1000 mm/s up = -1 m/s down
    EXPECT_NEAR(vel_ned.x, 0.0f, 1e-6f);
    EXPECT_NEAR(vel_ned.y, 0.0f, 1e-6f);
    EXPECT_NEAR(vel_ned.z, -1.0f, 1e-6f);
}

// the feedforward gain scales the whole NED vector linearly, on every axis
TEST(ShowCoordinate, VelocityGainScalesAllAxes)
{
    Vector3f vel_ned;
    AC_ShowManager::show_velocity_to_ned_m(0.0f, Vector3f(1000.0f, 0.0f, 1000.0f), 0.5f, vel_ned);
    // half the gain halves both the horizontal m/s and the vertical m/s
    EXPECT_NEAR(vel_ned.x, 0.0f, 1e-6f);
    EXPECT_NEAR(vel_ned.y, 0.5f, 1e-6f);
    EXPECT_NEAR(vel_ned.z, -0.5f, 1e-6f);
}

AP_GTEST_PANIC()
AP_GTEST_MAIN()
