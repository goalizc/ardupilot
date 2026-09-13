#include <AP_gtest.h>

#include <AP_HAL/AP_HAL.h>

#include <AC_ShowManager/ShowFile.h>
#include <AC_ShowManager/ShowLightPlayer.h>

const AP_HAL::HAL& hal = AP_HAL::get_HAL();

TEST(ShowLightPlayer, NoTrackReturnsOff)
{
    ShowLightPlayer p;
    uint8_t r = 0, g = 0, b = 0;
    EXPECT_FALSE(p.evaluate(0, r, g, b));
}

TEST(ShowLightPlayer, BeforeFirstFrameIsOff)
{
    ShowLightPlayer p;
    ShowFile::LightEvent ev{1000, 255, 0, 0, false};
    p.set_track(&ev, 1);
    uint8_t r = 0, g = 0, b = 0;
    EXPECT_FALSE(p.evaluate(0, r, g, b));
    EXPECT_FALSE(p.evaluate(999, r, g, b));
}

TEST(ShowLightPlayer, InterpolatesLinearlyBetweenFrames)
{
    ShowLightPlayer p;
    // red -> green over 4000 ms
    ShowFile::LightEvent ev[] = {
        {1000, 255, 0, 0, false},
        {5000, 0, 255, 0, false},
    };
    p.set_track(ev, 2);
    uint8_t r = 0, g = 0, b = 0;

    // at the first frame: exactly its colour
    ASSERT_TRUE(p.evaluate(1000, r, g, b));
    EXPECT_EQ(r, 255); EXPECT_EQ(g, 0); EXPECT_EQ(b, 0);

    // a quarter of the way: r = 255 * 0.75 = 191.25 -> 191 (truncated)
    ASSERT_TRUE(p.evaluate(2000, r, g, b));
    EXPECT_EQ(r, 191); EXPECT_EQ(g, 63); EXPECT_EQ(b, 0);

    // halfway: 127.5 -> 127
    ASSERT_TRUE(p.evaluate(3000, r, g, b));
    EXPECT_EQ(r, 127); EXPECT_EQ(g, 127); EXPECT_EQ(b, 0);

    // at the second frame: exactly its colour
    ASSERT_TRUE(p.evaluate(5000, r, g, b));
    EXPECT_EQ(r, 0); EXPECT_EQ(g, 255); EXPECT_EQ(b, 0);
}

TEST(ShowLightPlayer, HoldsLastColourAfterLastFrame)
{
    ShowLightPlayer p;
    ShowFile::LightEvent ev[] = {
        {1000, 255, 0, 0, false},
        {5000, 0, 255, 0, false},
    };
    p.set_track(ev, 2);
    uint8_t r = 0, g = 0, b = 0;
    ASSERT_TRUE(p.evaluate(9000, r, g, b));
    EXPECT_EQ(r, 0); EXPECT_EQ(g, 255); EXPECT_EQ(b, 0);
}

TEST(ShowLightPlayer, FirstFrameAtZeroIsAppliedImmediately)
{
    ShowLightPlayer p;
    ShowFile::LightEvent ev[] = {
        {0, 10, 20, 30, false},
        {100, 10, 20, 30, false},
    };
    p.set_track(ev, 2);
    uint8_t r = 0, g = 0, b = 0;
    ASSERT_TRUE(p.evaluate(0, r, g, b));
    EXPECT_EQ(r, 10); EXPECT_EQ(g, 20); EXPECT_EQ(b, 30);
}

TEST(ShowLightPlayer, MultipleSegments)
{
    ShowLightPlayer p;
    ShowFile::LightEvent ev[] = {
        {0,   0,   0,   0,   false},
        {100, 100, 0,   0,   false},
        {200, 100, 100, 0,   false},
        {300, 100, 100, 100, false},
    };
    p.set_track(ev, 4);
    uint8_t r = 0, g = 0, b = 0;
    ASSERT_TRUE(p.evaluate(50, r, g, b));
    EXPECT_EQ(r, 50); EXPECT_EQ(g, 0); EXPECT_EQ(b, 0);
    ASSERT_TRUE(p.evaluate(150, r, g, b));
    EXPECT_EQ(r, 100); EXPECT_EQ(g, 50); EXPECT_EQ(b, 0);
    ASSERT_TRUE(p.evaluate(250, r, g, b));
    EXPECT_EQ(r, 100); EXPECT_EQ(g, 100); EXPECT_EQ(b, 50);
    ASSERT_TRUE(p.evaluate(299, r, g, b));
    EXPECT_EQ(r, 100); EXPECT_EQ(g, 100); EXPECT_EQ(b, 99);
}

TEST(ShowLightPlayer, SingleFrameHoldsItsColour)
{
    ShowLightPlayer p;
    ShowFile::LightEvent ev{1000, 1, 2, 3, false};
    p.set_track(&ev, 1);
    uint8_t r = 0, g = 0, b = 0;
    ASSERT_TRUE(p.evaluate(1000, r, g, b));
    EXPECT_EQ(r, 1); EXPECT_EQ(g, 2); EXPECT_EQ(b, 3);
    // with no following frame to interpolate towards, the colour holds
    ASSERT_TRUE(p.evaluate(5000, r, g, b));
    EXPECT_EQ(r, 1); EXPECT_EQ(g, 2); EXPECT_EQ(b, 3);
}

AP_GTEST_PANIC()
AP_GTEST_MAIN()
