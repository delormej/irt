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
#include "calibration.h"

// ---------------------------------------------------------------------------
// Host mocks for speed.c / power.c / magnet.c and calibration_ops_t
// ---------------------------------------------------------------------------

static app_gpiote_event_handler_t s_gpiote_handler = NULL;
static uint32_t s_now_2048 = 0u;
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
    return (s_now_2048 << 4u) & 0xFFFFFFu;
}

// ---------------------------------------------------------------------------
// Calibration ops test doubles
// ---------------------------------------------------------------------------

#define FLYWHEEL_TICKS_PER_M (2.0 / 0.115)

static user_profile_t s_profile;
static irt_context_t  s_ctx;

static uint16_t s_held_servo_pos     = 0u;
static uint32_t s_hold_servo_calls   = 0u;
static bool     s_servo_moving       = false;
static uint32_t s_store_calls        = 0u;
static uint32_t s_store_ret          = NRF_SUCCESS;
static uint32_t s_led_enter_calls    = 0u;
static uint32_t s_led_exit_calls     = 0u;
static uint32_t s_magnet_upd_calls   = 0u;

static void mock_hold_servo(uint16_t servo_pos)
{
    s_held_servo_pos = servo_pos;
    s_hold_servo_calls++;
    s_ctx.servo_position = servo_pos;
}

static bool mock_is_servo_moving(void)
{
    return s_servo_moving;
}

static uint32_t mock_store_profile(void)
{
    s_store_calls++;
    return s_store_ret;
}

static void mock_on_led(bool active)
{
    if (active)
    {
        s_led_enter_calls++;
    }
    else
    {
        s_led_exit_calls++;
    }
}

static void mock_on_magnet_updated(void)
{
    s_magnet_upd_calls++;
    magnet_init(&s_profile.ca_mag_factors);
}

static const calibration_ops_t s_ops = {
    .hold_servo           = mock_hold_servo,
    .is_servo_moving      = mock_is_servo_moving,
    .get_last_speed_event = speed_last_event_get,
    .get_drum_delta_t     = power_drum_delta_t_get,
    .store_profile        = mock_store_profile,
    .on_led               = mock_on_led,
    .on_magnet_updated    = mock_on_magnet_updated
};

static void setup_fixture(uint32_t start_ts_2048, float temp_c)
{
    memset(&s_profile, 0, sizeof(s_profile));
    memset(&s_ctx, 0, sizeof(s_ctx));

    s_profile.version         = PROFILE_VERSION;
    s_profile.wheel_size_mm   = 2096u;
    s_profile.total_weight_kg = 8500u;
    s_profile.ca_drag         = 0.015728f;
    s_profile.ca_rr           = 15.018f;
    s_profile.ca_mag_factors  = magnet_get_default_factors();

    s_now_2048   = start_ts_2048 & 0xFFFFFu;
    s_tick_accum = 0.0;

    s_held_servo_pos   = 0u;
    s_hold_servo_calls = 0u;
    s_servo_moving     = false;
    s_store_calls      = 0u;
    s_store_ret        = NRF_SUCCESS;
    s_led_enter_calls  = 0u;
    s_led_exit_calls   = 0u;
    s_magnet_upd_calls = 0u;

    magnet_init(&s_profile.ca_mag_factors);
    power_init(&s_profile);
    power_thermal_reset();
    speed_init(1u, &s_profile);
    calibration_init(&s_profile, &s_ops);

    s_ctx.servo_position = MAGNET_POSITION_OFF;
    s_ctx.temp           = temp_c;
    s_ctx.resistance_calibration_required = 1u;
}

// Advance one 4 Hz tick at constant speed_mps, driving speed_calc + warmup + calibration_progress.
static void step_4hz_const(float speed_mps, uint32_t dt_2048)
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
    power_thermal_step(s_ctx.instant_speed_mps, s_ctx.servo_position, speed_last_dt_s());
    calibration_warmup_tick(s_ctx.accum_flywheel_ticks);
    calibration_progress(&s_ctx);
}

// Advance one 4 Hz tick (0.25 s) of physically simulated coastdown with true parameters.
// Updates *p_v in place and emits exact sub-millisecond flywheel ticks into speed.c.
static void step_4hz_coast_ode(double* p_v, double f_rr_true, double k_drag_true,
                               bool mag_on, double k_gap_true, double* p_drum_dt_true)
{
    const int substeps = 250;
    const double dt_step = 0.25 / (double)substeps;
    const uint32_t t_start = s_now_2048;
    const double a_1100 = (double)eddy_a_of_x(CALIBRATION_SERVO_MAG_ON);

    for (int k = 0; k < substeps; k++)
    {
        double v = *p_v;
        if (v < 0.15)
        {
            v = 0.0;
            *p_v = 0.0;
            break;
        }

        double dT = (p_drum_dt_true != NULL) ? *p_drum_dt_true : 0.0;

        // RK2 midpoint step on dv/dt = -P_total / (M_eff * v)
        double p_base1 = (k_drag_true * v * v + f_rr_true) * v;
        double p_mag1  = mag_on ? (k_gap_true * a_1100 * (double)eddy_speed_factor((float)v, (float)dT)) : 0.0;
        double a1      = -(p_base1 + p_mag1) / ((double)ROLLER_INERTIA_KG * v);
        double v_mid   = v + 0.5 * a1 * dt_step;
        if (v_mid < 0.15) v_mid = 0.15;

        double p_base2 = (k_drag_true * v_mid * v_mid + f_rr_true) * v_mid;
        double p_mag2  = mag_on ? (k_gap_true * a_1100 * (double)eddy_speed_factor((float)v_mid, (float)dT)) : 0.0;
        double a2      = -(p_base2 + p_mag2) / ((double)ROLLER_INERTIA_KG * v_mid);

        double v_next = v + a2 * dt_step;
        if (v_next < 0.0) v_next = 0.0;

        double ds = 0.5 * (v + v_next) * dt_step;
        s_tick_accum += ds * FLYWHEEL_TICKS_PER_M;
        while (s_tick_accum >= 1.0)
        {
            s_tick_accum -= 1.0;
            double t_frac = ((double)(k + 1) / (double)substeps) * 512.0;
            s_now_2048 = (t_start + (uint32_t)(t_frac + 0.5)) & 0xFFFFFu;
            if (s_gpiote_handler != NULL)
            {
                s_gpiote_handler(1u << 1u, 0u);
            }
        }

        if (p_drum_dt_true != NULL)
        {
            double p_cool = (1.14 + 0.504 * v_mid) * dT;
            *p_drum_dt_true = dT + ((p_mag2 - p_cool) / 2383.0) * dt_step;
            if (*p_drum_dt_true < 0.0) *p_drum_dt_true = 0.0;
        }

        *p_v = v_next;
    }

    s_now_2048 = (t_start + 512u) & 0xFFFFFu;
    speed_calc(&s_ctx);
    power_thermal_step(s_ctx.instant_speed_mps, s_ctx.servo_position, speed_last_dt_s());
    calibration_warmup_tick(s_ctx.accum_flywheel_ticks);
    calibration_progress(&s_ctx);
}

// Physically exact 4 Hz constant-acceleration step with sub-millisecond GPIOTE tick timestamps.
static void step_4hz_accel(double* p_v, double accel_mps2)
{
    const int substeps = 250;
    const double dt_step = 0.25 / (double)substeps;
    const uint32_t t_start = s_now_2048;

    for (int k = 0; k < substeps; k++)
    {
        double v = *p_v;
        double v_next = v + accel_mps2 * dt_step;
        if (v_next < 0.0) v_next = 0.0;

        double ds = 0.5 * (v + v_next) * dt_step;
        s_tick_accum += ds * FLYWHEEL_TICKS_PER_M;
        while (s_tick_accum >= 1.0)
        {
            s_tick_accum -= 1.0;
            double t_frac = ((double)(k + 1) / (double)substeps) * 512.0;
            s_now_2048 = (t_start + (uint32_t)(t_frac + 0.5)) & 0xFFFFFu;
            if (s_gpiote_handler != NULL)
            {
                s_gpiote_handler(1u << 1u, 0u);
            }
        }

        *p_v = v_next;
    }

    s_now_2048 = (t_start + 512u) & 0xFFFFFu;
    speed_calc(&s_ctx);
    power_thermal_step(s_ctx.instant_speed_mps, s_ctx.servo_position, speed_last_dt_s());
    calibration_warmup_tick(s_ctx.accum_flywheel_ticks);
    calibration_progress(&s_ctx);
}

// Realistic servo-ramped 4 Hz coastdown ODE (2000 -> 1100 over 0.40 s, 2000..1600 dead-zone).
// Tracks s_held_servo_pos dynamically so freewheel-triggered engagement is simulated end-to-end.
// Supports optional split k_gap across v_split (pass k_gap_hi == k_gap_lo for uniform k_gap).
static void step_4hz_coast_ode_servo_split(double* p_v, double f_rr_true, double k_drag_true,
                                           double k_gap_hi, double k_gap_lo, double v_split,
                                           double* p_drum_dt_true, double* p_servo_pos)
{
    const int substeps = 250;
    const double dt_step = 0.25 / (double)substeps;
    const double servo_rate_us_per_s = 900.0 / 0.40; // 2000 -> 1100 in 400 ms
    const uint32_t t_start = s_now_2048;

    for (int k = 0; k < substeps; k++)
    {
        double target = (double)s_held_servo_pos;
        if (*p_servo_pos > target)
        {
            *p_servo_pos -= servo_rate_us_per_s * dt_step;
            if (*p_servo_pos < target) *p_servo_pos = target;
        }
        else if (*p_servo_pos < target)
        {
            *p_servo_pos += servo_rate_us_per_s * dt_step;
            if (*p_servo_pos > target) *p_servo_pos = target;
        }

        double v = *p_v;
        if (v < 0.15)
        {
            v = 0.0;
            *p_v = 0.0;
            break;
        }

        double dT = (p_drum_dt_true != NULL) ? *p_drum_dt_true : 0.0;
        uint16_t pos_u16 = (uint16_t)(*p_servo_pos + 0.5);
        double a_x = (double)eddy_a_of_x(pos_u16);
        double k_gap1 = (v > v_split) ? k_gap_hi : k_gap_lo;

        double p_base1 = (k_drag_true * v * v + f_rr_true) * v;
        double p_mag1  = k_gap1 * a_x * (double)eddy_speed_factor((float)v, (float)dT);
        double a1      = -(p_base1 + p_mag1) / ((double)ROLLER_INERTIA_KG * v);
        double v_mid   = v + 0.5 * a1 * dt_step;
        if (v_mid < 0.15) v_mid = 0.15;

        double k_gap2 = (v_mid > v_split) ? k_gap_hi : k_gap_lo;
        double p_base2 = (k_drag_true * v_mid * v_mid + f_rr_true) * v_mid;
        double p_mag2  = k_gap2 * a_x * (double)eddy_speed_factor((float)v_mid, (float)dT);
        double a2      = -(p_base2 + p_mag2) / ((double)ROLLER_INERTIA_KG * v_mid);

        double v_next = v + a2 * dt_step;
        if (v_next < 0.0) v_next = 0.0;

        double ds = 0.5 * (v + v_next) * dt_step;
        s_tick_accum += ds * FLYWHEEL_TICKS_PER_M;
        while (s_tick_accum >= 1.0)
        {
            s_tick_accum -= 1.0;
            double t_frac = ((double)(k + 1) / (double)substeps) * 512.0;
            s_now_2048 = (t_start + (uint32_t)(t_frac + 0.5)) & 0xFFFFFu;
            if (s_gpiote_handler != NULL)
            {
                s_gpiote_handler(1u << 1u, 0u);
            }
        }

        if (p_drum_dt_true != NULL)
        {
            double p_cool = (1.14 + 0.504 * v_mid) * dT;
            *p_drum_dt_true = dT + ((p_mag2 - p_cool) / 2383.0) * dt_step;
            if (*p_drum_dt_true < 0.0) *p_drum_dt_true = 0.0;
        }

        *p_v = v_next;
    }

    s_servo_moving = (fabs(*p_servo_pos - (double)s_held_servo_pos) > 1.0);
    s_now_2048 = (t_start + 512u) & 0xFFFFFu;
    speed_calc(&s_ctx);
    power_thermal_step(s_ctx.instant_speed_mps, s_ctx.servo_position, speed_last_dt_s());
    calibration_warmup_tick(s_ctx.accum_flywheel_ticks);
    calibration_progress(&s_ctx);
}

static void step_4hz_coast_ode_servo(double* p_v, double f_rr_true, double k_drag_true,
                                     double k_gap_true, double* p_drum_dt_true,
                                     double* p_servo_pos)
{
    step_4hz_coast_ode_servo_split(p_v, f_rr_true, k_drag_true,
                                   k_gap_true, k_gap_true, 0.0,
                                   p_drum_dt_true, p_servo_pos);
}

static void warm_up_via_ticks(void)
{
    // At 12 m/s -> ~52 ticks per 0.25 s; 1500 steps = ~78,000 ticks (> 70000).
    for (int i = 0; i < 1500 && calibration_warmup_ticks_get() < CALIBRATION_WARMUP_TICKS; i++)
    {
        step_4hz_const(12.0f, 512u);
    }
}

static void assert_bytes_equal(CuTest* tc, const uint8_t expected[8], const uint8_t actual[8])
{
    for (int i = 0; i < 8; i++)
    {
        CuAssertIntEquals(tc, (int)expected[i], (int)actual[i]);
    }
}

// ---------------------------------------------------------------------------
// 1. INV-01 & C-04: Locked constants, MAG_LUT_A10[12], ABI sizes
// ---------------------------------------------------------------------------
static void test_locked_constants_and_mag_lut(CuTest* tc)
{
    CuAssertIntEquals(tc, 108, (int)sizeof(user_profile_t));
    CuAssertIntEquals(tc, 40, (int)sizeof(mag_calibration_factors_t));
    CuAssertIntEquals(tc, 22, (int)PROFILE_VERSION);
    CuAssertIntEquals(tc, 2, (int)MAG_CAL_VERSION);

    CuAssertDblEquals(tc, 11.2, (double)ROLLER_INERTIA_KG, 1e-5);
    CuAssertDblEquals(tc, 17.391304, (double)CALIBRATION_FLYWHEEL_TICKS_PER_M, 1e-5);
    CuAssertDblEquals(tc, 356.3, (double)eddy_a_of_x(1100u), 0.05);
    CuAssertIntEquals(tc, 0x68, (int)IRT_CALIBRATION_COMMAND);
    CuAssertIntEquals(tc, 70000, (int)CALIBRATION_WARMUP_TICKS);
    CuAssertIntEquals(tc, 29, (int)CALIBRATION_WARMUP_DECAY_PER_TICK);
    CuAssertIntEquals(tc, 11180, (int)CALIBRATION_TARGET_SPEED_MMPS);
    CuAssertDblEquals(tc, 11.180, (double)CALIBRATION_TARGET_SPEED_MPS, 1e-5);
    CuAssertIntEquals(tc, 12070, (int)CALIBRATION_TARGET_SPEED_MAG_ON_MMPS);
    CuAssertDblEquals(tc, 12.070, (double)CALIBRATION_TARGET_SPEED_MAG_ON_MPS, 1e-5);
    CuAssertIntEquals(tc, 4250, (int)CALIBRATION_TARGET_TIME_MAG_OFF_MS);
    CuAssertIntEquals(tc, 1140, (int)CALIBRATION_TARGET_TIME_MAG_ON_MS);
    CuAssertIntEquals(tc, 3, (int)CALIBRATION_COAST_MIN_SETTLE_TICKS);
    CuAssertIntEquals(tc, 4, (int)CALIBRATION_BAND_COUNT);
    CuAssertIntEquals(tc, 4, (int)CALIBRATION_BAND_COUNT_MAG_OFF);
    CuAssertIntEquals(tc, 2, (int)CALIBRATION_BAND_COUNT_MAG_ON);
    CuAssertDblEquals(tc, -0.55, (double)CALIBRATION_FREEWHEEL_DECEL_MPS2, 1e-5);
    CuAssertIntEquals(tc, 2, (int)CALIBRATION_FREEWHEEL_CONFIRM_TICKS);
    CuAssertDblEquals(tc, -0.25, (double)CALIBRATION_ENGAGED_REPEDAL_DECEL_MPS2, 1e-5);
    CuAssertDblEquals(tc, 0.25, (double)CALIBRATION_CONSISTENCY_MAX_REL, 1e-5);
    CuAssertDblEquals(tc, 0.15, (double)CALIBRATION_CONSISTENCY_MAX_REL_MAG_ON, 1e-5);
}

// ---------------------------------------------------------------------------
// 2. INV-06 & AC-02: Warmup accumulation & cool-down decay
// ---------------------------------------------------------------------------
static void test_warmup_accumulate_and_cooldown_decay(CuTest* tc)
{
    setup_fixture(1000u, 20.0f);

    // Seed baseline tick count = 0.
    calibration_warmup_tick(0u);
    CuAssertIntEquals(tc, 0, (int)calibration_warmup_ticks_get());

    // Accumulate 10000 ticks.
    calibration_warmup_tick(10000u);
    CuAssertIntEquals(tc, 10000, (int)calibration_warmup_ticks_get());

    // Accumulate across two calls (uint16 delta max is 65535) to saturate at CALIBRATION_WARMUP_TICKS (70000u).
    calibration_warmup_tick(60000u); // delta = 50000 -> total 60000
    CuAssertIntEquals(tc, 60000, (int)calibration_warmup_ticks_get());

    calibration_warmup_tick(15000u); // delta = (uint16_t)(15000 - 60000) = 20536 -> saturates at 70000
    CuAssertIntEquals(tc, 70000, (int)calibration_warmup_ticks_get());

    // Extra ticks stay saturated at 70000u even across uint16_t wrap.
    calibration_warmup_tick(20000u); // delta = 5000
    CuAssertIntEquals(tc, 70000, (int)calibration_warmup_ticks_get());

    // Stopped (delta == 0) decays by 29 per 4 Hz tick.
    calibration_warmup_tick(20000u);
    CuAssertIntEquals(tc, 70000 - 29, (int)calibration_warmup_ticks_get());

    // After 2412 more stopped ticks (total 2413 ticks = 603.25 s): 70000 - 2413*29 = 23.
    for (int i = 0; i < 2412; i++)
    {
        calibration_warmup_tick(20000u);
    }
    CuAssertIntEquals(tc, 23, (int)calibration_warmup_ticks_get());

    // Tick 2414 (603.5 s) saturates cleanly at 0 (no underflow).
    calibration_warmup_tick(20000u);
    CuAssertIntEquals(tc, 0, (int)calibration_warmup_ticks_get());
    calibration_warmup_tick(20000u);
    CuAssertIntEquals(tc, 0, (int)calibration_warmup_ticks_get());
}

// ---------------------------------------------------------------------------
// 3. INV-07 & AC-02: Strict warmup gate on standard FE-C vs skip_warmup override
// ---------------------------------------------------------------------------
static void test_warmup_strict_gate_vs_skip_override(CuTest* tc)
{
    setup_fixture(1000u, 20.0f);

    // Cold roller: standard Mag-OFF start (skip_warmup = false) enters WARMUP.
    calibration_request_start(CAL_MODE_MAG_OFF, false);
    CuAssertIntEquals(tc, CAL_STATE_WARMUP, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);

    // Even if rider spins past 11.18 m/s while cold, must stay in WARMUP until 70000 ticks.
    for (int i = 0; i < 20; i++)
    {
        step_4hz_const(12.5f, 512u);
    }
    CuAssertIntEquals(tc, CAL_STATE_WARMUP, (int)calibration_state_get());

    // Page 0x02 must report CalibrationConditions = 0x10 (Temp Too Low).
    calibration_tx_state_t tx;
    uint8_t page2[8];
    calibration_tx_state_get(&tx);
    calibration_encode_page2(&tx, page2);
    CuAssertIntEquals(tc, 0x10, (int)page2[2]);

    // Continue pedaling until warmup_ticks >= 70000 -> transitions to ACCEL.
    warm_up_via_ticks();
    step_4hz_const(8.0f, 512u);
    CuAssertIntEquals(tc, CAL_STATE_ACCEL, (int)calibration_state_get());

    // Cold roller with Mag-ON and skip_warmup = false enters WARMUP holding servo at 2000.
    setup_fixture(1500u, 20.0f);
    calibration_request_start(CAL_MODE_MAG_ON, false);
    CuAssertIntEquals(tc, CAL_STATE_WARMUP, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);

    // Cold roller with vendor skip_warmup = true -> goes straight to ACCEL, still holding servo at 2000.
    setup_fixture(2000u, 20.0f);
    CuAssertIntEquals(tc, 0, (int)calibration_warmup_ticks_get());
    calibration_request_start(CAL_MODE_MAG_ON, true);
    CuAssertIntEquals(tc, CAL_STATE_ACCEL, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
}

// ---------------------------------------------------------------------------
// 4. INV-08 & EC-07: Temperature encoding & invalid bounds / NaN
// ---------------------------------------------------------------------------
static void test_temperature_encoding_and_invalid(CuTest* tc)
{
    CuAssertIntEquals(tc, 0x5A, (int)calibration_encode_temp(20.0f));
    CuAssertIntEquals(tc, 0x00, (int)calibration_encode_temp(-25.0f));
    CuAssertIntEquals(tc, 0xFE, (int)calibration_encode_temp(102.0f));
    CuAssertIntEquals(tc, 0x32, (int)calibration_encode_temp(0.0f));     // (0+25)*2 = 50 = 0x32
    CuAssertIntEquals(tc, 0x5B, (int)calibration_encode_temp(20.5f));    // 91 = 0x5B
    CuAssertIntEquals(tc, 0xFF, (int)calibration_encode_temp(-25.1f));
    CuAssertIntEquals(tc, 0xFF, (int)calibration_encode_temp(102.1f));
    CuAssertIntEquals(tc, 0xFF, (int)calibration_encode_temp(NAN));
    CuAssertIntEquals(tc, 0xFF, (int)calibration_encode_temp(INFINITY));
    CuAssertIntEquals(tc, 0xFF, (int)calibration_encode_temp(-INFINITY));
}

// ---------------------------------------------------------------------------
// 5. INV-09 & EC-09: Servo hold, pwm_is_moving guard & state transitions
// ---------------------------------------------------------------------------
static void test_servo_hold_moving_guard_and_state_machine(CuTest* tc)
{
    setup_fixture(1000u, 20.0f);
    s_servo_moving = true;

    calibration_request_start(CAL_MODE_MAG_OFF, true);
    CuAssertIntEquals(tc, CAL_STATE_ACCEL, (int)calibration_state_get());
    CuAssertIntEquals(tc, 1, (int)s_led_enter_calls);
    CuAssertIntEquals(tc, 0, (int)s_led_exit_calls);
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);

    // Accelerate above 11.18 m/s while servo is still moving -> MUST remain in ACCEL!
    for (int i = 0; i < 8; i++)
    {
        step_4hz_const(12.0f, 512u);
    }
    CuAssertIntEquals(tc, CAL_STATE_ACCEL, (int)calibration_state_get());

    // Once servo settles (!pwm_is_moving()), next tick above 11.18 m/s enters COAST_READY.
    s_servo_moving = false;
    step_4hz_const(12.0f, 512u);
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());

    // calibration_stop() exits cleanly, parks servo to 2000, and calls on_led(false).
    calibration_stop();
    CuAssertIntEquals(tc, CAL_STATE_IDLE, (int)calibration_state_get());
    CuAssertTrue(tc, !calibration_is_active());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    CuAssertIntEquals(tc, 1, (int)s_led_exit_calls);
}

// ---------------------------------------------------------------------------
// 6. INV-02, INV-03 & AC-01: Mag-OFF F_rr E2E energy-balance fit (15.5 N)
// ---------------------------------------------------------------------------
static void test_mag_off_frr_e2e_energy_balance(CuTest* tc)
{
    setup_fixture(1000u, 20.0f);
    warm_up_via_ticks();
    CuAssertIntEquals(tc, (int)CALIBRATION_WARMUP_TICKS, (int)calibration_warmup_ticks_get());

    // Standard FE-C Page 0x01 Spin-Down Request.
    const uint8_t req[8] = { 0x01, 0x80, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00 };
    CuAssertIntEquals(tc, CAL_RX_START_MAG_OFF, (int)calibration_decode_page1_request(req));

    calibration_request_start(CAL_MODE_MAG_OFF, false);
    CuAssertIntEquals(tc, CAL_STATE_ACCEL, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    CuAssertIntEquals(tc, 1, (int)s_led_enter_calls);

    // Accelerate to 11.5 m/s -> enters COAST_READY.
    for (int i = 0; i < 6; i++)
    {
        step_4hz_const(11.5f, 512u);
    }
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());

    // Simulate true physical coastdown with F_rr = 15.5 N, K_drag = 0.015728.
    double v = 11.5;
    int ticks = 0;
    while (calibration_state_get() != CAL_STATE_RESPONDING && ticks < 100)
    {
        step_4hz_coast_ode(&v, 15.5, 0.015728, false, 1.0, NULL);
        ticks++;
    }

    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    CuAssertIntEquals(tc, 1, (int)s_store_calls);
    CuAssertIntEquals(tc, 0, (int)s_ctx.resistance_calibration_required);

    // Fitted F_rr must be within +/- 1.5% of 15.5 N (<= 0.2325 N).
    CuAssertDblEquals(tc, 15.5, (double)s_profile.ca_rr, 15.5 * 0.015);
    // K_drag must never be modified.
    CuAssertDblEquals(tc, 0.015728, (double)s_profile.ca_drag, 1e-7);

    // Verify 3x Page 0x01 Pass response (10.0 -> 4.0 m/s, ~4115 ms at 15.5 N) and clean exit.
    calibration_tx_state_t tx;
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, tx.success);
    CuAssertTrue(tc, tx.spindown_ms >= 3700u && tx.spindown_ms <= 4700u);
    CuAssertTrue(tc, v >= 3.2 && v <= 4.3);
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);

    uint8_t resp[8];
    calibration_encode_page1_response(&tx, resp);
    CuAssertIntEquals(tc, 0x01, (int)resp[0]);
    CuAssertIntEquals(tc, 0x80, (int)resp[1]);
    CuAssertIntEquals(tc, 0xFF, (int)resp[2]);
    CuAssertIntEquals(tc, 0x5A, (int)resp[3]);
    CuAssertIntEquals(tc, 0xFF, (int)resp[4]);
    CuAssertIntEquals(tc, 0xFF, (int)resp[5]);

    uint32_t hold_calls_before_exit = s_hold_servo_calls;
    for (int i = 0; i < 3; i++)
    {
        CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
        calibration_on_response_sent();
    }
    CuAssertIntEquals(tc, CAL_STATE_IDLE, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    CuAssertIntEquals(tc, (int)hold_calls_before_exit, (int)s_hold_servo_calls);
    CuAssertIntEquals(tc, 1, (int)s_led_exit_calls);
}

// ---------------------------------------------------------------------------
// 7. INV-04 & AC-03: Mag-ON k_gap E2E with live drum_delta_t = 15 C & exit park
// ---------------------------------------------------------------------------
static void test_mag_on_kgap_thermal_e2e(CuTest* tc)
{
    setup_fixture(1000u, 20.0f);
    s_profile.ca_rr = 15.5f;

    // Pre-heat virtual drum to ~15.0 C by setting drum_delta_t via thermal steps or direct ODE.
    // Run power_thermal_step with servo=1000 at 10 m/s until power_drum_delta_t_get() >= 15.0 C.
    for (int i = 0; i < 800 && power_drum_delta_t_get() < 15.0f; i++)
    {
        power_thermal_step(10.0f, 1000u, 0.25f);
    }
    double drum_dt_true = (double)power_drum_delta_t_get();
    CuAssertTrue(tc, drum_dt_true >= 14.9 && drum_dt_true <= 16.0);

    // Trigger Mag-ON k_gap via vendor command [F0 68 02 01 ...].
    const uint8_t cmd[8] = { 0xF0, 0x68, 0x02, 0x01, 0x00, 0x00, 0x00, 0x00 };
    bool skip_warmup = false;
    CuAssertIntEquals(tc, CAL_RX_START_MAG_ON, (int)calibration_decode_irt_command(cmd, &skip_warmup));
    CuAssertTrue(tc, skip_warmup);

    calibration_request_start(CAL_MODE_MAG_ON, skip_warmup);
    CuAssertIntEquals(tc, CAL_STATE_ACCEL, (int)calibration_state_get());
    // Low-effort spin-up: Mag-ON keeps servo OFF (2000) throughout ACCEL.
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);

    // Verify Page 0x02 carries TargetSpeed = 12070 (0x26, 0x2F) and TargetSpinDownTime = 1140 ms (0x74, 0x04).
    calibration_tx_state_t tx;
    uint8_t p2[8];
    calibration_tx_state_get(&tx);
    calibration_encode_page2(&tx, p2);
    CuAssertIntEquals(tc, 0x26, (int)p2[4]);
    CuAssertIntEquals(tc, 0x2F, (int)p2[5]);
    CuAssertIntEquals(tc, 0x74, (int)p2[6]);
    CuAssertIntEquals(tc, 0x04, (int)p2[7]);

    // Spin below Mag-ON target speed (11.5 m/s < 12.07 m/s): must stay in ACCEL with servo at 2000.
    for (int i = 0; i < 4; i++)
    {
        step_4hz_const(11.5f, 512u);
    }
    CuAssertIntEquals(tc, CAL_STATE_ACCEL, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);

    // Accelerate to 12.3 m/s -> enters COAST_READY without engaging servo yet (freewheel-triggered).
    for (int i = 0; i < 6 && calibration_state_get() == CAL_STATE_ACCEL; i++)
    {
        step_4hz_const(12.3f, 512u);
    }
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);

    // Sync true drum temp to current model drum temp right before coast onset.
    drum_dt_true = (double)power_drum_delta_t_get();

    // Realistic freewheel + 400 ms servo ramp (2000 -> 1100) + settle >= 3 ticks + 2-band coast to 4.0 m/s.
    double v = 12.3;
    double servo_pos = (double)MAGNET_POSITION_OFF;
    int ticks = 0;
    while (calibration_state_get() != CAL_STATE_RESPONDING && ticks < 100)
    {
        step_4hz_coast_ode_servo(&v, 15.5, 0.015728, 1.12, &drum_dt_true, &servo_pos);
        ticks++;
    }

    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    CuAssertIntEquals(tc, 1, (int)s_store_calls);
    CuAssertIntEquals(tc, 1, (int)s_magnet_upd_calls);
    CuAssertIntEquals(tc, (int)MAG_CAL_VERSION, (int)s_profile.ca_mag_factors.version);
    CuAssertIntEquals(tc, 0, (int)s_ctx.resistance_calibration_required);
    // Immediate servo park upon completion at 4.0 m/s (before 3x Page 0x01 responses finish).
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    CuAssertTrue(tc, v >= 2.8 && v <= 4.3);

    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, tx.success);
    CuAssertTrue(tc, tx.spindown_ms >= 850u && tx.spindown_ms <= 1500u);

    // Fitted k_gap within +/- 2% of 1.12 (gap_offset ~ 120 +/- 22).
    float fitted_kgap = magnet_k_gap();
    CuAssertDblEquals(tc, 1.12, (double)fitted_kgap, 1.12 * 0.02);

    // Complete 3x response TX -> exits cleanly without redundant hold_servo() call, clears LED.
    uint32_t hold_calls_before_exit = s_hold_servo_calls;
    for (int i = 0; i < 3; i++)
    {
        calibration_on_response_sent();
    }
    CuAssertIntEquals(tc, CAL_STATE_IDLE, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    CuAssertIntEquals(tc, (int)hold_calls_before_exit, (int)s_hold_servo_calls);
    CuAssertIntEquals(tc, 1, (int)s_led_exit_calls);
}

// ---------------------------------------------------------------------------
// 8. INV-05, EC-03 & EC-08: Bounds, consistency & gap_offset -1 sentinel
// ---------------------------------------------------------------------------
static void test_bounds_consistency_and_sentinel(CuTest* tc)
{
    // A. EC-08: gap_offset == -1 sentinel guard.
    CuAssertIntEquals(tc, 0, (int)calibration_encode_gap_offset(0.999f));
    CuAssertIntEquals(tc, 0, (int)calibration_encode_gap_offset(0.9994f));
    CuAssertIntEquals(tc, -2, (int)calibration_encode_gap_offset(0.998f));
    CuAssertIntEquals(tc, 120, (int)calibration_encode_gap_offset(1.12f));
    CuAssertIntEquals(tc, 0, (int)calibration_encode_gap_offset(1.000f));
    CuAssertIntEquals(tc, 0, (int)calibration_encode_gap_offset(NAN));

    // B. EC-03: Out-of-bounds F_rr < 5.0 N (e.g., 3.0 N) rejected, prior ca_rr preserved.
    setup_fixture(1000u, 20.0f);
    s_profile.ca_rr = 15.018f;
    calibration_request_start(CAL_MODE_MAG_OFF, true);
    for (int i = 0; i < 6; i++) step_4hz_const(11.5f, 512u);
    double v = 11.5;
    for (int i = 0; i < 200 && calibration_state_get() != CAL_STATE_RESPONDING; i++)
    {
        step_4hz_coast_ode(&v, 3.0, 0.015728, false, 1.0, NULL);
    }
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    calibration_tx_state_t tx;
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, !tx.success);
    CuAssertIntEquals(tc, 0, (int)s_store_calls);
    CuAssertDblEquals(tc, 15.018, (double)s_profile.ca_rr, 1e-5);

    // C. EC-03: Out-of-bounds F_rr > 35.0 N (e.g., 42.0 N) rejected.
    setup_fixture(1000u, 20.0f);
    s_profile.ca_rr = 15.018f;
    calibration_request_start(CAL_MODE_MAG_OFF, true);
    for (int i = 0; i < 6; i++) step_4hz_const(11.5f, 512u);
    v = 11.5;
    for (int i = 0; i < 100 && calibration_state_get() != CAL_STATE_RESPONDING; i++)
    {
        step_4hz_coast_ode(&v, 42.0, 0.015728, false, 1.0, NULL);
    }
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, !tx.success);
    CuAssertIntEquals(tc, 0, (int)s_store_calls);
    CuAssertDblEquals(tc, 15.018, (double)s_profile.ca_rr, 1e-5);

    // D. EC-03: Out-of-bounds k_gap > 2.00 (e.g., 2.40) rejected, prior gap_offset preserved.
    setup_fixture(1000u, 20.0f);
    s_profile.ca_mag_factors.gap_offset = 50;
    calibration_request_start(CAL_MODE_MAG_ON, true);
    for (int i = 0; i < 6 && calibration_state_get() == CAL_STATE_ACCEL; i++) step_4hz_const(12.8f, 512u);
    v = 12.8;
    double dT = 0.0;
    double servo_pos = (double)MAGNET_POSITION_OFF;
    bool reached_coasting = false;
    for (int i = 0; i < 100 && calibration_state_get() != CAL_STATE_RESPONDING; i++)
    {
        step_4hz_coast_ode_servo(&v, 15.018, 0.015728, 2.40, &dT, &servo_pos);
        if (calibration_state_get() == CAL_STATE_COASTING)
        {
            reached_coasting = true;
        }
    }
    CuAssertTrue(tc, reached_coasting);
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, !tx.success);
    CuAssertIntEquals(tc, 0, (int)s_store_calls);
    CuAssertIntEquals(tc, 50, (int)s_profile.ca_mag_factors.gap_offset);

    // E. EC-03: Out-of-bounds k_gap < 0.50 (e.g., 0.30) rejected.
    setup_fixture(1000u, 20.0f);
    s_profile.ca_mag_factors.gap_offset = 50;
    calibration_request_start(CAL_MODE_MAG_ON, true);
    for (int i = 0; i < 6 && calibration_state_get() == CAL_STATE_ACCEL; i++) step_4hz_const(12.3f, 512u);
    v = 12.3;
    dT = 0.0;
    servo_pos = (double)MAGNET_POSITION_OFF;
    reached_coasting = false;
    for (int i = 0; i < 100 && calibration_state_get() != CAL_STATE_RESPONDING; i++)
    {
        step_4hz_coast_ode_servo(&v, 15.018, 0.015728, 0.30, &dT, &servo_pos);
        if (calibration_state_get() == CAL_STATE_COASTING)
        {
            reached_coasting = true;
        }
    }
    CuAssertTrue(tc, reached_coasting);
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, !tx.success);
    CuAssertIntEquals(tc, 0, (int)s_store_calls);
    CuAssertIntEquals(tc, 50, (int)s_profile.ca_mag_factors.gap_offset);
}

// ---------------------------------------------------------------------------
// 9. EC-02: Re-pedaling abort, band consistency failure & dead-stop 15 s timeout
// ---------------------------------------------------------------------------
static void test_repedal_consistency_and_band_timeout_abort(CuTest* tc)
{
    calibration_tx_state_t tx;

    // A. Re-pedaling spike (> +0.25 m/s) during COASTING -> immediate abort.
    setup_fixture(1000u, 20.0f);
    calibration_request_start(CAL_MODE_MAG_OFF, true);
    for (int i = 0; i < 6; i++) step_4hz_const(11.5f, 512u);
    double v = 11.5;
    while (calibration_state_get() != CAL_STATE_COASTING)
    {
        step_4hz_coast_ode(&v, 15.5, 0.015728, false, 1.0, NULL);
    }
    step_4hz_coast_ode(&v, 15.5, 0.015728, false, 1.0, NULL);
    // Rider resumes pedaling (+1.0 m/s jump).
    step_4hz_const((float)(v + 1.0), 512u);
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, !tx.success);
    CuAssertIntEquals(tc, 0, (int)s_store_calls);
    CuAssertDblEquals(tc, 15.018, (double)s_profile.ca_rr, 1e-5);

    // B. Band-to-band consistency failure (> 25% deviation): simulate heavy braking in band 2 only.
    setup_fixture(1000u, 20.0f);
    calibration_request_start(CAL_MODE_MAG_OFF, true);
    for (int i = 0; i < 6; i++) step_4hz_const(11.5f, 512u);
    v = 11.5;
    for (int i = 0; i < 100 && calibration_state_get() != CAL_STATE_RESPONDING; i++)
    {
        double f_rr = (v < 7.0 && v > 5.5) ? 30.0 : 12.0; // massive drag spike in band 2 only
        step_4hz_coast_ode(&v, f_rr, 0.015728, false, 1.0, NULL);
    }
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, !tx.success);
    CuAssertIntEquals(tc, 0, (int)s_store_calls);

    // C. Dead-stop (d_ticks == 0) mid-coast in Mag-ON mode -> 15.0 s band timeout & immediate park servo to 2000.
    setup_fixture(1000u, 20.0f);
    calibration_request_start(CAL_MODE_MAG_ON, true);
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    for (int i = 0; i < 6 && calibration_state_get() == CAL_STATE_ACCEL; i++) step_4hz_const(12.3f, 512u);
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    v = 12.3;
    double dT = 0.0;
    double servo_pos = (double)MAGNET_POSITION_OFF;
    while (calibration_state_get() != CAL_STATE_COASTING)
    {
        step_4hz_coast_ode_servo(&v, 15.018, 0.015728, 1.0, &dT, &servo_pos);
    }
    CuAssertIntEquals(tc, 1100, (int)s_held_servo_pos);
    // Rider slams brake to dead stop (0 ticks/step) before reaching 4.0 m/s.
    for (int i = 0; i < 62 && calibration_state_get() == CAL_STATE_COASTING; i++)
    {
        step_4hz_const(0.0f, 512u);
    }
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, !tx.success);
    CuAssertIntEquals(tc, 0, (int)s_store_calls);

    for (int i = 0; i < 3; i++) calibration_on_response_sent();
    CuAssertIntEquals(tc, CAL_STATE_IDLE, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
}

// ---------------------------------------------------------------------------
// 10. EC-04: Stage timeouts (WARMUP stopped 120s, WARMUP total 600s, ACCEL 120s, COAST_READY 30s)
// ---------------------------------------------------------------------------
static void test_stage_timeouts(CuTest* tc)
{
    calibration_tx_state_t tx;

    // A. WARMUP stopped timeout: 120 s (480 ticks @ 4 Hz).
    setup_fixture(1000u, 20.0f);
    calibration_request_start(CAL_MODE_MAG_OFF, false);
    CuAssertIntEquals(tc, CAL_STATE_WARMUP, (int)calibration_state_get());
    for (int i = 0; i < 485 && calibration_state_get() == CAL_STATE_WARMUP; i++)
    {
        step_4hz_const(0.0f, 512u);
    }
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, !tx.success);

    // B. WARMUP total timeout: 1200 s (4800 ticks @ 4 Hz) while crawling slowly so stopped_ticks resets
    //    but warmup_ticks stays < 70000 (0.5 m/s => ~2.2 ticks/0.25s => ~10400 ticks in 1200 s).
    setup_fixture(1000u, 20.0f);
    calibration_request_start(CAL_MODE_MAG_OFF, false);
    for (int i = 0; i < 4810 && calibration_state_get() == CAL_STATE_WARMUP; i++)
    {
        step_4hz_const(0.5f, 512u);
    }
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, !tx.success);

    // C. ACCEL timeout: 120 s (480 ticks @ 4 Hz) below target speed.
    setup_fixture(1000u, 20.0f);
    calibration_request_start(CAL_MODE_MAG_OFF, true);
    CuAssertIntEquals(tc, CAL_STATE_ACCEL, (int)calibration_state_get());
    for (int i = 0; i < 485 && calibration_state_get() == CAL_STATE_ACCEL; i++)
    {
        step_4hz_const(8.0f, 512u);
    }
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, !tx.success);

    // D. COAST_READY timeout: 30 s (120 ticks @ 4 Hz) holding > 10 m/s without coasting.
    setup_fixture(1000u, 20.0f);
    calibration_request_start(CAL_MODE_MAG_OFF, true);
    for (int i = 0; i < 6; i++) step_4hz_const(11.5f, 512u);
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());
    for (int i = 0; i < 125 && calibration_state_get() == CAL_STATE_COAST_READY; i++)
    {
        step_4hz_const(11.5f, 512u);
    }
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, !tx.success);
}

// ---------------------------------------------------------------------------
// 11. EC-05: 20-bit RTC1 wraparound (0xFFFFF -> 0x00000) during coastdown
// ---------------------------------------------------------------------------
static void test_rtc1_20bit_wraparound(CuTest* tc)
{
    // Start ~2.75 s before 20-bit wrap (0x100000 - 5632 = 0xFEA00) so coastdown straddles 0xFFFFF -> 0x00000.
    setup_fixture(0xFEA00u, 20.0f);
    calibration_request_start(CAL_MODE_MAG_OFF, true);

    for (int i = 0; i < 6; i++)
    {
        step_4hz_const(11.5f, 512u);
    }
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());

    double v = 11.5;
    bool wrapped = false;
    uint32_t prev_ts = s_now_2048;
    for (int i = 0; i < 100 && calibration_state_get() != CAL_STATE_RESPONDING; i++)
    {
        step_4hz_coast_ode(&v, 15.5, 0.015728, false, 1.0, NULL);
        if (s_now_2048 < prev_ts)
        {
            wrapped = true;
        }
        prev_ts = s_now_2048;
    }

    CuAssertTrue(tc, wrapped);
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    calibration_tx_state_t tx;
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, tx.success);
    CuAssertDblEquals(tc, 15.5, (double)s_profile.ca_rr, 15.5 * 0.015);
    CuAssertTrue(tc, tx.spindown_ms >= 3700u && tx.spindown_ms <= 4700u);
}

// ---------------------------------------------------------------------------
// 12. INV-10 & EC-07: Flash persist once and revert in-memory profile on error
// ---------------------------------------------------------------------------
static void test_flash_persist_once_and_revert_on_error(CuTest* tc)
{
    calibration_tx_state_t tx;

    // A. Mag-OFF flash store failure reverts ca_rr and sends Failure.
    setup_fixture(1000u, 20.0f);
    s_profile.ca_rr = 14.0f;
    s_store_ret = NRF_ERROR_NO_MEM;
    calibration_request_start(CAL_MODE_MAG_OFF, true);
    for (int i = 0; i < 6; i++) step_4hz_const(11.5f, 512u);
    double v = 11.5;
    for (int i = 0; i < 100 && calibration_state_get() != CAL_STATE_RESPONDING; i++)
    {
        step_4hz_coast_ode(&v, 16.5, 0.015728, false, 1.0, NULL);
    }
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    CuAssertIntEquals(tc, 1, (int)s_store_calls);
    CuAssertDblEquals(tc, 14.0, (double)s_profile.ca_rr, 1e-5);
    CuAssertIntEquals(tc, 1, (int)s_ctx.resistance_calibration_required);
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, !tx.success);

    // B. Mag-ON flash store failure reverts ca_mag_factors and does not call on_magnet_updated.
    setup_fixture(1000u, 20.0f);
    s_profile.ca_mag_factors.gap_offset = 42;
    s_store_ret = NRF_ERROR_INTERNAL;
    calibration_request_start(CAL_MODE_MAG_ON, true);
    for (int i = 0; i < 6 && calibration_state_get() == CAL_STATE_ACCEL; i++) step_4hz_const(12.3f, 512u);
    v = 12.3;
    double dT = 0.0;
    double servo_pos = (double)MAGNET_POSITION_OFF;
    for (int i = 0; i < 100 && calibration_state_get() != CAL_STATE_RESPONDING; i++)
    {
        step_4hz_coast_ode_servo(&v, 15.018, 0.015728, 1.25, &dT, &servo_pos);
    }
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    CuAssertIntEquals(tc, 1, (int)s_store_calls);
    CuAssertIntEquals(tc, 0, (int)s_magnet_upd_calls);
    CuAssertIntEquals(tc, 42, (int)s_profile.ca_mag_factors.gap_offset);
    CuAssertIntEquals(tc, 1, (int)s_ctx.resistance_calibration_required);
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, !tx.success);
}

// ---------------------------------------------------------------------------
// 13. INV-11, INV-12, INV-13, INV-14: All 9 golden wire vectors (temp = 20.0 C -> 0x5A)
// ---------------------------------------------------------------------------
static void test_golden_wire_vectors_rx_tx(CuTest* tc)
{
    // Vector 1: Standard FE-C 0x01 Spin-Down Req
    const uint8_t v1_rx[8] = { 0x01, 0x80, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00 };
    CuAssertIntEquals(tc, CAL_RX_START_MAG_OFF, (int)calibration_decode_page1_request(v1_rx));

    // Vector 2: Zero-Offset-Only 0x01 Req (Reject)
    const uint8_t v2_rx[8] = { 0x01, 0x40, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00 };
    CuAssertIntEquals(tc, CAL_RX_REJECT_ZERO_OFFSET, (int)calibration_decode_page1_request(v2_rx));

    uint8_t out[8];
    calibration_tx_state_t tx;
    memset(&tx, 0, sizeof(tx));
    tx.mode   = CAL_MODE_MAG_OFF;
    tx.temp_c = 20.0f;

    // Vector 3: Page 0x02 WARMUP (Mag-OFF: 11180 mm/s = 0xAC 0x2B, 4250 ms = 0x9A 0x10)
    const uint8_t v3_exp[8] = { 0x02, 0x80, 0x10, 0x5A, 0xAC, 0x2B, 0x9A, 0x10 };
    tx.state = CAL_STATE_WARMUP;
    calibration_encode_page2(&tx, out);
    assert_bytes_equal(tc, v3_exp, out);

    // Vector 4: Page 0x02 ACCEL (Mag-OFF)
    const uint8_t v4_exp[8] = { 0x02, 0x80, 0x60, 0x5A, 0xAC, 0x2B, 0x9A, 0x10 };
    tx.state = CAL_STATE_ACCEL;
    calibration_encode_page2(&tx, out);
    assert_bytes_equal(tc, v4_exp, out);

    // Vector 5: Page 0x02 COAST_READY / COASTING (Mag-OFF)
    const uint8_t v5_exp[8] = { 0x02, 0x80, 0xA0, 0x5A, 0xAC, 0x2B, 0x9A, 0x10 };
    tx.state = CAL_STATE_COAST_READY;
    calibration_encode_page2(&tx, out);
    assert_bytes_equal(tc, v5_exp, out);
    tx.state = CAL_STATE_COASTING;
    calibration_encode_page2(&tx, out);
    assert_bytes_equal(tc, v5_exp, out);

    // Vector 5b: Page 0x02 ACCEL / COAST_READY (Mag-ON Large: 12070 mm/s = 0x26 0x2F, 1140 ms = 0x74 0x04)
    setup_fixture(1000u, 20.0f);
    tx.mode  = CAL_MODE_MAG_ON;
    tx.state = CAL_STATE_COAST_READY;
    const uint8_t v5b_exp[8] = { 0x02, 0x80, 0xA0, 0x5A, 0x26, 0x2F, 0x74, 0x04 };
    calibration_encode_page2(&tx, out);
    assert_bytes_equal(tc, v5b_exp, out);

    // Vector 5c: Page 0x02 COAST_READY (Mag-ON Small: 12070 mm/s = 0x26 0x2F, 1670 ms = 0x86 0x06)
    s_profile.ca_mag_factors.magnet_type = (uint8_t)MAG_TYPE_SMALL_17MM;
    magnet_init(&s_profile.ca_mag_factors);
    const uint8_t v5c_exp[8] = { 0x02, 0x80, 0xA0, 0x5A, 0x26, 0x2F, 0x86, 0x06 };
    calibration_encode_page2(&tx, out);
    assert_bytes_equal(tc, v5c_exp, out);
    setup_fixture(1000u, 20.0f);
    tx.mode = CAL_MODE_MAG_OFF;

    // Vector 6: Page 0x01 Response Pass (4250 ms)
    const uint8_t v6_exp[8] = { 0x01, 0x80, 0xFF, 0x5A, 0xFF, 0xFF, 0x9A, 0x10 };
    tx.state       = CAL_STATE_RESPONDING;
    tx.success     = true;
    tx.spindown_ms = 4250u;
    calibration_encode_page1_response(&tx, out);
    assert_bytes_equal(tc, v6_exp, out);

    // Vector 7: Page 0x01 Response Fail / Abort
    const uint8_t v7_exp[8] = { 0x01, 0x00, 0xFF, 0x5A, 0xFF, 0xFF, 0xFF, 0xFF };
    tx.success     = false;
    tx.spindown_ms = CALIBRATION_SPINDOWN_INVALID_MS;
    calibration_encode_page1_response(&tx, out);
    assert_bytes_equal(tc, v7_exp, out);

    // Vector 8: IRT 0xF0 Start Mag-ON k_gap (skip_warmup = 1)
    const uint8_t v8_rx[8] = { 0xF0, 0x68, 0x02, 0x01, 0x00, 0x00, 0x00, 0x00 };
    bool skip_warmup = false;
    CuAssertIntEquals(tc, CAL_RX_START_MAG_ON, (int)calibration_decode_irt_command(v8_rx, &skip_warmup));
    CuAssertTrue(tc, skip_warmup);

    // Vector 9: IRT 0xF0 Abort Active Calibration
    const uint8_t v9_rx[8] = { 0xF0, 0x68, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00 };
    skip_warmup = true;
    CuAssertIntEquals(tc, CAL_RX_ABORT, (int)calibration_decode_irt_command(v9_rx, &skip_warmup));
    CuAssertTrue(tc, !skip_warmup);
}

// ---------------------------------------------------------------------------
// 14. INV-11 & EC-01: Zero-Offset-Only rejected 3x (IDLE no LED/servo; active ignored)
// ---------------------------------------------------------------------------
static void test_zero_offset_only_rejected_3x(CuTest* tc)
{
    setup_fixture(1000u, 20.0f);

    // While IDLE: reject zero-offset -> enters RESPONDING, zero servo/LED calls.
    calibration_request_reject_zero_offset(20.0f);
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    CuAssertIntEquals(tc, 0, (int)s_hold_servo_calls);
    CuAssertIntEquals(tc, 0, (int)s_led_enter_calls);
    CuAssertIntEquals(tc, 0, (int)s_led_exit_calls);

    calibration_tx_state_t tx;
    uint8_t resp[8];
    const uint8_t exp_fail[8] = { 0x01, 0x00, 0xFF, 0x5A, 0xFF, 0xFF, 0xFF, 0xFF };
    for (int i = 0; i < 3; i++)
    {
        CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
        calibration_tx_state_get(&tx);
        calibration_encode_page1_response(&tx, resp);
        assert_bytes_equal(tc, exp_fail, resp);
        calibration_on_response_sent();
    }

    // Back to IDLE with still ZERO servo/LED calls.
    CuAssertIntEquals(tc, CAL_STATE_IDLE, (int)calibration_state_get());
    CuAssertIntEquals(tc, 0, (int)s_hold_servo_calls);
    CuAssertIntEquals(tc, 0, (int)s_led_enter_calls);
    CuAssertIntEquals(tc, 0, (int)s_led_exit_calls);

    // While active spin-down session is running: zero-offset request MUST be ignored.
    calibration_request_start(CAL_MODE_MAG_OFF, true);
    CuAssertIntEquals(tc, CAL_STATE_ACCEL, (int)calibration_state_get());
    calibration_request_reject_zero_offset(20.0f);
    CuAssertIntEquals(tc, CAL_STATE_ACCEL, (int)calibration_state_get());
}

// ---------------------------------------------------------------------------
// 15. INV-12: Strict 1:1 Page 0x02 / Page 0x10 interleave
// ---------------------------------------------------------------------------
static void test_page2_page10_interleave(CuTest* tc)
{
    setup_fixture(1000u, 20.0f);
    calibration_request_start(CAL_MODE_MAG_OFF, true);

    CuAssertTrue(tc, calibration_should_send_page2());   // tick 0 -> Page 0x02
    CuAssertTrue(tc, !calibration_should_send_page2());  // tick 1 -> Page 0x10
    CuAssertTrue(tc, calibration_should_send_page2());   // tick 2 -> Page 0x02
    CuAssertTrue(tc, !calibration_should_send_page2());  // tick 3 -> Page 0x10
    CuAssertTrue(tc, calibration_should_send_page2());   // tick 4 -> Page 0x02
    CuAssertTrue(tc, !calibration_should_send_page2());  // tick 5 -> Page 0x10
}

// ---------------------------------------------------------------------------
// 16. INV-13: 3x Page 0x01 Response then clean return to IDLE
// ---------------------------------------------------------------------------
static void test_response_3x_then_idle(CuTest* tc)
{
    setup_fixture(1000u, 20.0f);
    calibration_request_start(CAL_MODE_MAG_ON, true);
    calibration_request_abort();
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());

    // 1st TX -> still RESPONDING
    calibration_on_response_sent();
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    CuAssertIntEquals(tc, 0, (int)s_led_exit_calls);

    // 2nd TX -> still RESPONDING
    calibration_on_response_sent();
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    CuAssertIntEquals(tc, 0, (int)s_led_exit_calls);

    // 3rd TX -> transitions to IDLE, parks servo to 2000, calls LED exit.
    calibration_on_response_sent();
    CuAssertIntEquals(tc, CAL_STATE_IDLE, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    CuAssertIntEquals(tc, 1, (int)s_led_exit_calls);
}

// ---------------------------------------------------------------------------
// 17. EC-06: Duplicate start ignored & vendor abort active-only (no-op in IDLE/RESPONDING)
// ---------------------------------------------------------------------------
static void test_duplicate_start_ignored_and_vendor_abort(CuTest* tc)
{
    setup_fixture(1000u, 20.0f);

    // Abort in IDLE is strict no-op.
    calibration_request_abort();
    CuAssertIntEquals(tc, CAL_STATE_IDLE, (int)calibration_state_get());
    CuAssertIntEquals(tc, 0, (int)s_hold_servo_calls);
    CuAssertIntEquals(tc, 0, (int)s_led_enter_calls);

    // Start Mag-ON session (holds 2000 in ACCEL), reach COAST_READY, then freewheel 2 ticks to engage 1100.
    calibration_request_start(CAL_MODE_MAG_ON, true);
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    double v = 12.3;
    for (int i = 0; i < 6 && calibration_state_get() == CAL_STATE_ACCEL; i++) step_4hz_accel(&v, 0.0);
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    step_4hz_coast_ode(&v, 15.018, 0.015728, false, 1.0, NULL);
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    step_4hz_coast_ode(&v, 15.018, 0.015728, false, 1.0, NULL);
    CuAssertIntEquals(tc, 1100, (int)s_held_servo_pos);
    uint32_t holds_before_dup = s_hold_servo_calls;

    // Duplicate start while active is ignored (does not reset state or move servo).
    calibration_request_start(CAL_MODE_MAG_OFF, true);
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());
    CuAssertIntEquals(tc, (int)holds_before_dup, (int)s_hold_servo_calls);
    CuAssertIntEquals(tc, 1100, (int)s_held_servo_pos);

    // Vendor abort during active session enters RESPONDING (Failure) AND immediately parks servo to 2000.
    calibration_request_abort();
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);

    // After 1 response sent (2 remaining), abort in RESPONDING is a no-op (must NOT reset counter back to 3).
    uint32_t hold_calls_before_exit = s_hold_servo_calls;
    calibration_on_response_sent();
    calibration_request_abort();
    calibration_on_response_sent();
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    calibration_on_response_sent();
    CuAssertIntEquals(tc, CAL_STATE_IDLE, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    CuAssertIntEquals(tc, (int)hold_calls_before_exit, (int)s_hold_servo_calls);
    CuAssertIntEquals(tc, 1, (int)s_led_exit_calls);
}

// ---------------------------------------------------------------------------
// 18. Phase 16: Mag-ON unsettled servo abort (Cases A & B) and late stop-pedaling (Case C)
// ---------------------------------------------------------------------------
static void test_mag_on_unsettled_servo_abort(CuTest* tc)
{
    calibration_tx_state_t tx;

    // Case A: Drop <= 8.0 m/s on settle tick 1 after freewheel engage (settle_ticks == 1 < 3, !is_servo_moving)
    //         -> immediate abort, immediate park to 2000, flash untouched.
    setup_fixture(1000u, 20.0f);
    s_profile.ca_mag_factors.gap_offset = 77;
    calibration_request_start(CAL_MODE_MAG_ON, true);
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    double v = 12.3;
    for (int i = 0; i < 6 && calibration_state_get() == CAL_STATE_ACCEL; i++)
    {
        step_4hz_accel(&v, 0.0);
    }
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);

    step_4hz_coast_ode(&v, 15.018, 0.015728, false, 1.0, NULL);
    step_4hz_coast_ode(&v, 15.018, 0.015728, false, 1.0, NULL);
    CuAssertIntEquals(tc, 1100, (int)s_held_servo_pos);

    s_servo_moving = false;
    v = 7.5;
    step_4hz_accel(&v, 0.0); // settle_ticks == 1 (< 3) <= 8.0 m/s
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, !tx.success);
    CuAssertIntEquals(tc, 0, (int)s_store_calls);
    CuAssertIntEquals(tc, 77, (int)s_profile.ca_mag_factors.gap_offset);
    for (int i = 0; i < 3; i++) calibration_on_response_sent();
    CuAssertIntEquals(tc, CAL_STATE_IDLE, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);

    // Case B: Drop <= 8.0 m/s on settle tick 3 (settle_ticks == 3) while is_servo_moving() == true
    //         -> immediate abort, immediate park to 2000, flash untouched.
    setup_fixture(1000u, 20.0f);
    s_profile.ca_mag_factors.gap_offset = 88;
    calibration_request_start(CAL_MODE_MAG_ON, true);
    v = 12.3;
    for (int i = 0; i < 6 && calibration_state_get() == CAL_STATE_ACCEL; i++)
    {
        step_4hz_accel(&v, 0.0);
    }
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());
    step_4hz_coast_ode(&v, 15.018, 0.015728, false, 1.0, NULL);
    step_4hz_coast_ode(&v, 15.018, 0.015728, false, 1.0, NULL);
    CuAssertIntEquals(tc, 1100, (int)s_held_servo_pos);

    s_servo_moving = true;
    v = 10.5;
    step_4hz_accel(&v, 0.0); // settle_ticks == 1: > 8.0 m/s (dv_dt < -0.25)
    v = 9.2;
    step_4hz_accel(&v, 0.0); // settle_ticks == 2: > 8.0 m/s
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());
    v = 7.5;
    step_4hz_accel(&v, 0.0); // settle_ticks == 3: <= 8.0 m/s while still moving
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, !tx.success);
    CuAssertIntEquals(tc, 0, (int)s_store_calls);
    CuAssertIntEquals(tc, 88, (int)s_profile.ca_mag_factors.gap_offset);
    for (int i = 0; i < 3; i++) calibration_on_response_sent();
    CuAssertIntEquals(tc, CAL_STATE_IDLE, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);

    // Case C: Late stop-pedaling (holds 12.3 m/s for 2.0 s after COAST_READY, then coasts)
    //         -> servo stays parked at 2000 while pedaling, engages on freewheel, fits k_gap within +/- 2%.
    setup_fixture(1000u, 20.0f);
    s_profile.ca_rr = 15.5f;
    calibration_request_start(CAL_MODE_MAG_ON, true);
    for (int i = 0; i < 6 && calibration_state_get() == CAL_STATE_ACCEL; i++)
    {
        step_4hz_const(12.3f, 512u);
    }
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);

    // Hold 12.3 m/s for 8 ticks (2.0 s) before stopping pedaling: servo MUST remain OFF (2000).
    for (int i = 0; i < 8; i++)
    {
        step_4hz_const(12.3f, 512u);
        CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    }
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());

    double dT = (double)power_drum_delta_t_get();
    double servo_pos = (double)MAGNET_POSITION_OFF;
    v = 12.3;
    for (int i = 0; i < 100 && calibration_state_get() != CAL_STATE_RESPONDING; i++)
    {
        step_4hz_coast_ode_servo(&v, 15.5, 0.015728, 1.12, &dT, &servo_pos);
    }
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, tx.success);
    CuAssertIntEquals(tc, 1, (int)s_store_calls);
    CuAssertDblEquals(tc, 1.12, (double)magnet_k_gap(), 1.12 * 0.02);
    for (int i = 0; i < 3; i++) calibration_on_response_sent();
    CuAssertIntEquals(tc, CAL_STATE_IDLE, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
}

// ---------------------------------------------------------------------------
// 19. Phase 13A / 16: Mag-ON k_gap calibration with legacy small 17x10 mm magnet
// ---------------------------------------------------------------------------
static void test_mag_on_kgap_small_magnet_e2e(CuTest* tc)
{
    setup_fixture(1000u, 20.0f);
    s_profile.ca_mag_factors.magnet_type = (uint8_t)MAG_TYPE_SMALL_17MM;
    s_profile.ca_rr                      = 15.018f;
    magnet_init(&s_profile.ca_mag_factors);

    CuAssertIntEquals(tc, (int)MAG_TYPE_SMALL_17MM, (int)magnet_type_get());
    CuAssertDblEquals(tc, 252.6, (double)eddy_a_of_x(CALIBRATION_SERVO_MAG_ON), 0.05);

    calibration_request_start(CAL_MODE_MAG_ON, true);
    CuAssertIntEquals(tc, CAL_STATE_ACCEL, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);

    // Page 0x02 must emit target speed 12070 (0x26, 0x2F) and small-magnet TargetSpinDownTime = 1670 ms (0x86, 0x06).
    calibration_tx_state_t tx;
    uint8_t p2[8];
    calibration_tx_state_get(&tx);
    calibration_encode_page2(&tx, p2);
    CuAssertIntEquals(tc, 0x26, (int)p2[4]);
    CuAssertIntEquals(tc, 0x2F, (int)p2[5]);
    CuAssertIntEquals(tc, 0x86, (int)p2[6]);
    CuAssertIntEquals(tc, 0x06, (int)p2[7]);

    for (int i = 0; i < 6 && calibration_state_get() == CAL_STATE_ACCEL; i++)
    {
        step_4hz_const(12.3f, 512u);
    }
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);

    double v = 12.3;
    double dT = (double)power_drum_delta_t_get();
    double servo_pos = (double)MAGNET_POSITION_OFF;
    int ticks = 0;
    while (calibration_state_get() != CAL_STATE_RESPONDING && ticks < 100)
    {
        step_4hz_coast_ode_servo(&v, 15.018, 0.015728, 1.00, &dT, &servo_pos);
        ticks++;
    }

    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    CuAssertIntEquals(tc, 1, (int)s_store_calls);
    CuAssertIntEquals(tc, 1, (int)s_magnet_upd_calls);
    CuAssertIntEquals(tc, (int)MAG_TYPE_SMALL_17MM, (int)s_profile.ca_mag_factors.magnet_type);

    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, tx.success);
    CuAssertTrue(tc, tx.spindown_ms >= 1300u && tx.spindown_ms <= 2000u);
    CuAssertDblEquals(tc, 1.00, (double)magnet_k_gap(), 0.02);

    for (int i = 0; i < 3; i++) calibration_on_response_sent();
    CuAssertIntEquals(tc, CAL_STATE_IDLE, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
}

// ---------------------------------------------------------------------------
// 20. Phase 16: Pedaling past 27 mph does NOT engage servo; 2-tick freewheel confirm
// ---------------------------------------------------------------------------
static void test_phase16_mag_on_pedaling_above_target_and_freewheel_confirm(CuTest* tc)
{
    setup_fixture(1000u, 20.0f);
    calibration_request_start(CAL_MODE_MAG_ON, true);
    uint32_t initial_holds = s_hold_servo_calls;

    // Spin up to 12.5 m/s (> 27.0 mph) and keep pedaling for 10 ticks (2.5 s).
    double v = 12.5;
    for (int i = 0; i < 6 && calibration_state_get() == CAL_STATE_ACCEL; i++)
    {
        step_4hz_accel(&v, 0.0);
    }
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());

    // Page 0x02 immediately reports Speed OK (0xA0) and TargetSpeed = 12070 (0x26, 0x2F).
    calibration_tx_state_t tx;
    uint8_t p2[8];
    calibration_tx_state_get(&tx);
    calibration_encode_page2(&tx, p2);
    CuAssertIntEquals(tc, 0xA0, (int)p2[2]);
    CuAssertIntEquals(tc, 0x26, (int)p2[4]);
    CuAssertIntEquals(tc, 0x2F, (int)p2[5]);

    for (int i = 0; i < 10; i++)
    {
        step_4hz_accel(&v, 0.0);
        CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
        CuAssertIntEquals(tc, (int)initial_holds, (int)s_hold_servo_calls);
    }

    // 1 freewheel tick followed by pedaling resets counter -> STILL no engagement.
    step_4hz_coast_ode(&v, 15.018, 0.015728, false, 1.0, NULL);
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    step_4hz_accel(&v, +1.5); // rider resumes pedaling -> dv_dt > -0.55 -> resets freewheel_ticks
    step_4hz_accel(&v, 0.0);  // steady pedaling at resumed speed
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);

    // 1st consecutive freewheel tick -> still OFF; 2nd consecutive freewheel tick -> engages 1100u!
    step_4hz_coast_ode(&v, 15.018, 0.015728, false, 1.0, NULL);
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    step_4hz_coast_ode(&v, 15.018, 0.015728, false, 1.0, NULL);
    CuAssertIntEquals(tc, 1100, (int)s_held_servo_pos);
    CuAssertIntEquals(tc, (int)(initial_holds + 1u), (int)s_hold_servo_calls);
}

// ---------------------------------------------------------------------------
// 21. Phase 16: Soft-release settle_ticks == 2 rejected; settle_ticks == 3 passes
// ---------------------------------------------------------------------------
static void test_phase16_settle_ticks_2_rejected_3_passes(CuTest* tc)
{
    calibration_tx_state_t tx;

    // Subcase A: Soft-release crossing 8.0 m/s on settle_ticks == 2 (< 3) MUST fail even with !servo_moving.
    setup_fixture(1000u, 20.0f);
    s_profile.ca_mag_factors.gap_offset = 33;
    calibration_request_start(CAL_MODE_MAG_ON, true);
    double v = 12.2;
    for (int i = 0; i < 6 && calibration_state_get() == CAL_STATE_ACCEL; i++)
    {
        step_4hz_accel(&v, 0.0);
    }
    // Confirm freewheel (2 ticks -> servo_cmd_sent = 1, settle_ticks = 0).
    step_4hz_coast_ode(&v, 15.018, 0.015728, false, 1.0, NULL);
    step_4hz_coast_ode(&v, 15.018, 0.015728, false, 1.0, NULL);
    CuAssertIntEquals(tc, 1100, (int)s_held_servo_pos);

    s_servo_moving = false;
    v = 9.2;
    step_4hz_accel(&v, 0.0); // settle_ticks == 1 (> 8.0)
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());
    v = 7.7;
    step_4hz_accel(&v, 0.0); // settle_ticks == 2 (<= 8.0 -> REJECT!)
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, !tx.success);
    CuAssertIntEquals(tc, 0, (int)s_store_calls);
    CuAssertIntEquals(tc, 33, (int)s_profile.ca_mag_factors.gap_offset);

    // Subcase B: Crossing 8.0 m/s on settle_ticks == 3 with !servo_moving enters COASTING cleanly.
    setup_fixture(1000u, 20.0f);
    calibration_request_start(CAL_MODE_MAG_ON, true);
    v = 12.2;
    for (int i = 0; i < 6 && calibration_state_get() == CAL_STATE_ACCEL; i++)
    {
        step_4hz_accel(&v, 0.0);
    }
    step_4hz_coast_ode(&v, 15.018, 0.015728, false, 1.0, NULL);
    step_4hz_coast_ode(&v, 15.018, 0.015728, false, 1.0, NULL);
    CuAssertIntEquals(tc, 1100, (int)s_held_servo_pos);

    s_servo_moving = false;
    v = 9.9;
    step_4hz_accel(&v, 0.0); // settle_ticks == 1
    v = 8.9;
    step_4hz_accel(&v, 0.0); // settle_ticks == 2
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());
    v = 7.7;
    step_4hz_accel(&v, 0.0); // settle_ticks == 3 -> enters COASTING!
    CuAssertIntEquals(tc, CAL_STATE_COASTING, (int)calibration_state_get());
}

// ---------------------------------------------------------------------------
// 22. Phase 16: Low F_rr (5.0 N) freewheel & heavy+strong (F_rr=25, k_gap=1.5) E2E
// ---------------------------------------------------------------------------
static void test_phase16_low_frr_5n_and_heavy_strong_profiles(CuTest* tc)
{
    calibration_tx_state_t tx;

    // Subcase A: F_rr = 5.0 N (lowest valid F_rr; natural decel -0.651 m/s^2 <= -0.55).
    setup_fixture(1000u, 20.0f);
    s_profile.ca_rr = 5.0f;
    calibration_request_start(CAL_MODE_MAG_ON, true);
    for (int i = 0; i < 6 && calibration_state_get() == CAL_STATE_ACCEL; i++)
    {
        step_4hz_const(12.2f, 512u);
    }
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());

    double v = 12.2;
    double dT = 0.0;
    double servo_pos = (double)MAGNET_POSITION_OFF;
    for (int i = 0; i < 100 && calibration_state_get() != CAL_STATE_RESPONDING; i++)
    {
        step_4hz_coast_ode_servo(&v, 5.0, 0.015728, 1.00, &dT, &servo_pos);
    }
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, tx.success);
    CuAssertIntEquals(tc, 1, (int)s_store_calls);
    CuAssertDblEquals(tc, 1.00, (double)magnet_k_gap(), 0.02);

    // Subcase B: Heavy + Strong (F_rr = 25.0 N, k_gap = 1.50) with realistic 400 ms servo ramp.
    setup_fixture(1000u, 20.0f);
    s_profile.ca_rr = 25.0f;
    calibration_request_start(CAL_MODE_MAG_ON, true);
    for (int i = 0; i < 6 && calibration_state_get() == CAL_STATE_ACCEL; i++)
    {
        step_4hz_const(12.2f, 512u);
    }
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());

    v = 12.2;
    dT = 0.0;
    servo_pos = (double)MAGNET_POSITION_OFF;
    for (int i = 0; i < 100 && calibration_state_get() != CAL_STATE_RESPONDING; i++)
    {
        step_4hz_coast_ode_servo(&v, 25.0, 0.015728, 1.50, &dT, &servo_pos);
    }
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, tx.success);
    CuAssertIntEquals(tc, 1, (int)s_store_calls);
    CuAssertDblEquals(tc, 1.50, (double)magnet_k_gap(), 1.50 * 0.03);
}

// ---------------------------------------------------------------------------
// 23. Phase 16: 2-band 15% Mag-ON consistency rejects ~20% skew (old 25% would pass)
// ---------------------------------------------------------------------------
static void test_phase16_mag_on_2band_15pct_consistency(CuTest* tc)
{
    calibration_tx_state_t tx;

    // Subcase A: Band 0 at k_gap = 1.20, Band 1 at k_gap = 0.82 (~18-19% rel dev on both bands: > 15%, < 25%).
    setup_fixture(1000u, 20.0f);
    s_profile.ca_mag_factors.gap_offset = 15;
    calibration_request_start(CAL_MODE_MAG_ON, true);
    double v = 12.3;
    for (int i = 0; i < 6 && calibration_state_get() == CAL_STATE_ACCEL; i++)
    {
        step_4hz_accel(&v, 0.0);
    }

    double dT = 0.0;
    double servo_pos = (double)MAGNET_POSITION_OFF;
    bool reached_coasting = false;
    for (int i = 0; i < 100 && calibration_state_get() != CAL_STATE_RESPONDING; i++)
    {
        step_4hz_coast_ode_servo_split(&v, 15.018, 0.015728, 1.20, 0.82, 6.2, &dT, &servo_pos);
        if (calibration_state_get() == CAL_STATE_COASTING)
        {
            reached_coasting = true;
        }
    }
    CuAssertTrue(tc, reached_coasting);
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, !tx.success);
    CuAssertIntEquals(tc, 0, (int)s_store_calls);
    CuAssertIntEquals(tc, 15, (int)s_profile.ca_mag_factors.gap_offset);

    // Subcase B: Mild ~7% skew (0.95 / 1.05) passes the 15% Mag-ON consistency check cleanly.
    setup_fixture(1000u, 20.0f);
    calibration_request_start(CAL_MODE_MAG_ON, true);
    v = 12.3;
    for (int i = 0; i < 6 && calibration_state_get() == CAL_STATE_ACCEL; i++)
    {
        step_4hz_accel(&v, 0.0);
    }
    dT = 0.0;
    servo_pos = (double)MAGNET_POSITION_OFF;
    for (int i = 0; i < 100 && calibration_state_get() != CAL_STATE_RESPONDING; i++)
    {
        step_4hz_coast_ode_servo_split(&v, 15.018, 0.015728, 0.95, 1.05, 6.0, &dT, &servo_pos);
    }
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, tx.success);
    CuAssertIntEquals(tc, 1, (int)s_store_calls);
}

// ---------------------------------------------------------------------------
// 24. Phase 16: Post-engage re-pedal (dv_dt > -0.25) aborts & parks on SAME tick
// ---------------------------------------------------------------------------
static void test_phase16_post_engage_repedal_immediate_abort_and_park(CuTest* tc)
{
    setup_fixture(1000u, 20.0f);
    calibration_request_start(CAL_MODE_MAG_ON, true);
    double v = 12.3;
    for (int i = 0; i < 6 && calibration_state_get() == CAL_STATE_ACCEL; i++)
    {
        step_4hz_accel(&v, 0.0);
    }
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());

    // Brief 0.50 s shift pause triggers freewheel confirmation and servo engagement (1100u).
    step_4hz_coast_ode(&v, 15.018, 0.015728, false, 1.0, NULL);
    step_4hz_coast_ode(&v, 15.018, 0.015728, false, 1.0, NULL);
    CuAssertIntEquals(tc, 1100, (int)s_held_servo_pos);
    uint32_t holds_after_engage = s_hold_servo_calls;

    // Rider resumes steady pedaling (~350 W, holding speed with slight -0.10 m/s^2 > -0.25 m/s^2).
    // Note: prev_v_raw was the previous interval average (~v + 0.19), so holding speed with +0.6 m/s^2
    // or starting from v_prev_avg with -0.10 m/s^2 produces dv_dt ~= -0.10 m/s^2 (> -0.25 m/s^2).
    // Set v to current speed and pedal steadily (0.0 m/s^2 from prev_v_raw - 0.025 -> dv_dt = -0.10 m/s^2).
    v = (double)s_ctx.instant_speed_mps - 0.025;
    step_4hz_accel(&v, 0.0);
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    CuAssertIntEquals(tc, (int)(holds_after_engage + 1u), (int)s_hold_servo_calls);

    calibration_tx_state_t tx;
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, !tx.success);
    CuAssertIntEquals(tc, 0, (int)s_store_calls);

    uint32_t holds_before_resp = s_hold_servo_calls;
    for (int i = 0; i < 3; i++) calibration_on_response_sent();
    CuAssertIntEquals(tc, CAL_STATE_IDLE, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    CuAssertIntEquals(tc, (int)holds_before_resp, (int)s_hold_servo_calls);
    CuAssertIntEquals(tc, 1, (int)s_led_exit_calls);
}

// ---------------------------------------------------------------------------
// 25. Phase 16: Slow soft-coast (-0.40 m/s^2) never triggers freewheel and fails cleanly
// ---------------------------------------------------------------------------
static void test_phase16_slow_soft_coast_fails_cleanly(CuTest* tc)
{
    setup_fixture(1000u, 20.0f);
    calibration_request_start(CAL_MODE_MAG_ON, true);
    uint32_t initial_holds = s_hold_servo_calls;
    double v = 12.2;
    for (int i = 0; i < 6 && calibration_state_get() == CAL_STATE_ACCEL; i++)
    {
        step_4hz_accel(&v, 0.0);
    }
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());

    // Ease down continuously at -0.40 m/s^2 (always > -0.55 m/s^2) down past 8.0 m/s.
    for (int i = 0; i < 60 && calibration_state_get() == CAL_STATE_COAST_READY; i++)
    {
        step_4hz_accel(&v, -0.40);
        CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    }
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    // Servo was never moved to 1100u (at most initial hold + park on fail).
    CuAssertTrue(tc, s_hold_servo_calls <= initial_holds + 1u);
    calibration_tx_state_t tx;
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, !tx.success);
    CuAssertIntEquals(tc, 0, (int)s_store_calls);
}

// ---------------------------------------------------------------------------
// 26. Phase 16: Mag-ON COAST_READY stage_ticks stays monotonic when servo engages
// ---------------------------------------------------------------------------
static void test_phase16_coast_ready_timeout_monotonic_after_engage(CuTest* tc)
{
    setup_fixture(1000u, 20.0f);
    calibration_request_start(CAL_MODE_MAG_ON, true);
    double v = 12.3;
    for (int i = 0; i < 6 && calibration_state_get() == CAL_STATE_ACCEL; i++)
    {
        step_4hz_accel(&v, 0.0);
    }
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());

    // Pedal at 12.3 m/s for 117 ticks (stage_ticks == 117).
    for (int i = 0; i < 117; i++)
    {
        step_4hz_accel(&v, 0.0);
    }
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());

    // Ticks 118 & 119 confirm freewheel and engage servo (must NOT reset stage_ticks!).
    step_4hz_coast_ode(&v, 15.018, 0.015728, false, 1.0, NULL);
    step_4hz_coast_ode(&v, 15.018, 0.015728, false, 1.0, NULL);
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());
    CuAssertIntEquals(tc, 1100, (int)s_held_servo_pos);

    // Tick 120 stays in COAST_READY (v still > 8.0), tick 121 exceeds CAL_COAST_READY_TICKS_MAX (120) -> abort & park!
    step_4hz_coast_ode(&v, 15.018, 0.015728, true, 1.0, NULL);
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());
    step_4hz_coast_ode(&v, 15.018, 0.015728, true, 1.0, NULL);
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    calibration_tx_state_t tx;
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, !tx.success);
}

// ---------------------------------------------------------------------------
// 27. v2.9.4 regression: Mag-ON small-magnet ignores reserved legacy v_pk0 bytes
// ---------------------------------------------------------------------------
static void test_mag_on_kgap_small_magnet_ignores_reserved_vpk0(CuTest* tc)
{
    setup_fixture(1000u, 20.0f);
    s_profile.ca_mag_factors.magnet_type = (uint8_t)MAG_TYPE_SMALL_17MM;
    const float legacy_vpk = 8.458f;
    memcpy(s_profile.ca_mag_factors.reserved_legacy_vpk0, &legacy_vpk, sizeof(legacy_vpk));
    s_profile.ca_rr                      = 15.018f;
    magnet_init(&s_profile.ca_mag_factors);

    calibration_request_start(CAL_MODE_MAG_ON, true);
    for (int i = 0; i < 6 && calibration_state_get() == CAL_STATE_ACCEL; i++)
    {
        step_4hz_const(12.3f, 512u);
    }
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());

    double v = 12.3;
    double dT = (double)power_drum_delta_t_get();
    double servo_pos = (double)MAGNET_POSITION_OFF;
    int ticks = 0;
    while (calibration_state_get() != CAL_STATE_RESPONDING && ticks < 100)
    {
        step_4hz_coast_ode_servo(&v, 15.018, 0.015728, 1.00, &dT, &servo_pos);
        ticks++;
    }

    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    CuAssertIntEquals(tc, 1, (int)s_store_calls);
    CuAssertIntEquals(tc, 1, (int)s_magnet_upd_calls);

    calibration_tx_state_t tx;
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, tx.success);
    CuAssertDblEquals(tc, 1.00, (double)magnet_k_gap(), 0.02);
    CuAssertIntEquals(tc, (int)MAG_TYPE_SMALL_17MM, (int)s_profile.ca_mag_factors.magnet_type);

    uint8_t page_f5[8];
    magnet_fill_page_f5(page_f5);
    CuAssertIntEquals(tc, 0xF5, (int)page_f5[0]);
    CuAssertIntEquals(tc, 0xFF, (int)page_f5[4]);
    CuAssertIntEquals(tc, 0xFF, (int)page_f5[5]);
    CuAssertIntEquals(tc, (int)MAG_TYPE_SMALL_17MM, (int)page_f5[7]);

    for (int i = 0; i < 3; i++) calibration_on_response_sent();
    CuAssertIntEquals(tc, CAL_STATE_IDLE, (int)calibration_state_get());
}

int main(void)
{
    CuString* output = CuStringNew();
    CuSuite* suite   = CuSuiteNew();

    SUITE_ADD_TEST(suite, test_locked_constants_and_mag_lut);
    SUITE_ADD_TEST(suite, test_warmup_accumulate_and_cooldown_decay);
    SUITE_ADD_TEST(suite, test_warmup_strict_gate_vs_skip_override);
    SUITE_ADD_TEST(suite, test_temperature_encoding_and_invalid);
    SUITE_ADD_TEST(suite, test_servo_hold_moving_guard_and_state_machine);
    SUITE_ADD_TEST(suite, test_mag_off_frr_e2e_energy_balance);
    SUITE_ADD_TEST(suite, test_mag_on_kgap_thermal_e2e);
    SUITE_ADD_TEST(suite, test_bounds_consistency_and_sentinel);
    SUITE_ADD_TEST(suite, test_repedal_consistency_and_band_timeout_abort);
    SUITE_ADD_TEST(suite, test_stage_timeouts);
    SUITE_ADD_TEST(suite, test_rtc1_20bit_wraparound);
    SUITE_ADD_TEST(suite, test_flash_persist_once_and_revert_on_error);
    SUITE_ADD_TEST(suite, test_golden_wire_vectors_rx_tx);
    SUITE_ADD_TEST(suite, test_zero_offset_only_rejected_3x);
    SUITE_ADD_TEST(suite, test_page2_page10_interleave);
    SUITE_ADD_TEST(suite, test_response_3x_then_idle);
    SUITE_ADD_TEST(suite, test_duplicate_start_ignored_and_vendor_abort);
    SUITE_ADD_TEST(suite, test_mag_on_unsettled_servo_abort);
    SUITE_ADD_TEST(suite, test_mag_on_kgap_small_magnet_e2e);
    SUITE_ADD_TEST(suite, test_phase16_mag_on_pedaling_above_target_and_freewheel_confirm);
    SUITE_ADD_TEST(suite, test_phase16_settle_ticks_2_rejected_3_passes);
    SUITE_ADD_TEST(suite, test_phase16_low_frr_5n_and_heavy_strong_profiles);
    SUITE_ADD_TEST(suite, test_phase16_mag_on_2band_15pct_consistency);
    SUITE_ADD_TEST(suite, test_phase16_post_engage_repedal_immediate_abort_and_park);
    SUITE_ADD_TEST(suite, test_phase16_slow_soft_coast_fails_cleanly);
    SUITE_ADD_TEST(suite, test_phase16_coast_ready_timeout_monotonic_after_engage);
    SUITE_ADD_TEST(suite, test_mag_on_kgap_small_magnet_ignores_reserved_vpk0);

    CuSuiteRun(suite);
    CuSuiteSummary(suite, output);
    CuSuiteDetails(suite, output);
    printf("%s\n", output->buffer);

    return (suite->failCount > 0) ? 1 : 0;
}
