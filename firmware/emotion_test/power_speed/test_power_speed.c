#include <math.h>
#include <stdio.h>
#include <string.h>
#include "cutest/CuTest.h"
#include "app_error.h"
#include "app_gpiote.h"
#include "irt_common.h"
#include "irt_peripheral.h"
#include "user_profile.h"
#include "magnet.h"
#include "speed.h"
#include "power.h"

// ---------------------------------------------------------------------------
// Host mocks for speed.c / power.c / magnet.c
// ---------------------------------------------------------------------------

static app_gpiote_event_handler_t s_gpiote_handler = NULL;
static uint32_t s_now_2048 = 0u;
static uint32_t s_raw_rtc1 = 0u;
static bool     s_use_raw_rtc1 = false;
static double   s_tick_accum = 0.0;

void app_error_handler(uint32_t error_code, uint32_t line_num, const uint8_t * p_file_name)
{
    (void)error_code;
    (void)line_num;
    (void)p_file_name;
}

uint32_t app_gpiote_user_register(app_gpiote_user_id_t *     p_user_id,
                                  uint32_t                   pins_low_to_high_mask,
                                  uint32_t                   pins_high_to_low_mask,
                                  app_gpiote_event_handler_t event_handler)
{
    (void)pins_low_to_high_mask;
    (void)pins_high_to_low_mask;
    *p_user_id = 1u;
    s_gpiote_handler = event_handler;
    return NRF_SUCCESS;
}

uint32_t app_gpiote_user_enable(app_gpiote_user_id_t user_id)
{
    (void)user_id;
    return NRF_SUCCESS;
}

uint32_t timestamp_get(void)
{
    return s_now_2048 & 0xFFFFFu;
}

uint32_t timestamp_raw_rtc1_get(void)
{
    return s_use_raw_rtc1 ? (s_raw_rtc1 & 0xFFFFFFu) : ((s_now_2048 << 4u) & 0xFFFFFFu);
}

// ---------------------------------------------------------------------------
// Simulation helpers
// ---------------------------------------------------------------------------

#define FLYWHEEL_TICKS_PER_M (2.0 / 0.115)

static user_profile_t s_profile;
static irt_context_t  s_ctx;

static void setup_power_speed(uint32_t start_ts_2048)
{
    memset(&s_profile, 0, sizeof(s_profile));
    memset(&s_ctx, 0, sizeof(s_ctx));

    s_profile.wheel_size_mm   = 2096u;
    s_profile.total_weight_kg = 8500u;
    s_profile.ca_drag         = 0.015728f;
    s_profile.ca_rr           = 15.018f;
    s_profile.ca_mag_factors  = magnet_get_default_factors();

    s_now_2048     = start_ts_2048 & 0xFFFFFu;
    s_raw_rtc1     = 0u;
    s_use_raw_rtc1 = false;
    s_tick_accum   = 0.0;

    magnet_init(&s_profile.ca_mag_factors);
    power_init(&s_profile);
    speed_init(1u, &s_profile);

    s_ctx.servo_position = MAGNET_POSITION_OFF;
}

// Advance simulated time by dt_2048 ticks (nominal 512 = 0.25 s) while injecting
// flywheel ticks corresponding to target speed_mps, then call speed_calc().
static void step_4hz_at_speed(float speed_mps, uint32_t dt_2048)
{
    double dt_s = (double)dt_2048 / 2048.0;
    s_tick_accum += (double)speed_mps * FLYWHEEL_TICKS_PER_M * dt_s;
    int ticks_to_emit = (int)s_tick_accum;
    s_tick_accum -= (double)ticks_to_emit;

    uint32_t t_start = s_now_2048;
    if (ticks_to_emit > 0 && s_gpiote_handler != NULL)
    {
        for (int i = 1; i <= ticks_to_emit; i++)
        {
            uint32_t frac = (uint32_t)(((uint64_t)dt_2048 * (uint64_t)i) / (uint64_t)ticks_to_emit);
            s_now_2048 = (t_start + frac) & 0xFFFFFu;
            s_gpiote_handler(1u << 1u, 0u);
        }
    }

    s_now_2048 = (t_start + dt_2048) & 0xFFFFFu;
    speed_calc(&s_ctx);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

static void test_speed_boxcar_and_zero_timeout(CuTest* tc)
{
    setup_power_speed(1000u);

    // Seed an initial flywheel tick at t=0 and a first 4 Hz step at 8.0 m/s.
    // On sample #1 (m_v_hist_count == 1), m_v_filt_prev must equal m_v_filt_curr so P_accel == 0.
    s_gpiote_handler(1u << 1u, 0u);
    step_4hz_at_speed(8.0f, 512u);

    float v_curr = 0.0f, v_prev = 0.0f, dt_s = 0.0f;
    speed_filtered_mps(&v_curr, &v_prev, &dt_s);
    CuAssertDblEquals(tc, 0.25, dt_s, 1e-4);
    CuAssertDblEquals(tc, v_curr, v_prev, 1e-6);

    // Continue at 8.0 m/s for 8 more samples so the 6-sample (1.5 s) boxcar fully settles.
    for (int i = 0; i < 8; i++)
    {
        step_4hz_at_speed(8.0f, 512u);
    }
    speed_filtered_mps(&v_curr, &v_prev, &dt_s);
    CuAssertDblEquals(tc, 8.0, s_ctx.instant_speed_mps, 0.25);
    CuAssertDblEquals(tc, 8.0, v_curr, 0.25);
    CuAssertDblEquals(tc, v_curr, v_prev, 0.15);
    CuAssertDblEquals(tc, 0.25, speed_last_dt_s(), 1e-4);

    // 0 new ticks -> instant_speed_mps == 0.0f and dt_s clamped cleanly.
    step_4hz_at_speed(0.0f, 512u);
    CuAssertDblEquals(tc, 0.0, s_ctx.instant_speed_mps, 1e-6);
    CuAssertTrue(tc, !isnan(s_ctx.instant_speed_mps));

    // Extreme dt_2048 values clamp to [0.10f, 1.00f].
    step_4hz_at_speed(0.0f, 10u);
    CuAssertDblEquals(tc, 0.10, speed_last_dt_s(), 1e-5);
    step_4hz_at_speed(0.0f, 8000u);
    CuAssertDblEquals(tc, 1.00, speed_last_dt_s(), 1e-5);

    // Complete >= 8 idle cycles, then inject a wake-up tick after a large timestamp jump (> 512 s).
    for (int i = 0; i < 10; i++)
    {
        step_4hz_at_speed(0.0f, 512u);
    }
    // Simulate stale timestamp wake-up: 1st active cycle after >= 8 idle ticks must produce 0.0f (no spike).
    s_now_2048 = (s_now_2048 + 512u) & 0xFFFFFu;
    s_gpiote_handler(1u << 1u, 0u);
    speed_calc(&s_ctx);
    CuAssertDblEquals(tc, 0.0, s_ctx.instant_speed_mps, 1e-6);

    // Next active cycle resumes measuring speed normally.
    step_4hz_at_speed(8.0f, 512u);
    CuAssertDblEquals(tc, 8.0, s_ctx.instant_speed_mps, 0.35);
}

static void test_speed_20bit_rtc1_512s_rollover(CuTest* tc)
{
    // Start shortly before the 20-bit 512 s wrap (0x100000).
    setup_power_speed(0xFF800u);
    s_gpiote_handler(1u << 1u, 0u);

    // Run 20 samples at 4 Hz (5.0 s total), crossing 0xFFEC0 -> 0x00140 seamlessly.
    for (int i = 0; i < 20; i++)
    {
        step_4hz_at_speed(9.0f, 512u);

        float v_curr = 0.0f, v_prev = 0.0f, dt_s = 0.0f;
        speed_filtered_mps(&v_curr, &v_prev, &dt_s);

        CuAssertDblEquals(tc, 0.25, dt_s, 1e-4);
        CuAssertDblEquals(tc, 9.0, s_ctx.instant_speed_mps, 0.35);

        if (i >= 4)
        {
            float avg = speed_average_mps(3u);
            float acc = speed_accel_mps2(3u);
            CuAssertDblEquals(tc, 9.0, avg, 0.35);
            CuAssertTrue(tc, fabsf(acc) < 0.3f);
            CuAssertTrue(tc, !isnan(avg) && !isnan(acc));
        }
    }
}

static void test_power_base_and_inertial_energy_conservation(CuTest* tc)
{
    setup_power_speed(2000u);
    s_ctx.servo_position = 1300u;
    s_gpiote_handler(1u << 1u, 0u);

    // First sample: P_accel == 0 because m_v_filt_prev == m_v_filt_curr.
    step_4hz_at_speed(6.0f, 512u);
    power_calc(&s_ctx);
    float expected_first = power_magoff(s_ctx.instant_speed_mps) +
                           magnet_watts(s_ctx.instant_speed_mps, s_ctx.servo_position);
    CuAssertDblEquals(tc, expected_first, (double)s_ctx.instant_power, 1.5);

    // Settle at 6.0 m/s for 2.5 s (10 samples) with magnet off so P_base + P_accel > 0 throughout.
    s_ctx.servo_position = MAGNET_POSITION_OFF;
    for (int i = 0; i < 10; i++)
    {
        step_4hz_at_speed(6.0f, 512u);
        power_calc(&s_ctx);
    }

    // Ramp 6 -> 15 m/s over 6 s (24 samples, +1.5 m/s^2), hold 2 s (8 samples),
    // decelerate gently 15 -> 6 m/s over 18 s (72 samples, -0.5 m/s^2 so P_total stays > 0),
    // then hold 6 m/s for 3 s (12 samples) so boxcar returns completely to 6 m/s.
    double accel_inertial_j = 0.0;
    double total_inertial_j = 0.0;

    for (int i = 1; i <= 24; i++)
    {
        float v = 6.0f + (9.0f * (float)i / 24.0f);
        step_4hz_at_speed(v, 512u);
        power_calc(&s_ctx);
        float p_base = power_magoff(s_ctx.instant_speed_mps);
        double p_inertial = (double)s_ctx.instant_power - (double)p_base;
        accel_inertial_j += p_inertial * (double)speed_last_dt_s();
        total_inertial_j += p_inertial * (double)speed_last_dt_s();
    }
    for (int i = 0; i < 10; i++)
    {
        step_4hz_at_speed(15.0f, 512u);
        power_calc(&s_ctx);
        float p_base = power_magoff(s_ctx.instant_speed_mps);
        double p_inertial = (double)s_ctx.instant_power - (double)p_base;
        accel_inertial_j += p_inertial * (double)speed_last_dt_s();
        total_inertial_j += p_inertial * (double)speed_last_dt_s();
    }

    // Expected kinetic energy gain 0.5 * 11.2 * (15^2 - 6^2) = 1058.4 J.
    double expected_ke = 0.5 * (double)ROLLER_INERTIA_KG * (15.0 * 15.0 - 6.0 * 6.0);
    CuAssertDblEquals(tc, expected_ke, accel_inertial_j, 45.0);

    for (int i = 1; i <= 72; i++)
    {
        float v = 15.0f - (9.0f * (float)i / 72.0f);
        step_4hz_at_speed(v, 512u);
        power_calc(&s_ctx);
        CuAssertTrue(tc, s_ctx.instant_power > 0);
        float p_base = power_magoff(s_ctx.instant_speed_mps);
        double p_inertial = (double)s_ctx.instant_power - (double)p_base;
        total_inertial_j += p_inertial * (double)speed_last_dt_s();
    }
    for (int i = 0; i < 12; i++)
    {
        step_4hz_at_speed(6.0f, 512u);
        power_calc(&s_ctx);
        float p_base = power_magoff(s_ctx.instant_speed_mps);
        double p_inertial = (double)s_ctx.instant_power - (double)p_base;
        total_inertial_j += p_inertial * (double)speed_last_dt_s();
    }

    // Over the full 6 -> 15 -> 6 m/s cycle, inertial work telescopes to ~0 J.
    CuAssertDblEquals(tc, 0.0, total_inertial_j, 40.0);
}

static void test_power_freewheel_zero_clamp_and_fec_max(CuTest* tc)
{
    setup_power_speed(5000u);
    s_ctx.servo_position = MAGNET_POSITION_OFF;
    s_gpiote_handler(1u << 1u, 0u);

    // Build up speed to 14 m/s so boxcar is at 14 m/s.
    for (int i = 0; i < 10; i++)
    {
        step_4hz_at_speed(14.0f, 512u);
    }

    // Sudden hard braking to 2.0 m/s -> large negative P_accel clamps instant_power == 0.
    step_4hz_at_speed(2.0f, 512u);
    power_calc(&s_ctx);
    CuAssertIntEquals(tc, 0, s_ctx.instant_power);

    // Extreme sprint jump from 2 m/s to 45 m/s in 0.10 s -> P_total >> 4094 -> clamps at 4094 (never 4095).
    setup_power_speed(6000u);
    s_ctx.servo_position = MAGNET_POSITION_MAX_RESISTANCE;
    s_gpiote_handler(1u << 1u, 0u);
    for (int i = 0; i < 6; i++)
    {
        step_4hz_at_speed(2.0f, 512u);
    }
    step_4hz_at_speed(45.0f, 205u); // dt ~ 0.10 s
    power_calc(&s_ctx);
    CuAssertIntEquals(tc, 4094, s_ctx.instant_power);
}

static void test_thermal_ode_heating_and_cooling(CuTest* tc)
{
    setup_power_speed(1000u);
    power_thermal_reset();
    CuAssertDblEquals(tc, 0.0, power_drum_delta_t_get(), 1e-6);
    CuAssertDblEquals(tc, 0.0, magnet_get_drum_delta_t(), 1e-6);

    float cold_watts = magnet_watts(6.8f, 1150u);

    // 900 s steady soak at servo=1150, v=6.8 m/s (3600 steps @ 0.25 s).
    float prev_dt = 0.0f;
    for (int i = 0; i < 3600; i++)
    {
        power_thermal_step(6.8f, 1150u, 0.25f);
        float curr_dt = power_drum_delta_t_get();
        CuAssertTrue(tc, curr_dt >= prev_dt);
        CuAssertTrue(tc, curr_dt < 120.0f);
        prev_dt = curr_dt;
    }

    float hot_dt = power_drum_delta_t_get();
    float hot_watts = magnet_watts(6.8f, 1150u);

    // Expect ~20..25 K rise and measurable thermal derating of magnet_watts.
    CuAssertTrue(tc, hot_dt >= 19.0f && hot_dt <= 26.0f);
    CuAssertDblEquals(tc, hot_dt, magnet_get_drum_delta_t(), 1e-5);
    CuAssertTrue(tc, hot_watts < cold_watts - 5.0f);

    // Cooling at v=0, servo=OFF cools monotonically toward 0 without going negative.
    prev_dt = hot_dt;
    for (int i = 0; i < 3600; i++)
    {
        power_thermal_step(0.0f, MAGNET_POSITION_OFF, 0.25f);
        float curr_dt = power_drum_delta_t_get();
        CuAssertTrue(tc, curr_dt <= prev_dt);
        CuAssertTrue(tc, curr_dt >= 0.0f);
        prev_dt = curr_dt;
    }
    CuAssertTrue(tc, power_drum_delta_t_get() < hot_dt * 0.7f);

    // NaN and dt <= 0 are safe no-ops and never corrupt drum_delta_t.
    float before_bad = power_drum_delta_t_get();
    power_thermal_step(6.8f, 1150u, 0.0f);
    power_thermal_step(6.8f, 1150u, -0.25f);
    power_thermal_step(6.8f, 1150u, NAN);
    CuAssertDblEquals(tc, before_bad, power_drum_delta_t_get(), 1e-6);

    power_thermal_step(NAN, 1150u, 0.25f);
    CuAssertTrue(tc, !isnan(power_drum_delta_t_get()));
    CuAssertTrue(tc, power_drum_delta_t_get() >= 0.0f && power_drum_delta_t_get() <= before_bad);
}

static void test_speed_window_stats_spans_and_age(CuTest* tc)
{
    setup_power_speed(1000u);
    s_gpiote_handler(1u << 1u, 0u);

    float avg = -1.0f;
    float acc = -1.0f;

    // Fewer than 3 samples in FIFO (init has 1, after 1 step count == 2): must reject.
    step_4hz_at_speed(8.0f, 512u);
    CuAssertTrue(tc, !speed_window_stats(1.6f, 0.0f, &avg, &acc));

    // Invalid span_s or negative age_s / NaN rejected even with full FIFO.
    for (int i = 0; i < 16; i++)
    {
        step_4hz_at_speed(8.0f, 512u);
    }
    CuAssertTrue(tc, !speed_window_stats(0.0f, 0.0f, &avg, &acc));
    CuAssertTrue(tc, !speed_window_stats(-1.0f, 0.0f, &avg, &acc));
    CuAssertTrue(tc, !speed_window_stats(NAN, 0.0f, &avg, &acc));
    CuAssertTrue(tc, !speed_window_stats(2.4f, -0.1f, &avg, &acc));
    CuAssertTrue(tc, !speed_window_stats(2.4f, NAN, &avg, &acc));

    // Steady 8.0 m/s across 1.6 s, 2.4 s, and 3.0 s windows.
    const float spans[] = { 1.6f, 2.4f, 3.0f };
    for (unsigned k = 0u; k < sizeof(spans) / sizeof(spans[0]); k++)
    {
        CuAssertTrue(tc, speed_window_stats(spans[k], 0.0f, &avg, &acc));
        CuAssertDblEquals(tc, 8.0, avg, 0.25);
        CuAssertDblEquals(tc, 0.0, acc, 0.25);
    }

    // Inject 2 steps (0.50 s) at 14.0 m/s so the newest 0.50 s jumped to 14 m/s,
    // while everything older than age_s = 0.50 s is still pure 8.0 m/s!
    step_4hz_at_speed(14.0f, 512u);
    step_4hz_at_speed(14.0f, 512u);

    // With age_s = 0.50 s (end_ago = 2) and span_s = 2.4 s (10 events = 2.5 s),
    // the window ends BEFORE the 14 m/s jump -> avg must stay ~8.0 m/s, accel ~0!
    CuAssertTrue(tc, speed_window_stats(2.4f, 0.50f, &avg, &acc));
    CuAssertDblEquals(tc, 8.0, avg, 0.25);
    CuAssertDblEquals(tc, 0.0, acc, 0.25);

    // Contrast with age_s = 0.0 s: the 14 m/s jump IS inside the window -> avg > 8.8 m/s & acc > 0.5.
    CuAssertTrue(tc, speed_window_stats(2.4f, 0.0f, &avg, &acc));
    CuAssertTrue(tc, avg > 8.8f);
    CuAssertTrue(tc, acc > 0.5f);
}

static void test_speed_window_stats_accel_ramps(CuTest* tc)
{
    // Constant +0.40 m/s^2 acceleration ramp from 6.0 m/s over 4.0 s (16 steps @ 0.25 s).
    setup_power_speed(2000u);
    s_gpiote_handler(1u << 1u, 0u);
    for (int i = 0; i < 4; i++)
    {
        step_4hz_at_speed(6.0f, 512u);
    }
    for (int i = 1; i <= 16; i++)
    {
        // Midpoint speed for interval [(i-1)*0.25, i*0.25]: 6.0 + 0.40 * (i - 0.5) * 0.25
        float v_mid = 6.0f + 0.40f * ((float)i - 0.5f) * 0.25f;
        step_4hz_at_speed(v_mid, 512u);
    }

    float avg = 0.0f, acc = 0.0f;
    // Across 1.6 s (6 events = 1.5 s), 2.4 s (10 events = 2.5 s), and 3.0 s (12 events = 3.0 s):
    CuAssertTrue(tc, speed_window_stats(1.6f, 0.0f, &avg, &acc));
    CuAssertDblEquals(tc, 0.40, acc, 0.12);

    CuAssertTrue(tc, speed_window_stats(2.4f, 0.0f, &avg, &acc));
    CuAssertDblEquals(tc, 0.40, acc, 0.10);

    CuAssertTrue(tc, speed_window_stats(3.0f, 0.0f, &avg, &acc));
    CuAssertDblEquals(tc, 0.40, acc, 0.10);
    // Final speed is 7.6 m/s; over last 3.0 s (6.4 -> 7.6 m/s), average speed is ~7.0 m/s.
    CuAssertDblEquals(tc, 7.0, avg, 0.25);

    // Constant -0.50 m/s^2 deceleration ramp from 12.0 m/s over 4.0 s.
    setup_power_speed(3000u);
    s_gpiote_handler(1u << 1u, 0u);
    for (int i = 1; i <= 16; i++)
    {
        float v_mid = 12.0f - 0.50f * ((float)i - 0.5f) * 0.25f;
        step_4hz_at_speed(v_mid, 512u);
    }

    CuAssertTrue(tc, speed_window_stats(2.4f, 0.0f, &avg, &acc));
    CuAssertDblEquals(tc, -0.50, acc, 0.10);
}

static void test_speed_window_stats_20bit_rollover(CuTest* tc)
{
    // Start 1.5 s before 20-bit 512 s RTC1 wrap (0x100000).
    setup_power_speed(0xFF400u);
    s_gpiote_handler(1u << 1u, 0u);

    for (int i = 0; i < 16; i++)
    {
        step_4hz_at_speed(9.5f, 512u);
    }

    float avg = 0.0f, acc = 0.0f;
    CuAssertTrue(tc, speed_window_stats(2.4f, 0.50f, &avg, &acc));
    CuAssertDblEquals(tc, 9.5, avg, 0.25);
    CuAssertDblEquals(tc, 0.0, acc, 0.25);
    CuAssertTrue(tc, !isnan(avg) && !isnan(acc));

    CuAssertTrue(tc, speed_window_stats(3.0f, 0.0f, &avg, &acc));
    CuAssertDblEquals(tc, 9.5, avg, 0.25);
    CuAssertDblEquals(tc, 0.0, acc, 0.25);
}

static void test_speed_tick_stream_isr_capture_and_drain(CuTest* tc)
{
    uint8_t pkt[20];
    uint8_t n = 0u, ovr = 0u;

    setup_power_speed(1000u);
    s_use_raw_rtc1 = true;

    /* Disabled by default: ticks do not populate stream */
    CuAssertTrue(tc, !speed_tick_stream_is_enabled());
    s_raw_rtc1 = 10000u;
    s_gpiote_handler(1u << 1u, 0u);
    s_raw_rtc1 = 10225u;
    s_gpiote_handler(1u << 1u, 0u);
    CuAssertIntEquals(tc, 0, (int)speed_tick_stream_pop_packet(true, pkt, &n, &ovr));

    /* Enable stream: tick #0 seeds prev_rtc, next 3 ticks produce exact 225, 228, 65535 intervals */
    speed_tick_stream_start();
    CuAssertTrue(tc, speed_tick_stream_is_enabled());

    s_raw_rtc1 = 0xFFFFF0u;
    s_gpiote_handler(1u << 1u, 0u);
    s_raw_rtc1 = 0x0000D1u; /* +225 across 24-bit wrap */
    s_gpiote_handler(1u << 1u, 0u);
    s_raw_rtc1 = 0x0000D1u + 228u;
    s_gpiote_handler(1u << 1u, 0u);
    s_raw_rtc1 = 0x0000D1u + 228u + 80000u; /* saturates to 0xFFFF */
    s_gpiote_handler(1u << 1u, 0u);

    uint8_t len = speed_tick_stream_pop_packet(true, pkt, &n, &ovr);
    CuAssertIntEquals(tc, 10, (int)len);
    CuAssertIntEquals(tc, 3, (int)n);
    CuAssertIntEquals(tc, 0xF8, (int)pkt[0]);
    CuAssertIntEquals(tc, 0x03, (int)pkt[2]);
    CuAssertIntEquals(tc, 0xE1, (int)pkt[4]);
    CuAssertIntEquals(tc, 0x00, (int)pkt[5]);
    CuAssertIntEquals(tc, 0xE4, (int)pkt[6]);
    CuAssertIntEquals(tc, 0x00, (int)pkt[7]);
    CuAssertIntEquals(tc, 0xFF, (int)pkt[8]);
    CuAssertIntEquals(tc, 0xFF, (int)pkt[9]);

    /* Stop stream cleanly */
    speed_tick_stream_stop();
    CuAssertTrue(tc, !speed_tick_stream_is_enabled());
    s_use_raw_rtc1 = false;
}

int main(void)
{
    CuString* output = CuStringNew();
    CuSuite*  suite  = CuSuiteNew();

    SUITE_ADD_TEST(suite, test_speed_boxcar_and_zero_timeout);
    SUITE_ADD_TEST(suite, test_speed_20bit_rtc1_512s_rollover);
    SUITE_ADD_TEST(suite, test_power_base_and_inertial_energy_conservation);
    SUITE_ADD_TEST(suite, test_power_freewheel_zero_clamp_and_fec_max);
    SUITE_ADD_TEST(suite, test_thermal_ode_heating_and_cooling);
    SUITE_ADD_TEST(suite, test_speed_window_stats_spans_and_age);
    SUITE_ADD_TEST(suite, test_speed_window_stats_accel_ramps);
    SUITE_ADD_TEST(suite, test_speed_window_stats_20bit_rollover);
    SUITE_ADD_TEST(suite, test_speed_tick_stream_isr_capture_and_drain);

    CuSuiteRun(suite);
    CuSuiteSummary(suite, output);
    CuSuiteDetails(suite, output);
    printf("%s\n", output->buffer);

    return (suite->failCount > 0) ? 1 : 0;
}
