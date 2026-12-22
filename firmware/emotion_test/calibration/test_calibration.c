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
#include "wahoo.h"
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

static void warm_up_via_ticks(void)
{
    // At 12 m/s -> ~52 ticks per 0.25 s; 700 steps = ~36,400 ticks (> 35000).
    for (int i = 0; i < 700 && calibration_warmup_ticks_get() < CALIBRATION_WARMUP_TICKS; i++)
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
    CuAssertIntEquals(tc, 20, (int)PROFILE_VERSION);
    CuAssertIntEquals(tc, 2, (int)MAG_CAL_VERSION);

    CuAssertDblEquals(tc, 11.2, (double)ROLLER_INERTIA_KG, 1e-5);
    CuAssertDblEquals(tc, 17.391304, (double)CALIBRATION_FLYWHEEL_TICKS_PER_M, 1e-5);
    CuAssertDblEquals(tc, 356.3, (double)eddy_a_of_x(1100u), 0.05);
    CuAssertIntEquals(tc, 0x68, (int)IRT_CALIBRATION_COMMAND);
    CuAssertIntEquals(tc, 35000, (int)CALIBRATION_WARMUP_TICKS);
    CuAssertIntEquals(tc, 29, (int)CALIBRATION_WARMUP_DECAY_PER_TICK);
    CuAssertIntEquals(tc, 11180, (int)CALIBRATION_TARGET_SPEED_MMPS);
    CuAssertIntEquals(tc, 5720, (int)CALIBRATION_TARGET_TIME_MAG_OFF_MS);
    CuAssertIntEquals(tc, 1830, (int)CALIBRATION_TARGET_TIME_MAG_ON_MS);
    CuAssertIntEquals(tc, 2, (int)CALIBRATION_COAST_MIN_SETTLE_TICKS);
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

    // Accumulate 10000 ticks (including 16-bit wraparound).
    calibration_warmup_tick(10000u);
    CuAssertIntEquals(tc, 10000, (int)calibration_warmup_ticks_get());

    // Saturate at CALIBRATION_WARMUP_TICKS (35000u).
    calibration_warmup_tick(40000u);
    CuAssertIntEquals(tc, 35000, (int)calibration_warmup_ticks_get());

    // Extra ticks stay saturated at 35000u even across uint16_t wrap.
    calibration_warmup_tick(5000u); // delta = (uint16_t)(5000 - 40000) = 30536
    CuAssertIntEquals(tc, 35000, (int)calibration_warmup_ticks_get());

    // Stopped (delta == 0) decays by 29 per 4 Hz tick.
    calibration_warmup_tick(5000u);
    CuAssertIntEquals(tc, 35000 - 29, (int)calibration_warmup_ticks_get());

    // After 1205 more stopped ticks (total 1206 ticks = 301.5 s): 35000 - 1206*29 = 26.
    for (int i = 0; i < 1205; i++)
    {
        calibration_warmup_tick(5000u);
    }
    CuAssertIntEquals(tc, 26, (int)calibration_warmup_ticks_get());

    // Tick 1207 (301.75 s) saturates cleanly at 0 (no underflow).
    calibration_warmup_tick(5000u);
    CuAssertIntEquals(tc, 0, (int)calibration_warmup_ticks_get());
    calibration_warmup_tick(5000u);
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

    // Even if rider spins past 11.18 m/s while cold, must stay in WARMUP until 35000 ticks.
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

    // Continue pedaling until warmup_ticks >= 35000 -> transitions to ACCEL.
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

    // Verify 3x Page 0x01 Pass response and clean exit.
    calibration_tx_state_t tx;
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, tx.success);
    CuAssertTrue(tc, tx.spindown_ms >= 5000u && tx.spindown_ms <= 6200u);

    uint8_t resp[8];
    calibration_encode_page1_response(&tx, resp);
    CuAssertIntEquals(tc, 0x01, (int)resp[0]);
    CuAssertIntEquals(tc, 0x80, (int)resp[1]);
    CuAssertIntEquals(tc, 0xFF, (int)resp[2]);
    CuAssertIntEquals(tc, 0x5A, (int)resp[3]);
    CuAssertIntEquals(tc, 0xFF, (int)resp[4]);
    CuAssertIntEquals(tc, 0xFF, (int)resp[5]);

    for (int i = 0; i < 3; i++)
    {
        CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
        calibration_on_response_sent();
    }
    CuAssertIntEquals(tc, CAL_STATE_IDLE, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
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

    // Verify Page 0x02 carries TargetSpinDownTime = 1830 ms (0x26, 0x07).
    calibration_tx_state_t tx;
    uint8_t p2[8];
    calibration_tx_state_get(&tx);
    calibration_encode_page2(&tx, p2);
    CuAssertIntEquals(tc, 0x26, (int)p2[6]);
    CuAssertIntEquals(tc, 0x07, (int)p2[7]);

    // Spin below target speed (9.0 m/s): must stay in ACCEL with servo still at 2000.
    for (int i = 0; i < 3; i++)
    {
        step_4hz_const(9.0f, 512u);
    }
    CuAssertIntEquals(tc, CAL_STATE_ACCEL, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);

    // Accelerate to 11.5 m/s -> enters COAST_READY and engages servo 2000 -> 1100 ONLY now.
    for (int i = 0; i < 6 && calibration_state_get() == CAL_STATE_ACCEL; i++)
    {
        step_4hz_const(11.5f, 512u);
    }
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());
    CuAssertIntEquals(tc, 1100, (int)s_held_servo_pos);

    // Sync true drum temp to current model drum temp right before coast onset.
    drum_dt_true = (double)power_drum_delta_t_get();

    // Simulate realistic servo transit: s_servo_moving = true on tick 1 (250 ms), clears on tick 2 (500 ms).
    double v = 11.5;
    s_servo_moving = true;
    step_4hz_coast_ode(&v, 15.5, 0.015728, true, 1.12, &drum_dt_true);
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());

    s_servo_moving = false;
    int ticks = 1;
    while (calibration_state_get() != CAL_STATE_RESPONDING && ticks < 100)
    {
        step_4hz_coast_ode(&v, 15.5, 0.015728, true, 1.12, &drum_dt_true);
        ticks++;
    }

    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    CuAssertIntEquals(tc, 1, (int)s_store_calls);
    CuAssertIntEquals(tc, 1, (int)s_magnet_upd_calls);
    CuAssertIntEquals(tc, (int)MAG_CAL_VERSION, (int)s_profile.ca_mag_factors.version);
    CuAssertIntEquals(tc, 0, (int)s_ctx.resistance_calibration_required);

    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, tx.success);
    CuAssertTrue(tc, tx.spindown_ms >= 1400u && tx.spindown_ms <= 2200u);

    // Fitted k_gap within +/- 2% of 1.12 (gap_offset ~ 120 +/- 22).
    float fitted_kgap = magnet_k_gap();
    CuAssertDblEquals(tc, 1.12, (double)fitted_kgap, 1.12 * 0.02);

    // Complete 3x response TX -> MUST park servo back to 2000 (MAGNET_POSITION_OFF)!
    uint32_t hold_calls_before_exit = s_hold_servo_calls;
    for (int i = 0; i < 3; i++)
    {
        calibration_on_response_sent();
    }
    CuAssertIntEquals(tc, CAL_STATE_IDLE, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    CuAssertTrue(tc, s_hold_servo_calls > hold_calls_before_exit);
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
    for (int i = 0; i < 6; i++) step_4hz_const(11.5f, 512u);
    v = 11.5;
    double dT = 0.0;
    for (int i = 0; i < 100 && calibration_state_get() != CAL_STATE_RESPONDING; i++)
    {
        step_4hz_coast_ode(&v, 15.018, 0.015728, true, 2.40, &dT);
    }
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, !tx.success);
    CuAssertIntEquals(tc, 0, (int)s_store_calls);
    CuAssertIntEquals(tc, 50, (int)s_profile.ca_mag_factors.gap_offset);

    // E. EC-03: Out-of-bounds k_gap < 0.50 (e.g., 0.30) rejected.
    setup_fixture(1000u, 20.0f);
    s_profile.ca_mag_factors.gap_offset = 50;
    calibration_request_start(CAL_MODE_MAG_ON, true);
    for (int i = 0; i < 6; i++) step_4hz_const(11.5f, 512u);
    v = 11.5;
    dT = 0.0;
    for (int i = 0; i < 100 && calibration_state_get() != CAL_STATE_RESPONDING; i++)
    {
        step_4hz_coast_ode(&v, 15.018, 0.015728, true, 0.30, &dT);
    }
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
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
        double f_rr = (v < 6.0 && v > 4.0) ? 30.0 : 12.0; // massive drag spike in band 2 only
        step_4hz_coast_ode(&v, f_rr, 0.015728, false, 1.0, NULL);
    }
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, !tx.success);
    CuAssertIntEquals(tc, 0, (int)s_store_calls);

    // C. Dead-stop (d_ticks == 0) mid-coast in Mag-ON mode -> 15.0 s band timeout & park servo to 2000.
    setup_fixture(1000u, 20.0f);
    calibration_request_start(CAL_MODE_MAG_ON, true);
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    for (int i = 0; i < 6 && calibration_state_get() == CAL_STATE_ACCEL; i++) step_4hz_const(11.5f, 512u);
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());
    CuAssertIntEquals(tc, 1100, (int)s_held_servo_pos);
    v = 11.5;
    double dT = 0.0;
    while (calibration_state_get() != CAL_STATE_COASTING)
    {
        step_4hz_coast_ode(&v, 15.018, 0.015728, true, 1.0, &dT);
    }
    // Rider slams brake to dead stop (0 ticks/step) before reaching 2.0 m/s.
    for (int i = 0; i < 62 && calibration_state_get() == CAL_STATE_COASTING; i++)
    {
        step_4hz_const(0.0f, 512u);
    }
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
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

    // B. WARMUP total timeout: 600 s (2400 ticks @ 4 Hz) while crawling slowly so stopped_ticks resets
    //    but warmup_ticks stays < 35000 (0.5 m/s => ~2.2 ticks/0.25s => ~5200 ticks in 600 s).
    setup_fixture(1000u, 20.0f);
    calibration_request_start(CAL_MODE_MAG_OFF, false);
    for (int i = 0; i < 2410 && calibration_state_get() == CAL_STATE_WARMUP; i++)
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
    // Start 2.5 seconds before 20-bit wrap (0x100000 - 5120 = 0xFEC00) so coastdown straddles 0xFFFFF -> 0x00000.
    setup_fixture(0xFE400u, 20.0f);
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
    CuAssertTrue(tc, tx.spindown_ms >= 5000u && tx.spindown_ms <= 6200u);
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
    for (int i = 0; i < 6; i++) step_4hz_const(11.5f, 512u);
    v = 11.5;
    double dT = 0.0;
    for (int i = 0; i < 100 && calibration_state_get() != CAL_STATE_RESPONDING; i++)
    {
        step_4hz_coast_ode(&v, 15.018, 0.015728, true, 1.25, &dT);
    }
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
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

    // Vector 3: Page 0x02 WARMUP (Mag-OFF)
    const uint8_t v3_exp[8] = { 0x02, 0x80, 0x10, 0x5A, 0xAC, 0x2B, 0x58, 0x16 };
    tx.state = CAL_STATE_WARMUP;
    calibration_encode_page2(&tx, out);
    assert_bytes_equal(tc, v3_exp, out);

    // Vector 4: Page 0x02 ACCEL (Mag-OFF)
    const uint8_t v4_exp[8] = { 0x02, 0x80, 0x60, 0x5A, 0xAC, 0x2B, 0x58, 0x16 };
    tx.state = CAL_STATE_ACCEL;
    calibration_encode_page2(&tx, out);
    assert_bytes_equal(tc, v4_exp, out);

    // Vector 5: Page 0x02 COAST_READY / COASTING (Mag-OFF)
    const uint8_t v5_exp[8] = { 0x02, 0x80, 0xA0, 0x5A, 0xAC, 0x2B, 0x58, 0x16 };
    tx.state = CAL_STATE_COAST_READY;
    calibration_encode_page2(&tx, out);
    assert_bytes_equal(tc, v5_exp, out);
    tx.state = CAL_STATE_COASTING;
    calibration_encode_page2(&tx, out);
    assert_bytes_equal(tc, v5_exp, out);

    // Vector 6: Page 0x01 Response Pass (5720 ms)
    const uint8_t v6_exp[8] = { 0x01, 0x80, 0xFF, 0x5A, 0xFF, 0xFF, 0x58, 0x16 };
    tx.state       = CAL_STATE_RESPONDING;
    tx.success     = true;
    tx.spindown_ms = 5720u;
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

    // Start Mag-ON session (holds 2000 in ACCEL), reach COAST_READY (engages 1100).
    calibration_request_start(CAL_MODE_MAG_ON, true);
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    for (int i = 0; i < 6 && calibration_state_get() == CAL_STATE_ACCEL; i++) step_4hz_const(11.5f, 512u);
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());
    CuAssertIntEquals(tc, 1100, (int)s_held_servo_pos);
    uint32_t holds_before_dup = s_hold_servo_calls;

    // Duplicate start while active is ignored (does not reset state or move servo).
    calibration_request_start(CAL_MODE_MAG_OFF, true);
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());
    CuAssertIntEquals(tc, (int)holds_before_dup, (int)s_hold_servo_calls);
    CuAssertIntEquals(tc, 1100, (int)s_held_servo_pos);

    // Vendor abort during active session enters RESPONDING (Failure).
    calibration_request_abort();
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());

    // After 1 response sent (2 remaining), abort in RESPONDING is a no-op (must NOT reset counter back to 3).
    calibration_on_response_sent();
    calibration_request_abort();
    calibration_on_response_sent();
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    calibration_on_response_sent();
    CuAssertIntEquals(tc, CAL_STATE_IDLE, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    CuAssertIntEquals(tc, 1, (int)s_led_exit_calls);
}

// ---------------------------------------------------------------------------
// 18. v2.1.1: Mag-ON unsettled servo abort (Cases A & B) and late stop-pedaling (Case C)
// ---------------------------------------------------------------------------
static void test_mag_on_unsettled_servo_abort(CuTest* tc)
{
    calibration_tx_state_t tx;

    // Case A: Drop <= 8.0 m/s on tick 1 of COAST_READY (stage_ticks < 2, even with !is_servo_moving)
    //         -> immediate abort, 3x Fail, flash untouched, parks servo back to 2000.
    setup_fixture(1000u, 20.0f);
    s_profile.ca_mag_factors.gap_offset = 77;
    calibration_request_start(CAL_MODE_MAG_ON, true);
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
    for (int i = 0; i < 6 && calibration_state_get() == CAL_STATE_ACCEL; i++)
    {
        step_4hz_const(11.5f, 512u);
    }
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());
    CuAssertIntEquals(tc, 1100, (int)s_held_servo_pos);

    s_servo_moving = false;
    step_4hz_const(7.5f, 512u); // tick 1 (stage_ticks == 1 < 2) <= 8.0 m/s
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, !tx.success);
    CuAssertIntEquals(tc, 0, (int)s_store_calls);
    CuAssertIntEquals(tc, 77, (int)s_profile.ca_mag_factors.gap_offset);
    for (int i = 0; i < 3; i++) calibration_on_response_sent();
    CuAssertIntEquals(tc, CAL_STATE_IDLE, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);

    // Case B: Drop <= 8.0 m/s on tick 3 of COAST_READY (stage_ticks >= 2) while is_servo_moving() == true
    //         -> immediate abort, 3x Fail, flash untouched, parks servo back to 2000.
    setup_fixture(1000u, 20.0f);
    s_profile.ca_mag_factors.gap_offset = 88;
    calibration_request_start(CAL_MODE_MAG_ON, true);
    for (int i = 0; i < 6 && calibration_state_get() == CAL_STATE_ACCEL; i++)
    {
        step_4hz_const(11.5f, 512u);
    }
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());
    CuAssertIntEquals(tc, 1100, (int)s_held_servo_pos);

    s_servo_moving = true;
    step_4hz_const(9.5f, 512u); // tick 1: > 8.0 m/s
    step_4hz_const(9.0f, 512u); // tick 2: > 8.0 m/s
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());
    step_4hz_const(7.5f, 512u); // tick 3: <= 8.0 m/s while still moving
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, !tx.success);
    CuAssertIntEquals(tc, 0, (int)s_store_calls);
    CuAssertIntEquals(tc, 88, (int)s_profile.ca_mag_factors.gap_offset);
    for (int i = 0; i < 3; i++) calibration_on_response_sent();
    CuAssertIntEquals(tc, CAL_STATE_IDLE, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);

    // Case C: Late stop-pedaling (holds 11.5 m/s for 2.0 s after COAST_READY, then coasts)
    //         -> captures all 4 bands cleanly and fits k_gap within +/- 2%.
    setup_fixture(1000u, 20.0f);
    s_profile.ca_rr = 15.5f;
    calibration_request_start(CAL_MODE_MAG_ON, true);
    for (int i = 0; i < 6 && calibration_state_get() == CAL_STATE_ACCEL; i++)
    {
        step_4hz_const(11.5f, 512u);
    }
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());
    CuAssertIntEquals(tc, 1100, (int)s_held_servo_pos);

    // Hold 11.5 m/s for 8 ticks (2.0 s) after servo engages before stopping pedaling.
    for (int i = 0; i < 8; i++)
    {
        step_4hz_const(11.5f, 512u);
    }
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());

    double dT = (double)power_drum_delta_t_get();
    double v = 11.5;
    for (int i = 0; i < 100 && calibration_state_get() != CAL_STATE_RESPONDING; i++)
    {
        step_4hz_coast_ode(&v, 15.5, 0.015728, true, 1.12, &dT);
    }
    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, tx.success);
    CuAssertIntEquals(tc, 1, (int)s_store_calls);
    CuAssertDblEquals(tc, 1.12, (double)magnet_k_gap(), 1.12 * 0.02);
    for (int i = 0; i < 3; i++) calibration_on_response_sent();
    CuAssertIntEquals(tc, CAL_STATE_IDLE, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
}

// ---------------------------------------------------------------------------
// 19. Phase 13A: Mag-ON k_gap calibration with legacy small 17x10 mm magnet
// ---------------------------------------------------------------------------
static void test_mag_on_kgap_small_magnet_e2e(CuTest* tc)
{
    setup_fixture(1000u, 20.0f);
    s_profile.ca_mag_factors.magnet_type = (uint8_t)MAG_TYPE_SMALL_17MM;
    s_profile.ca_mag_factors.v_pk0       = MAG_SMALL_V_PK0_MPS;
    s_profile.ca_rr                      = 15.018f;
    magnet_init(&s_profile.ca_mag_factors);

    CuAssertIntEquals(tc, (int)MAG_TYPE_SMALL_17MM, (int)magnet_type_get());
    CuAssertDblEquals(tc, 308.4, (double)eddy_a_of_x(CALIBRATION_SERVO_MAG_ON), 0.05);

    calibration_request_start(CAL_MODE_MAG_ON, true);
    CuAssertIntEquals(tc, CAL_STATE_ACCEL, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);

    // Page 0x02 must emit small-magnet cold TargetSpinDownTime = 2230 ms (0xB6, 0x08).
    calibration_tx_state_t tx;
    uint8_t p2[8];
    calibration_tx_state_get(&tx);
    calibration_encode_page2(&tx, p2);
    CuAssertIntEquals(tc, 0xB6, (int)p2[6]);
    CuAssertIntEquals(tc, 0x08, (int)p2[7]);

    for (int i = 0; i < 6 && calibration_state_get() == CAL_STATE_ACCEL; i++)
    {
        step_4hz_const(11.5f, 512u);
    }
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());
    CuAssertIntEquals(tc, 1100, (int)s_held_servo_pos);

    double v = 11.5;
    double dT = (double)power_drum_delta_t_get();
    s_servo_moving = true;
    step_4hz_coast_ode(&v, 15.018, 0.015728, true, 1.00, &dT);
    CuAssertIntEquals(tc, CAL_STATE_COAST_READY, (int)calibration_state_get());

    s_servo_moving = false;
    int ticks = 1;
    while (calibration_state_get() != CAL_STATE_RESPONDING && ticks < 100)
    {
        step_4hz_coast_ode(&v, 15.018, 0.015728, true, 1.00, &dT);
        ticks++;
    }

    CuAssertIntEquals(tc, CAL_STATE_RESPONDING, (int)calibration_state_get());
    CuAssertIntEquals(tc, 1, (int)s_store_calls);
    CuAssertIntEquals(tc, 1, (int)s_magnet_upd_calls);
    CuAssertIntEquals(tc, (int)MAG_TYPE_SMALL_17MM, (int)s_profile.ca_mag_factors.magnet_type);

    calibration_tx_state_get(&tx);
    CuAssertTrue(tc, tx.success);
    CuAssertTrue(tc, tx.spindown_ms >= 1900u && tx.spindown_ms <= 2600u);
    CuAssertDblEquals(tc, 1.00, (double)magnet_k_gap(), 0.02);

    for (int i = 0; i < 3; i++) calibration_on_response_sent();
    CuAssertIntEquals(tc, CAL_STATE_IDLE, (int)calibration_state_get());
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_held_servo_pos);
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

    CuSuiteRun(suite);
    CuSuiteSummary(suite, output);
    CuSuiteDetails(suite, output);
    printf("%s\n", output->buffer);

    return (suite->failCount > 0) ? 1 : 0;
}
