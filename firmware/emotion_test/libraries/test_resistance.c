#include <math.h>
#include <string.h>
#include "cutest/CuTest.h"
#include "nrf_error.h"
#include "app_timer.h"
#include "nrf_pwm.h"
#include "speed.h"
#include "ant_bike_power.h"
#include "power.h"
#include "simulation.h"
#include "magnet.h"
#include "resistance.h"

// ---------------------------------------------------------------------------
// Hardware & peripheral stubs for host-side testing of resistance.c
// ---------------------------------------------------------------------------

static app_timer_timeout_handler_t s_timer_cb = NULL;
static uint32_t s_timer_start_count = 0;
static uint32_t s_timer_stop_count = 0;

static uint16_t s_pwm_pos = 0u;
static uint8_t  s_pwm_last_smooth = 0;
static uint32_t s_pwm_set_count = 0;
static bool     s_pwm_moving = false;

static float    s_speed_mps = 9.0f;
static float    s_accel_mps2 = 0.0f;

static float    s_pm_avg_watts = 0.0f;
static uint8_t  s_pm_samples = 0;
static uint32_t s_pm_reset_count = 0;

static bool                 s_pm_window_override = false;
static ant_bp_avg_result_t  s_pm_window_result;
static uint8_t              s_last_bp_req_sec = 0u;

static bool     s_speed_window_override = false;
static bool     s_speed_window_valid = true;
static float    s_speed_window_mps = 9.0f;
static float    s_speed_window_accel = 0.0f;
static float    s_last_speed_req_span_s = 0.0f;
static float    s_last_speed_req_age_s = 0.0f;
static uint32_t s_app_error_count = 0u;

void app_error_handler(uint32_t error_code, uint32_t line_num, const uint8_t * p_file_name)
{
    (void)error_code;
    (void)line_num;
    (void)p_file_name;
    s_app_error_count++;
}

uint32_t app_timer_create(app_timer_id_t * p_timer_id,
                          app_timer_mode_t mode,
                          app_timer_timeout_handler_t timeout_handler)
{
    (void)mode;
    *p_timer_id = 1;
    s_timer_cb = timeout_handler;
    return NRF_SUCCESS;
}

uint32_t app_timer_start(app_timer_id_t timer_id, uint32_t timeout_ticks, void * p_context)
{
    (void)timer_id;
    (void)timeout_ticks;
    (void)p_context;
    s_timer_start_count++;
    return NRF_SUCCESS;
}

uint32_t app_timer_stop(app_timer_id_t timer_id)
{
    (void)timer_id;
    s_timer_stop_count++;
    return NRF_SUCCESS;
}

void pwm_init(uint32_t pwm_pin_output_number)
{
    (void)pwm_pin_output_number;
    s_pwm_pos = 0u;
    s_pwm_last_smooth = 0;
    s_pwm_set_count = 0;
    s_pwm_moving = false;
}

uint32_t pwm_set_servo(uint16_t pulse_width_us, uint8_t smooth_steps)
{
    if (pulse_width_us < PWM_PULSE_MIN || pulse_width_us > PWM_PULSE_MAX)
    {
        return NRF_ERROR_INVALID_PARAM;
    }
    s_pwm_pos = pulse_width_us;
    s_pwm_last_smooth = smooth_steps;
    s_pwm_set_count++;
    return NRF_SUCCESS;
}

uint32_t pwm_stop_servo(void)
{
    s_pwm_moving = false;
    return NRF_SUCCESS;
}

uint16_t pwm_get_servo_position(void)
{
    return s_pwm_pos;
}

bool pwm_is_moving(void)
{
    return s_pwm_moving;
}

float speed_average_mps(uint8_t seconds)
{
    (void)seconds;
    return s_speed_mps;
}

float speed_accel_mps2(uint8_t seconds)
{
    (void)seconds;
    return s_accel_mps2;
}

void speed_filtered_mps(float* p_v_curr, float* p_v_prev, float* p_dt_s)
{
    if (p_v_curr != NULL) *p_v_curr = s_speed_mps;
    if (p_v_prev != NULL) *p_v_prev = s_speed_mps;
    if (p_dt_s != NULL)   *p_dt_s   = 0.25f;
}

float speed_last_dt_s(void)
{
    return 0.25f;
}

bool speed_window_stats(float span_s, float age_s, float* p_avg_mps, float* p_accel_mps2)
{
    s_last_speed_req_span_s = span_s;
    s_last_speed_req_age_s  = age_s;
    if (s_speed_window_override)
    {
        if (!s_speed_window_valid)
        {
            if (p_avg_mps != NULL)    *p_avg_mps    = 0.0f;
            if (p_accel_mps2 != NULL) *p_accel_mps2 = 0.0f;
            return false;
        }
        if (p_avg_mps != NULL)    *p_avg_mps    = s_speed_window_mps;
        if (p_accel_mps2 != NULL) *p_accel_mps2 = s_speed_window_accel;
        return true;
    }
    if (p_avg_mps != NULL)    *p_avg_mps    = s_speed_mps;
    if (p_accel_mps2 != NULL) *p_accel_mps2 = s_accel_mps2;
    return true;
}

bool ant_bp_avg_power_window(uint8_t seconds, ant_bp_avg_result_t* p_result)
{
    s_last_bp_req_sec = seconds;
    if (p_result == NULL)
    {
        return false;
    }
    memset(p_result, 0, sizeof(*p_result));
    if (s_pm_window_override)
    {
        *p_result = s_pm_window_result;
        return p_result->valid;
    }
    if (seconds == 0u || s_pm_samples < 2u)
    {
        return false;
    }
    p_result->avg_watts    = s_pm_avg_watts;
    p_result->span_s       = (float)(s_pm_samples - 1u) * 0.25f;
    p_result->age_s        = 0.0f;
    p_result->sample_count = s_pm_samples;
    p_result->valid        = true;
    return true;
}

float ant_bp_avg_power(uint8_t seconds)
{
    (void)seconds;
    return s_pm_avg_watts;
}

void ant_bp_avg_power_reset(void)
{
    s_pm_reset_count++;
    s_pm_samples = 0;
}

uint8_t ant_bp_avg_power_samples(void)
{
    return s_pm_samples;
}

// ---------------------------------------------------------------------------
// Test fixture helper
// ---------------------------------------------------------------------------

static user_profile_t s_profile;
static irt_context_t  s_ctx;

static void setup_fixture(int16_t servo_offset, bool pm_paired)
{
    memset(&s_profile, 0, sizeof(s_profile));
    memset(&s_ctx, 0, sizeof(s_ctx));

    s_profile.total_weight_kg       = 8200; // 82.00 kg
    s_profile.wheel_size_mm         = 2096;
    s_profile.servo_offset          = servo_offset;
    s_profile.servo_positions.count = 3;
    s_profile.servo_positions.positions[0] = MAGNET_POSITION_OFF;
    s_profile.servo_positions.positions[1] = 1400;
    s_profile.servo_positions.positions[2] = 1000;
    s_profile.ca_drag               = 0.002f;
    s_profile.ca_rr                 = 10.0f;
    s_profile.ca_mag_factors        = magnet_get_default_factors();
    s_profile.power_adjust_seconds  = 3;
    s_profile.power_average_seconds = 3;
    s_profile.servo_smoothing_steps = 4;
    s_profile.min_adjust_speed_mps  = 41; // 4.1 m/s

    s_ctx.fe_state           = FE_IN_USE;
    s_ctx.power_meter_paired = pm_paired;

    s_speed_mps     = 9.0f;
    s_accel_mps2    = 0.0f;
    s_pm_avg_watts  = 0.0f;
    s_pm_samples    = 0;
    s_pm_reset_count = 0;
    s_pm_window_override = false;
    memset(&s_pm_window_result, 0, sizeof(s_pm_window_result));
    s_last_bp_req_sec = 0u;
    s_speed_window_override = false;
    s_speed_window_valid = true;
    s_speed_window_mps = 9.0f;
    s_speed_window_accel = 0.0f;
    s_last_speed_req_span_s = 0.0f;
    s_last_speed_req_age_s = 0.0f;
    s_timer_start_count = 0;
    s_timer_stop_count  = 0;
    s_pwm_moving    = false;
    s_app_error_count = 0u;

    magnet_init(&s_profile.ca_mag_factors);
    power_init(&s_profile);
    resistance_init(0, &s_profile, &s_ctx);
}

static void fire_adjust_timer(void)
{
    if (s_timer_cb != NULL)
    {
        s_timer_cb(NULL);
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

// 1. servo_offset = +351 ERG smoothing bypass:
//    harder (lower user servo_pos) keeps smoothing; easier (higher user servo_pos) sets smooth_steps == 0.
static void test_erg_smoothing_bypass_with_servo_offset(CuTest* tc)
{
    setup_fixture(351, false);
    s_speed_mps = 9.0f;

    // Initial move from OFF to ERG 150 W (harder): keeps smoothing.
    resistance_erg_set(150);
    uint16_t pos_150 = resistance_servo_position();
    CuAssertIntEquals(tc, 4, s_pwm_last_smooth);

    // Move harder to 250 W (servo_pos < pos_150, even though actual_servo_pos = servo_pos + 351 > pos_150!).
    resistance_erg_set(250);
    uint16_t pos_250 = resistance_servo_position();
    CuAssertTrue(tc, pos_250 < pos_150);
    CuAssertIntEquals(tc, 4, s_pwm_last_smooth);

    // Move easier back to 150 W (servo_pos > pos_250): bypasses smoothing (smooth_steps == 0).
    resistance_erg_set(150);
    CuAssertTrue(tc, resistance_servo_position() > pos_250);
    CuAssertIntEquals(tc, 0, s_pwm_last_smooth);
}

// 2. Closed-loop ERG step response with +40 W model bias and 1.5x magnet slope error
//    (150 -> 250 -> 180 W) converging smoothly without oscillation.
static float plant_power(float v, uint16_t user_pos)
{
    return (power_magoff(v) + 40.0f) + 1.5f * magnet_watts(v, user_pos);
}

static void run_closed_loop_steps(CuTest* tc, float target_w, int ticks)
{
    int sign_flips = 0;
    float prev_signed = plant_power(s_speed_mps, resistance_servo_position()) - target_w;

    for (int i = 0; i < ticks; i++)
    {
        // Simulate servo settling, poll resets PM average, then 3s of fresh PM samples arrive.
        s_pwm_moving = false;
        resistance_poll();
        s_pm_samples = 12;
        s_pm_avg_watts = plant_power(s_speed_mps, resistance_servo_position());

        fire_adjust_timer();

        float signed_err = plant_power(s_speed_mps, resistance_servo_position()) - target_w;
        if (i > 0 && ((signed_err > 2.0f && prev_signed < -2.0f) ||
                      (signed_err < -2.0f && prev_signed > 2.0f)))
        {
            sign_flips++;
        }
        prev_signed = signed_err;
    }

    CuAssertDblEquals(tc, target_w, plant_power(s_speed_mps, resistance_servo_position()), 3.0);
    CuAssertTrue(tc, sign_flips <= 1);
}

static void test_erg_closed_loop_step_response(CuTest* tc)
{
    setup_fixture(351, true);
    s_speed_mps = 9.0f;
    s_accel_mps2 = 0.0f;

    resistance_erg_set(150);
    run_closed_loop_steps(tc, 150.0f, 12);

    resistance_erg_set(250);
    run_closed_loop_steps(tc, 250.0f, 12);

    resistance_erg_set(180);
    run_closed_loop_steps(tc, 180.0f, 12);
}

// 3. Acceleration & deceleration inertia rejection (P_pm = P_steady + 11.2*v*a):
//    no resistance drop on accel, no death spiral on decel.
static void test_erg_inertia_rejection_accel_and_decel(CuTest* tc)
{
    setup_fixture(351, true);
    s_speed_mps = 8.0f;
    s_accel_mps2 = 0.0f;

    resistance_erg_set(200);
    s_pwm_moving = false;
    resistance_poll();

    uint16_t pos_steady = resistance_servo_position();
    float p_steady = power_magoff(s_speed_mps) + magnet_watts(s_speed_mps, pos_steady);

    // Steady-state tick: exact model match -> position unchanged.
    s_pm_samples = 12;
    s_pm_avg_watts = p_steady;
    fire_adjust_timer();
    CuAssertIntEquals(tc, pos_steady, resistance_servo_position());

    // Acceleration (+0.5 m/s^2): PM sees extra inertial power 11.2*v*a = +44.8 W.
    s_accel_mps2 = 0.5f;
    s_pm_samples = 12;
    s_pm_avg_watts = p_steady + (11.2f * s_speed_mps * s_accel_mps2);
    fire_adjust_timer();
    CuAssertIntEquals(tc, pos_steady, resistance_servo_position());

    // Hard acceleration (+1.0 m/s^2 > 0.6 threshold): PM update skipped entirely.
    s_accel_mps2 = 1.0f;
    s_pm_samples = 12;
    s_pm_avg_watts = p_steady + 300.0f;
    fire_adjust_timer();
    CuAssertIntEquals(tc, pos_steady, resistance_servo_position());

    // Deceleration (-0.5 m/s^2): PM sees reduced power 11.2*v*a = -44.8 W -> no death spiral.
    s_accel_mps2 = -0.5f;
    s_pm_samples = 12;
    s_pm_avg_watts = p_steady + (11.2f * s_speed_mps * s_accel_mps2);
    fire_adjust_timer();
    CuAssertIntEquals(tc, pos_steady, resistance_servo_position());
}

// 4. Coasting (0 W) rejection: does not poison m_pm_offset_watts.
static void test_erg_coasting_zero_watts_rejection(CuTest* tc)
{
    setup_fixture(351, true);
    s_speed_mps = 9.0f;
    s_accel_mps2 = 0.0f;

    resistance_erg_set(200);
    // Converge with +30 W bias so offset is non-zero.
    for (int i = 0; i < 8; i++)
    {
        s_pwm_moving = false;
        resistance_poll();
        s_pm_samples = 12;
        s_pm_avg_watts = (power_magoff(s_speed_mps) + 30.0f) +
                         magnet_watts(s_speed_mps, resistance_servo_position());
        fire_adjust_timer();
    }
    uint16_t pos_before = resistance_servo_position();

    // Rider coasts at 0 W (and 10 W < MIN_PM_UPDATE_WATTS=20 W) for several ticks.
    for (int i = 0; i < 5; i++)
    {
        s_pm_samples = 12;
        s_pm_avg_watts = (i < 3) ? 0.0f : 10.0f;
        fire_adjust_timer();
    }

    CuAssertIntEquals(tc, pos_before, resistance_servo_position());
}

// 5. Post-ramp power-average reset via resistance_poll() and skipping PM updates while pwm_is_moving().
static void test_post_ramp_reset_and_skip_pm_while_moving(CuTest* tc)
{
    setup_fixture(351, true);
    s_speed_mps = 9.0f;
    s_accel_mps2 = 0.0f;

    // Issue large move (> 25 counts) while servo is moving.
    s_pwm_moving = true;
    resistance_erg_set(200);
    uint16_t pos_after_set = resistance_servo_position();

    // Reset must NOT happen immediately during resistance_position_set().
    CuAssertIntEquals(tc, 0, (int)s_pm_reset_count);

    // Poll while still moving: still no reset.
    resistance_poll();
    CuAssertIntEquals(tc, 0, (int)s_pm_reset_count);

    // Timer fires while still moving with huge fake PM reading: must be skipped.
    s_pm_samples = 12;
    s_pm_avg_watts = 600.0f;
    fire_adjust_timer();
    CuAssertIntEquals(tc, pos_after_set, resistance_servo_position());
    CuAssertIntEquals(tc, 0, (int)s_pm_reset_count);

    // Servo settles -> resistance_poll() triggers exactly one ant_bp_avg_power_reset().
    s_pwm_moving = false;
    resistance_poll();
    CuAssertIntEquals(tc, 1, (int)s_pm_reset_count);

    // Subsequent poll does not reset again.
    resistance_poll();
    CuAssertIntEquals(tc, 1, (int)s_pm_reset_count);
}

// 6. PM disconnect (true -> false) resets m_pm_offset_watts to 0.0f.
static void test_pm_disconnect_resets_offset(CuTest* tc)
{
    setup_fixture(351, false);
    s_speed_mps = 9.0f;
    resistance_erg_set(200);
    uint16_t pos_openloop = resistance_servo_position();

    // Now run with PM paired and +50 W bias so m_pm_offset_watts becomes significantly positive.
    setup_fixture(351, true);
    s_speed_mps = 9.0f;
    resistance_erg_set(200);
    for (int i = 0; i < 10; i++)
    {
        s_pwm_moving = false;
        resistance_poll();
        s_pm_samples = 12;
        s_pm_avg_watts = (power_magoff(s_speed_mps) + 50.0f) +
                         magnet_watts(s_speed_mps, resistance_servo_position());
        fire_adjust_timer();
    }
    uint16_t pos_biased = resistance_servo_position();
    CuAssertTrue(tc, pos_biased > pos_openloop + 20);

    // Disconnect PM -> next adjust must reset m_pm_offset_watts to 0.0f and return to open-loop position.
    s_ctx.power_meter_paired = false;
    fire_adjust_timer();
    CuAssertIntEquals(tc, pos_openloop, resistance_servo_position());

    // Reconnect PM with no samples yet: offset must remain 0.0f.
    s_ctx.power_meter_paired = true;
    s_pm_samples = 0;
    fire_adjust_timer();
    CuAssertIntEquals(tc, pos_openloop, resistance_servo_position());
}

// 7. SIM mode with PM paired converges smoothly without corrupting m_pm_offset_watts
//    on immediate grade changes (allow_pm_update == false).
static void test_sim_mode_pm_convergence_and_grade_change(CuTest* tc)
{
    setup_fixture(351, true);
    s_speed_mps = 9.0f;
    s_accel_mps2 = 0.0f;

    // Enter SIM mode with extreme bogus PM reading: allow_pm_update is false so offset stays 0.
    s_pm_samples = 12;
    s_pm_avg_watts = 900.0f;
    resistance_grade_set(0.02f);

    float expected_sim_2pct = simulation_watts(s_speed_mps, s_profile.total_weight_kg, resistance_state_get());
    target_power_e t;
    uint16_t expected_openloop_pos = magnet_position(s_speed_mps, expected_sim_2pct - power_magoff(s_speed_mps), &t);
    CuAssertIntEquals(tc, expected_openloop_pos, resistance_servo_position());

    // Converge in SIM mode at 2% grade with +35 W model bias.
    for (int i = 0; i < 12; i++)
    {
        s_pwm_moving = false;
        resistance_poll();
        s_pm_samples = 12;
        s_pm_avg_watts = (power_magoff(s_speed_mps) + 35.0f) +
                         magnet_watts(s_speed_mps, resistance_servo_position());
        fire_adjust_timer();
    }
    float actual_2pct = (power_magoff(s_speed_mps) + 35.0f) +
                        magnet_watts(s_speed_mps, resistance_servo_position());
    CuAssertDblEquals(tc, expected_sim_2pct, actual_2pct, 3.0);

    // Grade change to 3% (~432 W, within Eddy v2 magnet physical range at 9 m/s): converges smoothly.
    resistance_grade_set(0.03f);
    float expected_sim_3pct = simulation_watts(s_speed_mps, s_profile.total_weight_kg, resistance_state_get());
    for (int i = 0; i < 12; i++)
    {
        s_pwm_moving = false;
        resistance_poll();
        s_pm_samples = 12;
        s_pm_avg_watts = (power_magoff(s_speed_mps) + 35.0f) +
                         magnet_watts(s_speed_mps, resistance_servo_position());
        fire_adjust_timer();
    }
    float actual_3pct = (power_magoff(s_speed_mps) + 35.0f) +
                        magnet_watts(s_speed_mps, resistance_servo_position());
    CuAssertDblEquals(tc, expected_sim_3pct, actual_3pct, 3.0);

    // Immediate grade change (power_adjust_seconds == 0) with bogus PM reading must NOT corrupt offset.
    s_profile.power_adjust_seconds = 0;
    s_pm_samples = 12;
    s_pm_avg_watts = 1500.0f;
    resistance_grade_set(0.025f);
    float expected_sim_25pct = simulation_watts(s_speed_mps, s_profile.total_weight_kg, resistance_state_get());
    float actual_25pct = (power_magoff(s_speed_mps) + 35.0f) +
                         magnet_watts(s_speed_mps, resistance_servo_position());
    CuAssertDblEquals(tc, expected_sim_25pct, actual_25pct, 3.0);
}

// 8. Closed-loop ERG with non-zero gap_offset (+200 and -200) converges accurately without bias.
static void test_erg_closed_loop_with_gap_offset(CuTest* tc)
{
    const int16_t offsets[] = { 200, -200 };
    for (unsigned k = 0; k < sizeof(offsets) / sizeof(offsets[0]); k++)
    {
        setup_fixture(351, true);
        s_profile.ca_mag_factors.gap_offset = offsets[k];
        magnet_init(&s_profile.ca_mag_factors);
        s_speed_mps = 9.0f;
        s_accel_mps2 = 0.0f;

        resistance_erg_set(220);
        for (int i = 0; i < 12; i++)
        {
            s_pwm_moving = false;
            resistance_poll();
            s_pm_samples = 12;
            s_pm_avg_watts = (power_magoff(s_speed_mps) + 30.0f) +
                             magnet_watts(s_speed_mps, resistance_servo_position());
            fire_adjust_timer();
        }
        float actual_w = (power_magoff(s_speed_mps) + 30.0f) +
                         magnet_watts(s_speed_mps, resistance_servo_position());
        CuAssertDblEquals(tc, 220.0, actual_w, 3.0);
    }
}

// 9. Rapid speed drop below min_adjust_speed_mps parks magnet at min resistance,
//    and recovery uses DEFAULT_SMOOTHING_STEPS (verifying prev_limit fix).
static void test_speed_drop_parks_and_recovery_uses_default_smoothing(CuTest* tc)
{
    setup_fixture(351, false);
    // Use a distinct servo_smoothing_steps != DEFAULT_SMOOTHING_STEPS (4).
    s_profile.servo_smoothing_steps = 10;
    s_speed_mps = 9.0f;

    resistance_erg_set(200);
    CuAssertIntEquals(tc, 10, s_pwm_last_smooth);
    CuAssertIntEquals(tc, TARGET_AT_POWER, resistance_state_get()->power_limit);

    // Drop speed below min_adjust_speed_mps (4.1 m/s).
    s_speed_mps = 3.5f;
    fire_adjust_timer();
    CuAssertIntEquals(tc, MAGNET_POSITION_MIN_RESISTANCE, resistance_servo_position());
    CuAssertIntEquals(tc, 0, s_pwm_last_smooth);
    CuAssertIntEquals(tc, TARGET_SPEED_TOO_LOW, resistance_state_get()->power_limit);

    // Recover speed to 9.0 m/s: must use DEFAULT_SMOOTHING_STEPS (4), not 10!
    s_speed_mps = 9.0f;
    fire_adjust_timer();
    CuAssertIntEquals(tc, DEFAULT_SMOOTHING_STEPS, s_pwm_last_smooth);
    CuAssertIntEquals(tc, TARGET_AT_POWER, resistance_state_get()->power_limit);
    CuAssertTrue(tc, resistance_servo_position() < MAGNET_POSITION_MIN_RESISTANCE);

    // Subsequent harder move returns to configured servo_smoothing_steps (10).
    resistance_erg_set(260);
    CuAssertIntEquals(tc, 10, s_pwm_last_smooth);
}

// 10. m_pm_offset_watts stays bounded in [-200, +200] and magoff_watts >= 0.0f
//     under extreme biased PM readings.
static void test_pm_offset_clamping_and_non_negative_magoff(CuTest* tc)
{
    // A. Extreme high PM -> offset clamps at +200 W.
    setup_fixture(351, true);
    s_speed_mps = 9.0f;
    float base_9 = power_magoff(s_speed_mps); // ~91.46 W
    uint16_t erg_hi = (uint16_t)(base_9 + 200.0f + 60.0f);
    resistance_erg_set(erg_hi);
    for (int i = 0; i < 25; i++)
    {
        s_pwm_moving = false;
        resistance_poll();
        s_pm_samples = 12;
        s_pm_avg_watts = 2000.0f;
        fire_adjust_timer();
    }
    // If offset clamped at +200 W, magoff_watts = base_9 + 200, so magnet provides ~60 W.
    CuAssertDblEquals(tc, 60.0, magnet_watts(s_speed_mps, resistance_servo_position()), 3.0);

    // B. Extreme low PM when power_magoff < 200 W -> magoff_watts clamps at 0.0f (never negative).
    setup_fixture(351, true);
    s_speed_mps = 9.0f;
    resistance_erg_set(150);
    for (int i = 0; i < 25; i++)
    {
        s_pwm_moving = false;
        resistance_poll();
        s_pm_samples = 12;
        s_pm_avg_watts = 25.0f; // >= MIN_PM_UPDATE_WATTS (20 W)
        fire_adjust_timer();
    }
    // Since magoff_watts >= 0.0f, magnet_position receives at most erg_watts (150 W).
    CuAssertDblEquals(tc, 150.0, magnet_watts(s_speed_mps, resistance_servo_position()), 3.0);

    // C. Extreme low PM when power_magoff > 200 W -> offset clamps at -200 W.
    setup_fixture(351, true);
    s_profile.ca_rr = 20.0f;
    s_speed_mps = 14.0f;
    float base_14 = power_magoff(s_speed_mps); // ~285.49 W > 200 W
    resistance_erg_set(200);
    for (int i = 0; i < 25; i++)
    {
        s_pwm_moving = false;
        resistance_poll();
        s_pm_samples = 12;
        s_pm_avg_watts = 25.0f;
        fire_adjust_timer();
    }
    // Offset clamped at -200 W -> magoff_watts = base_14 - 200 (~85.49 W), so magnet provides ~114.5 W.
    float expected_mag = 200.0f - (base_14 - 200.0f);
    CuAssertDblEquals(tc, expected_mag, magnet_watts(s_speed_mps, resistance_servo_position()), 4.0);
}

// 11. SIM mode speed drop below min_adjust_speed_mps parks at min resistance (1600)
//     and sets TARGET_SPEED_TOO_LOW; recovery re-engages magnet resistance.
static void test_sim_speed_drop_parks_at_min_resistance(CuTest* tc)
{
    setup_fixture(351, false);
    s_speed_mps = 9.0f;

    resistance_grade_set(0.03f);
    CuAssertTrue(tc, resistance_servo_position() < MAGNET_POSITION_MIN_RESISTANCE);
    CuAssertIntEquals(tc, TARGET_AT_POWER, resistance_state_get()->power_limit);

    // Speed drops below min_adjust_speed_mps (4.1 m/s).
    s_speed_mps = 3.5f;
    fire_adjust_timer();
    CuAssertIntEquals(tc, MAGNET_POSITION_MIN_RESISTANCE, resistance_servo_position());
    CuAssertIntEquals(tc, 0, s_pwm_last_smooth);
    CuAssertIntEquals(tc, TARGET_SPEED_TOO_LOW, resistance_state_get()->power_limit);

    // Speed recovers to 9.0 m/s -> magnet re-engages.
    s_speed_mps = 9.0f;
    fire_adjust_timer();
    CuAssertTrue(tc, resistance_servo_position() < MAGNET_POSITION_MIN_RESISTANCE);
    CuAssertIntEquals(tc, TARGET_AT_POWER, resistance_state_get()->power_limit);
}

// 12. ERG adjust_pct (+10% via resistance_step) applies while PM closed-loop adjustment is active.
static void test_erg_adjust_pct_with_pm_active(CuTest* tc)
{
    setup_fixture(351, true);
    s_speed_mps = 9.0f;
    s_accel_mps2 = 0.0f;

    resistance_erg_set(200);
    CuAssertIntEquals(tc, 200, resistance_state_get()->erg_watts);

    // Step +10% (major increment) -> adjust_pct = 110 -> target = 220 W.
    CuAssertIntEquals(tc, NRF_SUCCESS, (int)resistance_step(true, false));
    CuAssertIntEquals(tc, 110, resistance_state_get()->adjust_pct);
    CuAssertIntEquals(tc, 220, resistance_state_get()->erg_watts);

    // Run closed-loop PM ticks with +25 W model bias; must converge to 220 W (not 200 W).
    for (int i = 0; i < 12; i++)
    {
        s_pwm_moving = false;
        resistance_poll();
        s_pm_samples = 12;
        s_pm_avg_watts = (power_magoff(s_speed_mps) + 25.0f) +
                         magnet_watts(s_speed_mps, resistance_servo_position());
        fire_adjust_timer();
    }
    float actual_w = (power_magoff(s_speed_mps) + 25.0f) +
                     magnet_watts(s_speed_mps, resistance_servo_position());
    CuAssertIntEquals(tc, 220, resistance_state_get()->erg_watts);
    CuAssertDblEquals(tc, 220.0, actual_w, 3.0);
}

// 13. 1.25 Hz PM readiness at 1.6 s span (only 3 samples, previously blocked by MIN_PM_AVG_SAMPLES=5).
static void test_pm_1_25hz_readiness_at_1_6s(CuTest* tc)
{
    setup_fixture(351, true);
    s_speed_mps = 9.0f;
    s_accel_mps2 = 0.0f;

    resistance_erg_set(200);
    s_pwm_moving = false;
    resistance_poll();
    uint16_t pos_openloop = resistance_servo_position();

    // Provide a 1.25 Hz window with only 3 samples spanning 1.60 s and age 0.25 s, +45 W biased PM.
    s_pm_window_override = true;
    s_pm_window_result.avg_watts    = (power_magoff(s_speed_mps) + 45.0f) +
                                      magnet_watts(s_speed_mps, pos_openloop);
    s_pm_window_result.span_s       = 1.60f;
    s_pm_window_result.age_s        = 0.25f;
    s_pm_window_result.sample_count = 3u;
    s_pm_window_result.valid        = true;

    fire_adjust_timer();

    // Must accept the 3-sample 1.6 s window and reduce magnet resistance (higher servo position).
    CuAssertTrue(tc, resistance_servo_position() > pos_openloop + 5);
    CuAssertDblEquals(tc, 1.60, s_last_speed_req_span_s, 1e-4);
    CuAssertDblEquals(tc, 0.25, s_last_speed_req_age_s, 1e-4);
}

// 14. PM window with span_s < MIN_PM_AVG_SPAN_S (1.0 s) is rejected even with >= 5 samples.
static void test_pm_rejects_span_below_1_0s(CuTest* tc)
{
    setup_fixture(351, true);
    s_speed_mps = 9.0f;
    s_accel_mps2 = 0.0f;

    resistance_erg_set(200);
    s_pwm_moving = false;
    resistance_poll();
    uint16_t pos_openloop = resistance_servo_position();

    s_pm_window_override = true;
    s_pm_window_result.avg_watts    = 600.0f; // huge bogus power
    s_pm_window_result.span_s       = 0.80f;  // < 1.0 s
    s_pm_window_result.age_s        = 0.0f;
    s_pm_window_result.sample_count = 5u;
    s_pm_window_result.valid        = true;

    fire_adjust_timer();

    // Must ignore the <1.0 s window completely.
    CuAssertIntEquals(tc, pos_openloop, resistance_servo_position());
}

// 15. Stale PM window (ant_bp_avg_power_window returns false) is rejected.
static void test_pm_rejects_stale_window(CuTest* tc)
{
    setup_fixture(351, true);
    s_speed_mps = 9.0f;
    s_accel_mps2 = 0.0f;

    resistance_erg_set(200);
    s_pwm_moving = false;
    resistance_poll();
    uint16_t pos_openloop = resistance_servo_position();

    s_pm_window_override = true;
    s_pm_window_result.avg_watts    = 700.0f;
    s_pm_window_result.span_s       = 2.40f;
    s_pm_window_result.age_s        = 2.50f;
    s_pm_window_result.sample_count = 8u;
    s_pm_window_result.valid        = false; // stale -> ant_bp_avg_power_window returns false

    fire_adjust_timer();

    CuAssertIntEquals(tc, pos_openloop, resistance_servo_position());
}

// 16. Matched-window speed & acceleration used for inertia compensation and accel gate.
static void test_pm_matched_window_speed_and_accel(CuTest* tc)
{
    setup_fixture(351, true);
    s_speed_mps = 9.0f;
    s_accel_mps2 = 0.0f;

    resistance_erg_set(200);
    s_pwm_moving = false;
    resistance_poll();
    uint16_t pos_steady = resistance_servo_position();

    // Matched window reports v = 8.5 m/s, a = +0.5 m/s^2 (within 0.6 gate),
    // and PM reports exact steady + inertial power at v = 8.5 m/s -> servo stays steady!
    float matched_v = 8.5f;
    float matched_a = 0.5f;
    float p_matched_steady = power_magoff(matched_v) + magnet_watts(matched_v, pos_steady);

    s_pm_window_override = true;
    s_pm_window_result.avg_watts    = p_matched_steady + (ROLLER_INERTIA_KG * matched_v * matched_a);
    s_pm_window_result.span_s       = 2.40f;
    s_pm_window_result.age_s        = 0.50f;
    s_pm_window_result.sample_count = 4u;
    s_pm_window_result.valid        = true;

    s_speed_window_override = true;
    s_speed_window_valid    = true;
    s_speed_window_mps      = matched_v;
    s_speed_window_accel    = matched_a;

    // Set erg target to p_matched_steady so zero steady error -> servo stays put.
    resistance_state_get()->erg_watts = (int16_t)(p_matched_steady + 0.5f);
    fire_adjust_timer();
    CuAssertIntEquals(tc, pos_steady, resistance_servo_position());
    CuAssertDblEquals(tc, 2.40, s_last_speed_req_span_s, 1e-4);
    CuAssertDblEquals(tc, 0.50, s_last_speed_req_age_s, 1e-4);

    // Matched window accel exceeds 0.6 m/s^2 -> update gated off even though instant s_accel_mps2 == 0.
    // Set s_speed_mps == matched_v so open-loop fallback holds pos_steady; bogus 600 W PM must be ignored.
    s_speed_mps = matched_v;
    s_speed_window_accel = 0.85f;
    s_pm_window_result.avg_watts = 600.0f;
    fire_adjust_timer();
    CuAssertIntEquals(tc, pos_steady, resistance_servo_position());
}

// 17. INV-09: resistance_calibration_hold() stops ERG/SIM timer, sets STANDARD level 0,
//     clears m_servo_ramping, and directly moves servo to 2000 or 1100 without smoothing.
static void test_resistance_calibration_hold(CuTest* tc)
{
    setup_fixture(0, true);
    s_speed_mps = 9.0f;

    // Enter ERG mode so m_adjust_timer_id is running and servo is engaged.
    resistance_erg_set(220);
    CuAssertIntEquals(tc, RESISTANCE_SET_ERG, resistance_state_get()->mode);
    CuAssertTrue(tc, s_timer_start_count > 0);

    uint32_t stops_before = s_timer_stop_count;

    // Hold at Mag-ON calibration position (1100): stops timer, switches to STANDARD level 0, moves directly.
    resistance_calibration_hold(1100u);
    CuAssertTrue(tc, s_timer_stop_count > stops_before);
    CuAssertIntEquals(tc, RESISTANCE_SET_STANDARD, resistance_state_get()->mode);
    CuAssertIntEquals(tc, 0, resistance_state_get()->level);
    CuAssertIntEquals(tc, 1100, (int)s_pwm_pos);
    CuAssertIntEquals(tc, 0, (int)s_pwm_last_smooth);

    // Hold at Mag-OFF calibration position (2000): stops timer and parks directly at 2000.
    stops_before = s_timer_stop_count;
    resistance_calibration_hold(MAGNET_POSITION_OFF);
    CuAssertTrue(tc, s_timer_stop_count > stops_before);
    CuAssertIntEquals(tc, RESISTANCE_SET_STANDARD, resistance_state_get()->mode);
    CuAssertIntEquals(tc, 0, resistance_state_get()->level);
    CuAssertIntEquals(tc, MAGNET_POSITION_OFF, (int)s_pwm_pos);
    CuAssertIntEquals(tc, 0, (int)s_pwm_last_smooth);

    // Confirm m_servo_ramping was cleared: resistance_poll() does not trigger a PM reset.
    s_pwm_moving = false;
    uint32_t resets_before = s_pm_reset_count;
    resistance_poll();
    CuAssertIntEquals(tc, (int)resets_before, (int)s_pm_reset_count);
}

// 18. ERG adjust_pct rounds to nearest watt (+0.5f) instead of truncating.
static void test_erg_adjust_pct_rounding(CuTest* tc)
{
    // Case A: 175 W, +10% (major step) -> 192.5 rounds to 193 W (192 on 2.1.2).
    setup_fixture(0, false);
    resistance_erg_set(175);
    CuAssertIntEquals(tc, NRF_SUCCESS, (int)resistance_step(true, false));
    CuAssertIntEquals(tc, 110, resistance_state_get()->adjust_pct);
    CuAssertIntEquals(tc, 193, resistance_state_get()->erg_watts);

    // Case B: 200 W, +5% (5x minor step) -> float32 209.999985 rounds to 210 W (209 on 2.1.2).
    setup_fixture(0, false);
    resistance_erg_set(200);
    for (int i = 0; i < 5; i++)
    {
        CuAssertIntEquals(tc, NRF_SUCCESS, (int)resistance_step(true, true));
    }
    CuAssertIntEquals(tc, 105, resistance_state_get()->adjust_pct);
    CuAssertIntEquals(tc, 210, resistance_state_get()->erg_watts);

    // Case C: 150 W, -5% (5x minor step) -> 142.5 rounds to 143 W (142 on 2.1.2).
    setup_fixture(0, false);
    resistance_erg_set(150);
    for (int i = 0; i < 5; i++)
    {
        CuAssertIntEquals(tc, NRF_SUCCESS, (int)resistance_step(false, true));
    }
    CuAssertIntEquals(tc, 95, resistance_state_get()->adjust_pct);
    CuAssertIntEquals(tc, 143, resistance_state_get()->erg_watts);
}

// 19. Negative servo_offset (-50): normal moves, round-trip readback, and Option A fixed park at 2000.
static void test_negative_servo_offset_normal_and_park(CuTest* tc)
{
    setup_fixture(-50, false);
    CuAssertIntEquals(tc, (int)MAGNET_POSITION_OFF, (int)s_pwm_pos);
    CuAssertIntEquals(tc, (int)MAGNET_POSITION_OFF, (int)resistance_servo_position());

    resistance_position_set(1600u, 0u);
    CuAssertIntEquals(tc, 1550, (int)s_pwm_pos);
    CuAssertIntEquals(tc, 1600, (int)resistance_servo_position());

    resistance_position_set(1100u, 0u);
    CuAssertIntEquals(tc, 1050, (int)s_pwm_pos);
    CuAssertIntEquals(tc, 1100, (int)resistance_servo_position());

    resistance_position_set(800u, 0u);
    CuAssertIntEquals(tc, 750, (int)s_pwm_pos);
    CuAssertIntEquals(tc, 800, (int)resistance_servo_position());

    // Returning to park (2000) stays pinned at physical 2000 (not 1950).
    resistance_position_set(MAGNET_POSITION_OFF, 0u);
    CuAssertIntEquals(tc, (int)MAGNET_POSITION_OFF, (int)s_pwm_pos);
    CuAssertIntEquals(tc, (int)MAGNET_POSITION_OFF, (int)resistance_servo_position());
    CuAssertIntEquals(tc, 0, (int)s_app_error_count);
}

// 20. Negative servo_offset (-150): clamps PWM at 699 us and back-calculates logical servo_pos
//     so repeated requests at 800 do not oscillate or re-trigger m_servo_ramping.
static void test_negative_servo_offset_pwm_clamp_no_oscillation(CuTest* tc)
{
    setup_fixture(-150, true);
    CuAssertIntEquals(tc, (int)MAGNET_POSITION_OFF, (int)s_pwm_pos);

    resistance_position_set(1100u, 0u);
    CuAssertIntEquals(tc, 950, (int)s_pwm_pos);
    CuAssertIntEquals(tc, 1100, (int)resistance_servo_position());

    resistance_position_set(800u, 0u);
    CuAssertIntEquals(tc, (int)PWM_PULSE_MIN, (int)s_pwm_pos);
    CuAssertIntEquals(tc, 849, (int)resistance_servo_position());
    CuAssertIntEquals(tc, 0, (int)s_app_error_count);

    // Drain post-ramp PM average reset once.
    s_pwm_moving = false;
    resistance_poll();
    uint32_t resets_after_settle = s_pm_reset_count;
    uint32_t sets_after_clamp = s_pwm_set_count;

    // Repeated commands to 800 must NOT re-issue PWM commands or re-arm m_servo_ramping.
    resistance_position_set(800u, 0u);
    resistance_position_set(800u, 4u);
    CuAssertIntEquals(tc, (int)sets_after_clamp, (int)s_pwm_set_count);
    CuAssertIntEquals(tc, (int)PWM_PULSE_MIN, (int)s_pwm_pos);
    CuAssertIntEquals(tc, 849, (int)resistance_servo_position());

    resistance_poll();
    CuAssertIntEquals(tc, (int)resets_after_settle, (int)s_pm_reset_count);
    CuAssertIntEquals(tc, 0, (int)s_app_error_count);
}

// 21. Negative servo_offset (-150): ERG smoothing bypass still applies only when easing resistance.
static void test_negative_servo_offset_erg_smoothing_bypass(CuTest* tc)
{
    setup_fixture(-150, false);
    s_speed_mps = 9.0f;

    resistance_erg_set(150);
    uint16_t pos_150 = resistance_servo_position();
    CuAssertIntEquals(tc, 4, (int)s_pwm_last_smooth);

    resistance_erg_set(250);
    uint16_t pos_250 = resistance_servo_position();
    CuAssertTrue(tc, pos_250 < pos_150);
    CuAssertIntEquals(tc, 4, (int)s_pwm_last_smooth);

    resistance_erg_set(150);
    CuAssertTrue(tc, resistance_servo_position() > pos_250);
    CuAssertIntEquals(tc, 0, (int)s_pwm_last_smooth);
    CuAssertIntEquals(tc, 0, (int)s_app_error_count);
}

// 22. Extreme negative servo_offset (-900): int32_t math prevents uint16_t underflow and clamps at 699 us.
static void test_extreme_negative_servo_offset_no_underflow(CuTest* tc)
{
    setup_fixture(-900, false);

    resistance_position_set(800u, 0u);
    CuAssertIntEquals(tc, (int)PWM_PULSE_MIN, (int)s_pwm_pos);
    CuAssertIntEquals(tc, 1599, (int)resistance_servo_position());
    CuAssertIntEquals(tc, 0, (int)s_app_error_count);

    uint32_t sets_after_clamp = s_pwm_set_count;
    resistance_position_set(800u, 0u);
    CuAssertIntEquals(tc, (int)sets_after_clamp, (int)s_pwm_set_count);
    CuAssertIntEquals(tc, 0, (int)s_app_error_count);
}

// 23. resistance_servo_position() clamps readback to [0, MAGNET_POSITION_OFF].
static void test_resistance_servo_position_clamping(CuTest* tc)
{
    setup_fixture(-100, false);
    s_pwm_pos = 1950u; // 1950 - (-100) = 2050 -> clamps to 2000
    CuAssertIntEquals(tc, (int)MAGNET_POSITION_OFF, (int)resistance_servo_position());

    setup_fixture(800, false);
    s_pwm_pos = 700u; // 700 - 800 = -100 -> clamps to 0 (no uint16_t underflow)
    CuAssertIntEquals(tc, 0, (int)resistance_servo_position());

    setup_fixture(-150, false);
    s_pwm_pos = MAGNET_POSITION_OFF;
    CuAssertIntEquals(tc, (int)MAGNET_POSITION_OFF, (int)resistance_servo_position());

    s_pwm_pos = 0u;
    CuAssertIntEquals(tc, (int)MAGNET_POSITION_OFF, (int)resistance_servo_position());
}

// 24. Cold-boot resistance_init() always issues an unsmoothed PWM park command at level 0
//     across zero, positive, and negative servo_offset values, without arming m_servo_ramping.
static void test_boot_parks_servo_at_level0_default_and_offsets(CuTest* tc)
{
    const int16_t offsets[] = { 0, 351, -150 };
    for (unsigned i = 0; i < sizeof(offsets) / sizeof(offsets[0]); i++)
    {
        setup_fixture(offsets[i], true);

        CuAssertIntEquals(tc, 1, (int)s_pwm_set_count);
        CuAssertIntEquals(tc, (int)MAGNET_POSITION_OFF, (int)s_pwm_pos);
        CuAssertIntEquals(tc, 0, (int)s_pwm_last_smooth);
        CuAssertIntEquals(tc, (int)MAGNET_POSITION_OFF, (int)resistance_servo_position());
        CuAssertIntEquals(tc, 0, (int)s_app_error_count);

        s_pwm_moving = false;
        resistance_poll();
        CuAssertIntEquals(tc, 0, (int)s_pm_reset_count);

        // Repeated level-0 / park requests after initialization must be no-ops.
        resistance_level_set(0);
        resistance_position_set(MAGNET_POSITION_OFF, 0u);
        CuAssertIntEquals(tc, 1, (int)s_pwm_set_count);
        CuAssertIntEquals(tc, (int)MAGNET_POSITION_OFF, (int)s_pwm_pos);
        CuAssertIntEquals(tc, 0, (int)s_app_error_count);
    }
}

// 25. Cold-boot resistance_init() with custom level-0 positions applies servo_offset and
//     PWM_PULSE_MIN clamping cleanly without arming m_servo_ramping.
static void test_boot_parks_servo_custom_level0_and_clamping(CuTest* tc)
{
    // Case A: positions[0] = 1600, servo_offset = +351 -> physical 1951, logical 1600.
    setup_fixture(351, true);
    s_profile.servo_positions.positions[0] = 1600u;
    s_pm_reset_count = 0;
    s_app_error_count = 0u;
    resistance_init(0, &s_profile, &s_ctx);

    CuAssertIntEquals(tc, 1, (int)s_pwm_set_count);
    CuAssertIntEquals(tc, 1951, (int)s_pwm_pos);
    CuAssertIntEquals(tc, 0, (int)s_pwm_last_smooth);
    CuAssertIntEquals(tc, 1600, (int)resistance_servo_position());
    CuAssertIntEquals(tc, 0, (int)s_app_error_count);

    s_pwm_moving = false;
    resistance_poll();
    CuAssertIntEquals(tc, 0, (int)s_pm_reset_count);

    // Case B: positions[0] = 800, servo_offset = -150 -> clamps to PWM_PULSE_MIN (699), logical 849.
    setup_fixture(-150, true);
    s_profile.servo_positions.positions[0] = 800u;
    s_pm_reset_count = 0;
    s_app_error_count = 0u;
    resistance_init(0, &s_profile, &s_ctx);

    CuAssertIntEquals(tc, 1, (int)s_pwm_set_count);
    CuAssertIntEquals(tc, (int)PWM_PULSE_MIN, (int)s_pwm_pos);
    CuAssertIntEquals(tc, 0, (int)s_pwm_last_smooth);
    CuAssertIntEquals(tc, 849, (int)resistance_servo_position());
    CuAssertIntEquals(tc, 0, (int)s_app_error_count);

    s_pwm_moving = false;
    resistance_poll();
    CuAssertIntEquals(tc, 0, (int)s_pm_reset_count);

    // Repeated level-0 set stays a no-op after clamping back-calculation.
    resistance_level_set(0);
    CuAssertIntEquals(tc, 1, (int)s_pwm_set_count);
}

// 26. When PWM is uninitialized (pwm_get_servo_position() == 0), resistance_position_set()
//     bypasses MIN_THRESHOLD_MOVE, forces smooth_steps = 0, and does not arm m_servo_ramping;
//     subsequent moves restore smoothing and m_servo_ramping.
static void test_uninitialized_position_set_forces_unsmoothed_move_and_ignores_threshold(CuTest* tc)
{
    setup_fixture(0, true);

    // Simulate uninitialized PWM state (s_pwm_pos == 0) and request a position within
    // MIN_THRESHOLD_MOVE (2) of MAGNET_POSITION_OFF (2000) with smoothing enabled.
    pwm_init(0);
    s_pm_reset_count = 0;
    s_app_error_count = 0u;
    resistance_position_set(1999u, 4u);

    CuAssertIntEquals(tc, 1, (int)s_pwm_set_count);
    CuAssertIntEquals(tc, 1999, (int)s_pwm_pos);
    CuAssertIntEquals(tc, 0, (int)s_pwm_last_smooth);
    CuAssertIntEquals(tc, 0, (int)s_app_error_count);

    s_pwm_moving = false;
    resistance_poll();
    CuAssertIntEquals(tc, 0, (int)s_pm_reset_count);

    // Reset to uninitialized PWM state and request a large move (> 25 counts) with smoothing.
    pwm_init(0);
    s_pm_reset_count = 0;
    s_app_error_count = 0u;
    resistance_position_set(1400u, 4u);

    CuAssertIntEquals(tc, 1, (int)s_pwm_set_count);
    CuAssertIntEquals(tc, 1400, (int)s_pwm_pos);
    CuAssertIntEquals(tc, 0, (int)s_pwm_last_smooth);
    CuAssertIntEquals(tc, 0, (int)s_app_error_count);

    s_pwm_moving = false;
    resistance_poll();
    CuAssertIntEquals(tc, 0, (int)s_pm_reset_count);

    // Normal initialized move restores smoothing and arms m_servo_ramping.
    resistance_position_set(1200u, 4u);
    CuAssertIntEquals(tc, 2, (int)s_pwm_set_count);
    CuAssertIntEquals(tc, 1200, (int)s_pwm_pos);
    CuAssertIntEquals(tc, 4, (int)s_pwm_last_smooth);
    CuAssertIntEquals(tc, 0, (int)s_app_error_count);

    s_pwm_moving = false;
    resistance_poll();
    CuAssertIntEquals(tc, 1, (int)s_pm_reset_count);
}

// 27. resistance_pct_set() clamps <= 0.0f and NaN -> MAGNET_POSITION_OFF (2000),
//     >= 1.0f -> MAGNET_POSITION_MAX_RESISTANCE (800), and maps (0, 1) linearly.
static void test_resistance_pct_set_clamping(CuTest* tc)
{
    setup_fixture(0, false);

    resistance_pct_set(0.5f);
    CuAssertIntEquals(tc, RESISTANCE_SET_PERCENT, resistance_state_get()->mode);
    CuAssertIntEquals(tc, 1200, (int)resistance_servo_position());

    resistance_pct_set(-0.5f);
    CuAssertIntEquals(tc, (int)MAGNET_POSITION_OFF, (int)resistance_servo_position());

    resistance_pct_set(0.5f);
    CuAssertIntEquals(tc, 1200, (int)resistance_servo_position());

    resistance_pct_set(0.0f);
    CuAssertIntEquals(tc, (int)MAGNET_POSITION_OFF, (int)resistance_servo_position());

    resistance_pct_set(1.0f);
    CuAssertIntEquals(tc, (int)MAGNET_POSITION_MAX_RESISTANCE, (int)resistance_servo_position());

    resistance_pct_set(0.5f);
    resistance_pct_set(1.5f);
    CuAssertIntEquals(tc, (int)MAGNET_POSITION_MAX_RESISTANCE, (int)resistance_servo_position());

    resistance_pct_set(0.5f);
    resistance_pct_set(100.0f);
    CuAssertIntEquals(tc, (int)MAGNET_POSITION_MAX_RESISTANCE, (int)resistance_servo_position());

    resistance_pct_set(NAN);
    CuAssertIntEquals(tc, (int)MAGNET_POSITION_OFF, (int)resistance_servo_position());
}

// 28. GV-20a: resistance_sim_set() atomically writes all 5 fields before switching to SIM
//     and runs exactly one resistance_adjust(false) with zero stale wind/drafting leakage.
static void test_resistance_sim_set_atomic_no_stale_leak(CuTest* tc)
{
    setup_fixture(0, false);
    s_speed_mps = 9.0f;

    // Seed non-default wind & drafting in SIM, then switch back to STANDARD.
    resistance_windspeed_set(12.0f);
    resistance_drafting_set(0.25f);
    resistance_level_set(0);
    CuAssertIntEquals(tc, RESISTANCE_SET_STANDARD, resistance_state_get()->mode);

    uint32_t pwm_sets_before    = s_pwm_set_count;
    uint32_t timer_starts_before = s_timer_start_count;

    // Atomically enter SIM with new parameters.
    resistance_sim_set(1.5f, 0.055f, 0.004f, 0.51f, 1.0f);

    irt_resistance_state_t * st = resistance_state_get();
    CuAssertIntEquals(tc, RESISTANCE_SET_SIM, st->mode);
    CuAssertDblEquals(tc, 1.5,   st->wind_speed_mps, 1e-5);
    CuAssertDblEquals(tc, 0.055, st->grade,          1e-5);
    CuAssertDblEquals(tc, 0.004, st->crr,            1e-6);
    CuAssertDblEquals(tc, 0.51,  st->c,              1e-5);
    CuAssertDblEquals(tc, 1.0,   st->drafting_factor, 1e-5);

    // Exactly one adjustment and one timer start on mode entry.
    CuAssertIntEquals(tc, (int)(pwm_sets_before + 1u), (int)s_pwm_set_count);
    CuAssertIntEquals(tc, (int)(timer_starts_before + 1u), (int)s_timer_start_count);

    // Servo position must match simulation_watts computed with all 5 new fields (no stale wind/drafting).
    float expected_watts = simulation_watts(s_speed_mps, s_profile.total_weight_kg, st);
    float mag_watts = expected_watts - power_magoff(s_speed_mps);
    if (mag_watts < 0.0f) mag_watts = 0.0f;
    target_power_e lim = TARGET_UNDETERMINED;
    uint16_t expected_pos = magnet_position(s_speed_mps, mag_watts, &lim);
    CuAssertIntEquals(tc, (int)expected_pos, (int)resistance_servo_position());

    // Out-of-range grade (> 2.0f) must be ignored without corrupting state.
    resistance_sim_set(0.0f, 2.5f, 0.005f, 0.60f, 0.5f);
    CuAssertDblEquals(tc, 0.055, st->grade, 1e-5);
    CuAssertDblEquals(tc, 1.5,   st->wind_speed_mps, 1e-5);
}

// 29. GV-20b: resistance_resume() restarts single-shot m_adjust_timer_id and re-adjusts servo
//     after timer expired during FE_FINISHED_PAUSED.
static void test_resistance_resume_restarts_timer_after_pause(CuTest* tc)
{
    setup_fixture(0, false);
    s_speed_mps = 9.0f;

    resistance_erg_set(220);
    CuAssertIntEquals(tc, RESISTANCE_SET_ERG, resistance_state_get()->mode);
    uint16_t pos_active = resistance_servo_position();
    CuAssertTrue(tc, pos_active < MAGNET_POSITION_MIN_RESISTANCE);

    // Pause and slow to a stop; timer fires while paused -> parks at min resistance and does NOT restart timer.
    s_ctx.fe_state = FE_FINISHED_PAUSED;
    s_speed_mps = 0.5f;
    uint32_t starts_before_pause_tick = s_timer_start_count;
    fire_adjust_timer();
    CuAssertIntEquals(tc, (int)starts_before_pause_tick, (int)s_timer_start_count);
    CuAssertIntEquals(tc, (int)MAGNET_POSITION_MIN_RESISTANCE, (int)resistance_servo_position());

    // Resume riding: clear pause -> FE_READY, speed up, and call resistance_resume().
    s_ctx.fe_state = FE_READY;
    s_speed_mps = 9.0f;
    resistance_resume();

    CuAssertIntEquals(tc, (int)(starts_before_pause_tick + 1u), (int)s_timer_start_count);
    CuAssertIntEquals(tc, (int)pos_active, (int)resistance_servo_position());
}

// 30. Small 17x10 mm magnet: resistance_position_set(), resistance_pct_get(), and
//     resistance_pct_set() use magnet_max_resistance_pos() (900) without overflowing
//     past 200 (100%), while resistance_positions_validate() keeps 800 valid.
static void test_small_magnet_resistance_range_and_validation(CuTest* tc)
{
    setup_fixture(0, false);
    s_profile.ca_mag_factors.magnet_type = (uint8_t)MAG_TYPE_SMALL_17MM;
    s_profile.ca_mag_factors.v_pk0       = MAG_SMALL_V_PK0_MPS;
    magnet_init(&s_profile.ca_mag_factors);

    // Clamps requested position 800 to 900.
    resistance_position_set(800u, 0u);
    CuAssertIntEquals(tc, (int)MAG_SMALL_MAX_RES_POS, (int)resistance_servo_position());

    // resistance_pct_get() clamps <= 900 to 200 (no 228 overflow at 800).
    CuAssertIntEquals(tc, 200, (int)resistance_pct_get(800u));
    CuAssertIntEquals(tc, 200, (int)resistance_pct_get(900u));
    CuAssertIntEquals(tc, 100, (int)resistance_pct_get(1250u));
    CuAssertIntEquals(tc, 0, (int)resistance_pct_get(1600u));
    CuAssertIntEquals(tc, 0, (int)resistance_pct_get(MAGNET_POSITION_OFF));

    // resistance_pct_set() maps (0, 1] over [1600, 900].
    resistance_pct_set(0.5f);
    CuAssertIntEquals(tc, 1250, (int)resistance_servo_position());

    resistance_pct_set(1.0f);
    CuAssertIntEquals(tc, (int)MAG_SMALL_MAX_RES_POS, (int)resistance_servo_position());

    resistance_pct_set(1.5f);
    CuAssertIntEquals(tc, (int)MAG_SMALL_MAX_RES_POS, (int)resistance_servo_position());

    resistance_pct_set(0.0f);
    CuAssertIntEquals(tc, (int)MAGNET_POSITION_OFF, (int)resistance_servo_position());

    resistance_pct_set(NAN);
    CuAssertIntEquals(tc, (int)MAGNET_POSITION_OFF, (int)resistance_servo_position());

    // Saved servo_positions_t preset at 800 remains valid under small magnet; 799 is invalid.
    servo_positions_t presets;
    memset(&presets, 0, sizeof(presets));
    presets.count = 3u;
    presets.positions[0] = MAGNET_POSITION_OFF;
    presets.positions[1] = 1200u;
    presets.positions[2] = 800u;
    CuAssertTrue(tc, resistance_positions_validate(&presets));

    presets.positions[2] = 799u;
    CuAssertTrue(tc, !resistance_positions_validate(&presets));
}

CuSuite* cu_getsuite_resistance(void)
{
    CuSuite* suite = CuSuiteNew();
    SUITE_ADD_TEST(suite, test_erg_smoothing_bypass_with_servo_offset);
    SUITE_ADD_TEST(suite, test_erg_closed_loop_step_response);
    SUITE_ADD_TEST(suite, test_erg_inertia_rejection_accel_and_decel);
    SUITE_ADD_TEST(suite, test_erg_coasting_zero_watts_rejection);
    SUITE_ADD_TEST(suite, test_post_ramp_reset_and_skip_pm_while_moving);
    SUITE_ADD_TEST(suite, test_pm_disconnect_resets_offset);
    SUITE_ADD_TEST(suite, test_sim_mode_pm_convergence_and_grade_change);
    SUITE_ADD_TEST(suite, test_erg_closed_loop_with_gap_offset);
    SUITE_ADD_TEST(suite, test_speed_drop_parks_and_recovery_uses_default_smoothing);
    SUITE_ADD_TEST(suite, test_pm_offset_clamping_and_non_negative_magoff);
    SUITE_ADD_TEST(suite, test_sim_speed_drop_parks_at_min_resistance);
    SUITE_ADD_TEST(suite, test_erg_adjust_pct_with_pm_active);
    SUITE_ADD_TEST(suite, test_pm_1_25hz_readiness_at_1_6s);
    SUITE_ADD_TEST(suite, test_pm_rejects_span_below_1_0s);
    SUITE_ADD_TEST(suite, test_pm_rejects_stale_window);
    SUITE_ADD_TEST(suite, test_pm_matched_window_speed_and_accel);
    SUITE_ADD_TEST(suite, test_resistance_calibration_hold);
    SUITE_ADD_TEST(suite, test_erg_adjust_pct_rounding);
    SUITE_ADD_TEST(suite, test_negative_servo_offset_normal_and_park);
    SUITE_ADD_TEST(suite, test_negative_servo_offset_pwm_clamp_no_oscillation);
    SUITE_ADD_TEST(suite, test_negative_servo_offset_erg_smoothing_bypass);
    SUITE_ADD_TEST(suite, test_extreme_negative_servo_offset_no_underflow);
    SUITE_ADD_TEST(suite, test_resistance_servo_position_clamping);
    SUITE_ADD_TEST(suite, test_boot_parks_servo_at_level0_default_and_offsets);
    SUITE_ADD_TEST(suite, test_boot_parks_servo_custom_level0_and_clamping);
    SUITE_ADD_TEST(suite, test_uninitialized_position_set_forces_unsmoothed_move_and_ignores_threshold);
    SUITE_ADD_TEST(suite, test_resistance_pct_set_clamping);
    SUITE_ADD_TEST(suite, test_resistance_sim_set_atomic_no_stale_leak);
    SUITE_ADD_TEST(suite, test_resistance_resume_restarts_timer_after_pause);
    SUITE_ADD_TEST(suite, test_small_magnet_resistance_range_and_validation);
    return suite;
}
