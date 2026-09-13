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

TEST(ShowLightPlayer, BeforeFirstEventIsOff)
{
    ShowLightPlayer p;
    ShowFile::LightEvent ev{1000, 0, 255, 0, false};
    p.set_track(&ev, 1);
    uint8_t r = 0, g = 0, b = 0;
    EXPECT_FALSE(p.evaluate(0, r, g, b));
    EXPECT_FALSE(p.evaluate(999, r, g, b));
}

TEST(ShowLightPlayer, HoldsColorBetweenEvents)
{
    ShowLightPlayer p;
    ShowFile::LightEvent ev[] = {
        {1000, 255, 0, 0, false},
        {5000, 0, 255, 0, false},
    };
    p.set_track(ev, 2);
    uint8_t r = 0, g = 0, b = 0;
    // at the first event: red
    EXPECT_TRUE(p.evaluate(1000, r, g, b));
    EXPECT_EQ(r, 255); EXPECT_EQ(g, 0); EXPECT_EQ(b, 0);
    // between events: still red (step hold)
    EXPECT_TRUE(p.evaluate(3000, r, g, b));
    EXPECT_EQ(r, 255); EXPECT_EQ(g, 0); EXPECT_EQ(b, 0);
    // at the second event: green
    EXPECT_TRUE(p.evaluate(5000, r, g, b));
    EXPECT_EQ(r, 0); EXPECT_EQ(g, 255); EXPECT_EQ(b, 0);
    // after the last event: still green (no black-out after end)
    EXPECT_TRUE(p.evaluate(9000, r, g, b));
    EXPECT_EQ(r, 0); EXPECT_EQ(g, 255); EXPECT_EQ(b, 0);
}

TEST(ShowLightPlayer, MultipleEvents)
{
    ShowLightPlayer p;
    ShowFile::LightEvent ev[] = {
        {0, 255, 0, 0, false},
        {100, 0, 255, 0, false},
        {200, 0, 0, 255, false},
        {300, 255, 255, 255, false},
    };
    p.set_track(ev, 4);
    uint8_t r = 0, g = 0, b = 0;
    EXPECT_TRUE(p.evaluate(0, r, g, b));
    EXPECT_EQ(r, 255); EXPECT_EQ(g, 0); EXPECT_EQ(b, 0);
    EXPECT_TRUE(p.evaluate(199, r, g, b));
    EXPECT_EQ(r, 0); EXPECT_EQ(g, 255); EXPECT_EQ(b, 0);
    EXPECT_TRUE(p.evaluate(200, r, g, b));
    EXPECT_EQ(r, 0); EXPECT_EQ(g, 0); EXPECT_EQ(b, 255);
    EXPECT_TRUE(p.evaluate(400, r, g, b));
    EXPECT_EQ(r, 255); EXPECT_EQ(g, 255); EXPECT_EQ(b, 255);
}

// 注：预期行为"末事件后保持末色"（不黑掉）与 ShowPlayer 末帧钳制一致。
// 若实现决策改为"末事件后黑"，此处断言需同步修改（见任务 2 步骤 3 注释）。

AP_GTEST_PANIC()
AP_GTEST_MAIN()
