/* Copyright (c) 2016-2026 Inside Ride Technologies, LLC. All Rights Reserved.
 */

#include <math.h>
#include <stddef.h>
#include <string.h>
#include "calibration.h"

#define CAL_TS_MASK_20BIT           0xFFFFFu
#define CAL_WARMUP_TOTAL_TICKS_MAX  4800u   // 1200 s @ 4 Hz
#define CAL_WARMUP_STOP_TICKS_MAX   480u    // 120 s @ 4 Hz
#define CAL_ACCEL_TICKS_MAX         480u    // 120 s @ 4 Hz
#define CAL_COAST_READY_TICKS_MAX   120u    //  30 s @ 4 Hz
#define CAL_BAND_TICKS_MAX          60u     //  15 s @ 4 Hz
#define CAL_BAND_MAX_SECONDS        15.0f

static const float BAND_EDGES_MAG_OFF[CALIBRATION_BAND_COUNT_MAG_OFF + 1u] = {
    10.0f, 8.5f, 7.0f, 5.5f, 4.0f
};

static const float BAND_EDGES_MAG_ON[CALIBRATION_BAND_COUNT_MAG_ON + 1u] = {
    8.0f, 6.0f, 4.0f
};

typedef char cal_band_count_check[
    (CALIBRATION_BAND_COUNT_MAG_OFF <= CALIBRATION_BAND_COUNT &&
     CALIBRATION_BAND_COUNT_MAG_ON  <= CALIBRATION_BAND_COUNT) ? 1 : -1];

typedef struct
{
    user_profile_t*          p_profile;
    const calibration_ops_t* p_ops;

    uint32_t                 warmup_ticks;
    uint16_t                 last_flywheel_ticks;
    uint8_t                  warmup_init;
    uint8_t                  servo_engaged;

    uint8_t                  state;
    uint8_t                  mode;
    uint8_t                  freewheel_ticks : 2;
    uint8_t                  servo_cmd_sent  : 1;
    uint8_t                  settle_ticks    : 3;
    uint8_t                  servo_parked    : 1;
    uint8_t                  band_idx;
    uint16_t                 stage_ticks;
    uint16_t                 stopped_ticks;
    uint8_t                  resp_tx_rem;
    uint8_t                  tx_toggle;
    uint8_t                  last_success;
    uint8_t                  have_prev;
    uint16_t                 last_spindown_ms;
    uint16_t                 band_start_ticks;
    float                    last_temp_c;

    speed_event_t            prev_event;
    float                    prev_v_raw;
    float                    prev_dt_s;

    uint32_t                 coast_start_t2048;
    uint32_t                 band_start_t2048;
    float                    band_v_start;
    float                    band_E_drag;
    float                    band_E_mag1;

    float                    sum_dE;
    float                    sum_ds;
    float                    sum_E_drag;
    float                    sum_E_mag1;
    float                    band_x[CALIBRATION_BAND_COUNT];
} cal_ctx_t;

typedef char cal_ctx_size_check[(sizeof(cal_ctx_t) <= 112u) ? 1 : -1];

static cal_ctx_t m_cal;

static const float* active_band_edges(void)
{
    return (m_cal.mode == (uint8_t)CAL_MODE_MAG_ON) ? BAND_EDGES_MAG_ON : BAND_EDGES_MAG_OFF;
}

static uint8_t active_band_count(void)
{
    return (m_cal.mode == (uint8_t)CAL_MODE_MAG_ON)
           ? CALIBRATION_BAND_COUNT_MAG_ON
           : CALIBRATION_BAND_COUNT_MAG_OFF;
}

static float active_consistency_max_rel(void)
{
    return (m_cal.mode == (uint8_t)CAL_MODE_MAG_ON)
           ? CALIBRATION_CONSISTENCY_MAX_REL_MAG_ON
           : CALIBRATION_CONSISTENCY_MAX_REL;
}

static float active_target_speed_mps(void)
{
    return (m_cal.mode == (uint8_t)CAL_MODE_MAG_ON)
           ? CALIBRATION_TARGET_SPEED_MAG_ON_MPS
           : CALIBRATION_TARGET_SPEED_MPS;
}

static uint16_t active_target_speed_mmps(calibration_mode_e mode)
{
    return (mode == CAL_MODE_MAG_ON)
           ? CALIBRATION_TARGET_SPEED_MAG_ON_MMPS
           : CALIBRATION_TARGET_SPEED_MMPS;
}

static void park_servo_immediately(void)
{
    if (m_cal.servo_engaged != 0u && m_cal.servo_parked == 0u)
    {
        m_cal.servo_parked = 1u;
        if (m_cal.p_ops != NULL && m_cal.p_ops->hold_servo != NULL)
        {
            m_cal.p_ops->hold_servo(MAGNET_POSITION_OFF);
        }
    }
}

static void enter_fail_response(void)
{
    park_servo_immediately();
    m_cal.last_success     = 0u;
    m_cal.last_spindown_ms = CALIBRATION_SPINDOWN_INVALID_MS;
    m_cal.resp_tx_rem      = CALIBRATION_RESPONSE_TX_COUNT;
    m_cal.state            = (uint8_t)CAL_STATE_RESPONDING;
}

static void reset_coast_accumulators(void)
{
    m_cal.band_idx          = 0u;
    m_cal.coast_start_t2048 = 0u;
    m_cal.band_start_t2048  = 0u;
    m_cal.band_start_ticks  = 0u;
    m_cal.band_v_start      = 0.0f;
    m_cal.band_E_drag       = 0.0f;
    m_cal.band_E_mag1       = 0.0f;
    m_cal.sum_dE            = 0.0f;
    m_cal.sum_ds            = 0.0f;
    m_cal.sum_E_drag        = 0.0f;
    m_cal.sum_E_mag1        = 0.0f;
    memset(m_cal.band_x, 0, sizeof(m_cal.band_x));
}

static void accumulate_step(float v_curr, float dt_curr)
{
    m_cal.band_E_drag += (v_curr * v_curr * v_curr) * dt_curr;

    if (m_cal.mode == (uint8_t)CAL_MODE_MAG_ON)
    {
        float drum_dt = 0.0f;
        if (m_cal.p_ops != NULL && m_cal.p_ops->get_drum_delta_t != NULL)
        {
            drum_dt = m_cal.p_ops->get_drum_delta_t();
        }
        float a_1100 = eddy_a_of_x(CALIBRATION_SERVO_MAG_ON);
        float s_fac  = eddy_speed_factor(v_curr, drum_dt);
        m_cal.band_E_mag1 += a_1100 * s_fac * dt_curr;
    }
}

static float compute_edge_speed(float v_curr, float dt_curr)
{
    float denom = m_cal.prev_dt_s + dt_curr;
    if (m_cal.have_prev >= 2u && (denom > 0.0f))
    {
        return ((m_cal.prev_v_raw * dt_curr) + (v_curr * m_cal.prev_dt_s)) / denom;
    }
    return v_curr;
}

static bool calibration_fit_band(uint8_t band_idx, speed_event_t end_event, float v_end)
{
    if (m_cal.p_profile == NULL || band_idx >= active_band_count())
    {
        return false;
    }

    uint32_t dt_2048 = (end_event.event_time_2048 - m_cal.band_start_t2048) & CAL_TS_MASK_20BIT;
    uint16_t d_ticks = (uint16_t)(end_event.accum_flywheel_ticks - m_cal.band_start_ticks);

    if (dt_2048 == 0u || d_ticks == 0u)
    {
        return false;
    }

    float dt_i = (float)dt_2048 / 2048.0f;
    float ds_i = (float)d_ticks / CALIBRATION_FLYWHEEL_TICKS_PER_M;
    float dE_i = 0.5f * ROLLER_INERTIA_KG *
                 ((m_cal.band_v_start * m_cal.band_v_start) - (v_end * v_end));

    if (!(dt_i > 0.0f) || dt_i > CAL_BAND_MAX_SECONDS || !(ds_i > 0.0f) || !(dE_i > 0.0f))
    {
        return false;
    }

    float k_drag = m_cal.p_profile->ca_drag;

    if (m_cal.mode == (uint8_t)CAL_MODE_MAG_OFF)
    {
        float v_bar  = ds_i / dt_i;
        float p_bar  = dE_i / dt_i;
        float v_cube = m_cal.band_E_drag / dt_i;
        float frr_i  = (p_bar - (k_drag * v_cube)) / v_bar;
        if (!(frr_i > 0.0f))
        {
            return false;
        }
        m_cal.band_x[band_idx] = frr_i;
    }
    else if (m_cal.mode == (uint8_t)CAL_MODE_MAG_ON)
    {
        float f_rr      = m_cal.p_profile->ca_rr;
        float E_base_i  = (f_rr * ds_i) + (k_drag * m_cal.band_E_drag);
        float E_mag_net = dE_i - E_base_i;
        if (!(m_cal.band_E_mag1 > 0.0f) || !(E_mag_net > 0.0f))
        {
            return false;
        }
        float kgap_i = E_mag_net / m_cal.band_E_mag1;
        if (!(kgap_i > 0.0f))
        {
            return false;
        }
        m_cal.band_x[band_idx] = kgap_i;
    }
    else
    {
        return false;
    }

    m_cal.sum_dE     += dE_i;
    m_cal.sum_ds     += ds_i;
    m_cal.sum_E_drag += m_cal.band_E_drag;
    m_cal.sum_E_mag1 += m_cal.band_E_mag1;
    return true;
}

static bool bands_are_consistent(float x_hat)
{
    if (!(x_hat > 0.0f))
    {
        return false;
    }

    uint8_t band_count = active_band_count();
    float   max_rel    = active_consistency_max_rel();

    for (uint8_t i = 0u; i < band_count; i++)
    {
        float rel = fabsf(m_cal.band_x[i] - x_hat) / x_hat;
        if (!(rel <= max_rel))
        {
            return false;
        }
    }
    return true;
}

static void calibration_finalize_coast(irt_context_t* p_context, uint16_t spindown_ms)
{
    if (m_cal.p_profile == NULL)
    {
        enter_fail_response();
        return;
    }

    if (m_cal.mode == (uint8_t)CAL_MODE_MAG_OFF)
    {
        if (!(m_cal.sum_ds > 0.0f))
        {
            enter_fail_response();
            return;
        }

        float frr_hat = (m_cal.sum_dE - (m_cal.p_profile->ca_drag * m_cal.sum_E_drag)) / m_cal.sum_ds;
        if (!(frr_hat >= CALIBRATION_FRR_MIN_N && frr_hat <= CALIBRATION_FRR_MAX_N) ||
            !bands_are_consistent(frr_hat))
        {
            enter_fail_response();
            return;
        }

        float old_rr = m_cal.p_profile->ca_rr;
        m_cal.p_profile->ca_rr = frr_hat;

        uint32_t err = NRF_SUCCESS;
        if (m_cal.p_ops != NULL && m_cal.p_ops->store_profile != NULL)
        {
            err = m_cal.p_ops->store_profile();
        }
        if (err != NRF_SUCCESS)
        {
            m_cal.p_profile->ca_rr = old_rr;
            enter_fail_response();
            return;
        }
    }
    else if (m_cal.mode == (uint8_t)CAL_MODE_MAG_ON)
    {
        if (!(m_cal.sum_E_mag1 > 0.0f))
        {
            enter_fail_response();
            return;
        }

        float E_base_total = (m_cal.p_profile->ca_rr * m_cal.sum_ds) +
                             (m_cal.p_profile->ca_drag * m_cal.sum_E_drag);
        float kgap_hat = (m_cal.sum_dE - E_base_total) / m_cal.sum_E_mag1;

        if (!(kgap_hat >= CALIBRATION_KGAP_MIN && kgap_hat <= CALIBRATION_KGAP_MAX) ||
            !bands_are_consistent(kgap_hat))
        {
            enter_fail_response();
            return;
        }

        mag_calibration_factors_t old_mag = m_cal.p_profile->ca_mag_factors;
        m_cal.p_profile->ca_mag_factors.gap_offset = calibration_encode_gap_offset(kgap_hat);
        m_cal.p_profile->ca_mag_factors.version    = MAG_CAL_VERSION;
        m_cal.p_profile->ca_mag_factors.v_pk0      = magnet_default_v_pk0(magnet_type_get());

        uint32_t err = NRF_SUCCESS;
        if (m_cal.p_ops != NULL && m_cal.p_ops->store_profile != NULL)
        {
            err = m_cal.p_ops->store_profile();
        }
        if (err != NRF_SUCCESS)
        {
            m_cal.p_profile->ca_mag_factors = old_mag;
            enter_fail_response();
            return;
        }

        if (m_cal.p_ops != NULL && m_cal.p_ops->on_magnet_updated != NULL)
        {
            m_cal.p_ops->on_magnet_updated();
        }
    }
    else
    {
        enter_fail_response();
        return;
    }

    if (p_context != NULL)
    {
        p_context->resistance_calibration_required = 0u;
    }

    park_servo_immediately();
    m_cal.last_success     = 1u;
    m_cal.last_spindown_ms = spindown_ms;
    m_cal.resp_tx_rem      = CALIBRATION_RESPONSE_TX_COUNT;
    m_cal.state            = (uint8_t)CAL_STATE_RESPONDING;
}

void calibration_init(user_profile_t* p_profile, const calibration_ops_t* p_ops)
{
    memset(&m_cal, 0, sizeof(m_cal));
    m_cal.p_profile        = p_profile;
    m_cal.p_ops            = p_ops;
    m_cal.state            = (uint8_t)CAL_STATE_IDLE;
    m_cal.mode             = (uint8_t)CAL_MODE_NONE;
    m_cal.last_spindown_ms = CALIBRATION_SPINDOWN_INVALID_MS;
    m_cal.last_temp_c      = -100.0f;
}

void calibration_warmup_tick(uint16_t accum_flywheel_ticks)
{
    if (!m_cal.warmup_init)
    {
        m_cal.last_flywheel_ticks = accum_flywheel_ticks;
        m_cal.warmup_init         = 1u;
        return;
    }

    uint16_t delta_ticks = (uint16_t)(accum_flywheel_ticks - m_cal.last_flywheel_ticks);
    m_cal.last_flywheel_ticks = accum_flywheel_ticks;

    if (delta_ticks > 0u)
    {
        uint32_t next = m_cal.warmup_ticks + (uint32_t)delta_ticks;
        m_cal.warmup_ticks = (next > CALIBRATION_WARMUP_TICKS) ? CALIBRATION_WARMUP_TICKS : next;
    }
    else
    {
        if (m_cal.warmup_ticks > CALIBRATION_WARMUP_DECAY_PER_TICK)
        {
            m_cal.warmup_ticks -= CALIBRATION_WARMUP_DECAY_PER_TICK;
        }
        else
        {
            m_cal.warmup_ticks = 0u;
        }
    }
}

uint32_t calibration_warmup_ticks_get(void)
{
    return m_cal.warmup_ticks;
}

bool calibration_is_active(void)
{
    return (m_cal.state != (uint8_t)CAL_STATE_IDLE);
}

calibration_state_e calibration_state_get(void)
{
    return (calibration_state_e)m_cal.state;
}

void calibration_request_start(calibration_mode_e mode, bool skip_warmup)
{
    if (m_cal.state != (uint8_t)CAL_STATE_IDLE)
    {
        return;
    }
    if (mode != CAL_MODE_MAG_OFF && mode != CAL_MODE_MAG_ON)
    {
        return;
    }

    m_cal.mode             = (uint8_t)mode;
    m_cal.freewheel_ticks  = 0u;
    m_cal.servo_cmd_sent   = 0u;
    m_cal.settle_ticks     = 0u;
    m_cal.servo_parked     = 0u;
    m_cal.servo_engaged    = 1u;
    m_cal.stage_ticks      = 0u;
    m_cal.stopped_ticks    = 0u;
    m_cal.resp_tx_rem      = 0u;
    m_cal.tx_toggle        = 0u;
    m_cal.last_success     = 0u;
    m_cal.last_spindown_ms = CALIBRATION_SPINDOWN_INVALID_MS;
    m_cal.have_prev        = 0u;
    m_cal.prev_v_raw       = 0.0f;
    m_cal.prev_dt_s        = 0.0f;
    reset_coast_accumulators();

    if (skip_warmup || m_cal.warmup_ticks >= CALIBRATION_WARMUP_TICKS)
    {
        m_cal.state = (uint8_t)CAL_STATE_ACCEL;
    }
    else
    {
        m_cal.state = (uint8_t)CAL_STATE_WARMUP;
    }

    // Both Mag-OFF and Mag-ON spin up at MAGNET_POSITION_OFF (2000) for low-effort warmup/accel.
    if (m_cal.p_ops != NULL && m_cal.p_ops->hold_servo != NULL)
    {
        m_cal.p_ops->hold_servo(CALIBRATION_SERVO_MAG_OFF);
    }
    if (m_cal.p_ops != NULL && m_cal.p_ops->on_led != NULL)
    {
        m_cal.p_ops->on_led(true);
    }
}

void calibration_request_reject_zero_offset(float temp_c)
{
    if (m_cal.state != (uint8_t)CAL_STATE_IDLE)
    {
        return;
    }

    m_cal.mode             = (uint8_t)CAL_MODE_NONE;
    m_cal.servo_engaged    = 0u;
    m_cal.last_success     = 0u;
    m_cal.last_spindown_ms = CALIBRATION_SPINDOWN_INVALID_MS;
    m_cal.last_temp_c      = temp_c;
    m_cal.resp_tx_rem      = CALIBRATION_RESPONSE_TX_COUNT;
    m_cal.state            = (uint8_t)CAL_STATE_RESPONDING;
}

void calibration_request_abort(void)
{
    if (m_cal.state == (uint8_t)CAL_STATE_IDLE ||
        m_cal.state == (uint8_t)CAL_STATE_RESPONDING)
    {
        return;
    }

    enter_fail_response();
}

void calibration_stop(void)
{
    bool was_engaged    = (m_cal.servo_engaged != 0u);
    bool was_parked     = (m_cal.servo_parked != 0u);
    m_cal.state         = (uint8_t)CAL_STATE_IDLE;
    m_cal.mode          = (uint8_t)CAL_MODE_NONE;
    m_cal.servo_engaged = 0u;
    m_cal.servo_parked  = 0u;
    m_cal.resp_tx_rem   = 0u;

    if (was_engaged)
    {
        if (!was_parked && m_cal.p_ops != NULL && m_cal.p_ops->hold_servo != NULL)
        {
            m_cal.p_ops->hold_servo(MAGNET_POSITION_OFF);
        }
        if (m_cal.p_ops != NULL && m_cal.p_ops->on_led != NULL)
        {
            m_cal.p_ops->on_led(false);
        }
    }
}

void calibration_progress(irt_context_t* p_context)
{
    if (p_context != NULL)
    {
        m_cal.last_temp_c = p_context->temp;
    }

    if (m_cal.state == (uint8_t)CAL_STATE_IDLE ||
        m_cal.state == (uint8_t)CAL_STATE_RESPONDING)
    {
        return;
    }

    if (m_cal.state == (uint8_t)CAL_STATE_WARMUP)
    {
        if (m_cal.warmup_ticks >= CALIBRATION_WARMUP_TICKS)
        {
            m_cal.state         = (uint8_t)CAL_STATE_ACCEL;
            m_cal.stage_ticks   = 0u;
            m_cal.stopped_ticks = 0u;
            m_cal.have_prev     = 0u;
            m_cal.prev_v_raw    = 0.0f;
            m_cal.prev_dt_s     = 0.0f;
            return;
        }

        m_cal.stage_ticks++;
        bool is_moving = (p_context != NULL && (p_context->instant_speed_mps > 0.0f));
        if (is_moving)
        {
            m_cal.stopped_ticks = 0u;
        }
        else
        {
            m_cal.stopped_ticks++;
        }

        if (m_cal.stage_ticks > CAL_WARMUP_TOTAL_TICKS_MAX ||
            m_cal.stopped_ticks > CAL_WARMUP_STOP_TICKS_MAX)
        {
            enter_fail_response();
        }
        return;
    }

    // Increment stage timeout counter on EVERY 4 Hz tick (including dead-stop d_ticks == 0 in COASTING).
    m_cal.stage_ticks++;
    if ((m_cal.state == (uint8_t)CAL_STATE_ACCEL       && m_cal.stage_ticks > CAL_ACCEL_TICKS_MAX) ||
        (m_cal.state == (uint8_t)CAL_STATE_COAST_READY && m_cal.stage_ticks > CAL_COAST_READY_TICKS_MAX) ||
        (m_cal.state == (uint8_t)CAL_STATE_COASTING    && m_cal.stage_ticks > CAL_BAND_TICKS_MAX))
    {
        enter_fail_response();
        return;
    }

    speed_event_t curr_event;
    if (m_cal.p_ops == NULL || m_cal.p_ops->get_last_speed_event == NULL ||
        !m_cal.p_ops->get_last_speed_event(&curr_event))
    {
        return;
    }

    if (m_cal.have_prev == 0u)
    {
        m_cal.prev_event = curr_event;
        m_cal.have_prev  = 1u;
        return;
    }

    uint16_t d_ticks = (uint16_t)(curr_event.accum_flywheel_ticks - m_cal.prev_event.accum_flywheel_ticks);
    uint32_t dt_2048 = (curr_event.event_time_2048 - m_cal.prev_event.event_time_2048) & CAL_TS_MASK_20BIT;
    if (d_ticks == 0u || dt_2048 == 0u)
    {
        return;
    }

    float dt_curr = (float)dt_2048 / 2048.0f;
    float ds_curr = (float)d_ticks / CALIBRATION_FLYWHEEL_TICKS_PER_M;
    float v_curr  = ds_curr / dt_curr;
    if (!(dt_curr > 0.0f) || !(ds_curr > 0.0f) || !(v_curr > 0.0f))
    {
        return;
    }

    if (m_cal.state == (uint8_t)CAL_STATE_ACCEL)
    {
        bool servo_moving = (m_cal.p_ops->is_servo_moving != NULL) && m_cal.p_ops->is_servo_moving();
        if (!servo_moving && v_curr >= active_target_speed_mps())
        {
            m_cal.state           = (uint8_t)CAL_STATE_COAST_READY;
            m_cal.stage_ticks     = 0u;
            m_cal.freewheel_ticks = 0u;
            m_cal.servo_cmd_sent  = 0u;
            m_cal.settle_ticks    = 0u;
        }
    }
    else if (m_cal.state == (uint8_t)CAL_STATE_COAST_READY)
    {
        if (m_cal.mode == (uint8_t)CAL_MODE_MAG_ON)
        {
            bool  have_dv_dt = false;
            float dv_dt      = 0.0f;
            float dt_mid     = 0.5f * (m_cal.prev_dt_s + dt_curr);
            if (m_cal.have_prev >= 2u && (dt_mid > 0.0f))
            {
                dv_dt      = (v_curr - m_cal.prev_v_raw) / dt_mid;
                have_dv_dt = true;
            }

            if (m_cal.servo_cmd_sent == 0u)
            {
                if (have_dv_dt && (dv_dt <= CALIBRATION_FREEWHEEL_DECEL_MPS2))
                {
                    if (m_cal.freewheel_ticks < 3u)
                    {
                        m_cal.freewheel_ticks++;
                    }
                    if (m_cal.freewheel_ticks >= CALIBRATION_FREEWHEEL_CONFIRM_TICKS)
                    {
                        m_cal.servo_cmd_sent = 1u;
                        m_cal.settle_ticks   = 0u;
                        if (m_cal.p_ops->hold_servo != NULL)
                        {
                            m_cal.p_ops->hold_servo(CALIBRATION_SERVO_MAG_ON);
                        }
                    }
                }
                else
                {
                    m_cal.freewheel_ticks = 0u;
                }
            }
            else
            {
                if (m_cal.settle_ticks < 7u)
                {
                    m_cal.settle_ticks++;
                }
                if (have_dv_dt && !(dv_dt <= CALIBRATION_ENGAGED_REPEDAL_DECEL_MPS2))
                {
                    enter_fail_response();
                    return;
                }
            }
        }

        const float* edges = active_band_edges();
        if (v_curr <= edges[0])
        {
            if (m_cal.mode == (uint8_t)CAL_MODE_MAG_ON)
            {
                bool servo_moving = (m_cal.p_ops->is_servo_moving != NULL) && m_cal.p_ops->is_servo_moving();
                if (m_cal.servo_cmd_sent == 0u ||
                    servo_moving ||
                    m_cal.settle_ticks < CALIBRATION_COAST_MIN_SETTLE_TICKS)
                {
                    enter_fail_response();
                    return;
                }
            }
            float v_edge = compute_edge_speed(v_curr, dt_curr);
            reset_coast_accumulators();
            m_cal.state             = (uint8_t)CAL_STATE_COASTING;
            m_cal.band_idx          = 0u;
            m_cal.stage_ticks       = 0u;
            m_cal.coast_start_t2048 = m_cal.prev_event.event_time_2048;
            m_cal.band_start_t2048  = m_cal.prev_event.event_time_2048;
            m_cal.band_start_ticks  = m_cal.prev_event.accum_flywheel_ticks;
            m_cal.band_v_start      = v_edge;
            accumulate_step(v_curr, dt_curr);
        }
    }
    else if (m_cal.state == (uint8_t)CAL_STATE_COASTING)
    {
        // Re-pedaling check (EC-02).
        if (m_cal.have_prev >= 2u && v_curr > (m_cal.prev_v_raw + CALIBRATION_REPEDAL_DELTA_MPS))
        {
            enter_fail_response();
            return;
        }

        float lower_edge = active_band_edges()[m_cal.band_idx + 1u];
        if (v_curr <= lower_edge)
        {
            float v_edge = compute_edge_speed(v_curr, dt_curr);
            if (!calibration_fit_band(m_cal.band_idx, m_cal.prev_event, v_edge))
            {
                enter_fail_response();
                return;
            }

            m_cal.band_idx++;
            if (m_cal.band_idx >= active_band_count())
            {
                uint32_t total_dt_2048 = (m_cal.prev_event.event_time_2048 - m_cal.coast_start_t2048) & CAL_TS_MASK_20BIT;
                float ms_f = ((float)total_dt_2048 * 1000.0f) / 2048.0f;
                long ms_round = lroundf(ms_f);
                uint16_t spindown_ms;
                if (ms_round < 0L)
                {
                    spindown_ms = 0u;
                }
                else if (ms_round > 65534L)
                {
                    spindown_ms = 65534u;
                }
                else
                {
                    spindown_ms = (uint16_t)ms_round;
                }
                calibration_finalize_coast(p_context, spindown_ms);
                return;
            }

            // Anchor newly entered band at exact hardware snapshot prev_event.
            m_cal.band_start_t2048 = m_cal.prev_event.event_time_2048;
            m_cal.band_start_ticks = m_cal.prev_event.accum_flywheel_ticks;
            m_cal.band_v_start     = v_edge;
            m_cal.band_E_drag      = 0.0f;
            m_cal.band_E_mag1      = 0.0f;
            m_cal.stage_ticks      = 0u;
        }

        accumulate_step(v_curr, dt_curr);
    }

    m_cal.prev_event = curr_event;
    m_cal.prev_v_raw = v_curr;
    m_cal.prev_dt_s  = dt_curr;
    m_cal.have_prev  = 2u;
}

void calibration_tx_state_get(calibration_tx_state_t* p_tx)
{
    if (p_tx == NULL)
    {
        return;
    }

    p_tx->state       = (calibration_state_e)m_cal.state;
    p_tx->mode        = (calibration_mode_e)m_cal.mode;
    p_tx->success     = (m_cal.last_success != 0u);
    p_tx->temp_c      = m_cal.last_temp_c;
    p_tx->spindown_ms = m_cal.last_spindown_ms;
}

bool calibration_should_send_page2(void)
{
    bool send_p2 = (m_cal.tx_toggle == 0u);
    m_cal.tx_toggle ^= 1u;
    return send_p2;
}

void calibration_on_response_sent(void)
{
    if (m_cal.state != (uint8_t)CAL_STATE_RESPONDING)
    {
        return;
    }

    if (m_cal.resp_tx_rem > 0u)
    {
        m_cal.resp_tx_rem--;
    }

    if (m_cal.resp_tx_rem == 0u)
    {
        calibration_stop();
    }
}

uint8_t calibration_encode_temp(float temp_c)
{
    if (!(temp_c >= -25.0f && temp_c <= 102.0f))
    {
        return CALIBRATION_TEMP_INVALID;
    }

    long encoded = lroundf((temp_c + 25.0f) * 2.0f);
    if (encoded < 0L)
    {
        return 0u;
    }
    if (encoded > 254L)
    {
        return 254u;
    }
    return (uint8_t)encoded;
}

void calibration_encode_page2(const calibration_tx_state_t* p_tx, uint8_t out[8])
{
    if (p_tx == NULL || out == NULL)
    {
        return;
    }

    uint8_t conditions = 0x00u;
    switch (p_tx->state)
    {
        case CAL_STATE_WARMUP:
            conditions = 0x10u; // Temp Too Low (0b01), Speed N/A (0b00)
            break;

        case CAL_STATE_ACCEL:
            conditions = 0x60u; // Temp OK (0b10), Speed Too Low (0b01)
            break;

        case CAL_STATE_COAST_READY:
        case CAL_STATE_COASTING:
            conditions = 0xA0u; // Temp OK (0b10), Speed OK (0b10)
            break;

        default:
            conditions = 0x00u;
            break;
    }

    uint16_t target_speed = active_target_speed_mmps(p_tx->mode);
    uint16_t target_time  = (p_tx->mode == CAL_MODE_MAG_ON)
                            ? magnet_target_time_mag_on_ms()
                            : CALIBRATION_TARGET_TIME_MAG_OFF_MS;

    out[0] = 0x02u;
    out[1] = 0x80u;
    out[2] = conditions;
    out[3] = calibration_encode_temp(p_tx->temp_c);
    out[4] = (uint8_t)(target_speed & 0xFFu);
    out[5] = (uint8_t)((target_speed >> 8u) & 0xFFu);
    out[6] = (uint8_t)(target_time & 0xFFu);
    out[7] = (uint8_t)((target_time >> 8u) & 0xFFu);
}

void calibration_encode_page1_response(const calibration_tx_state_t* p_tx, uint8_t out[8])
{
    if (p_tx == NULL || out == NULL)
    {
        return;
    }

    out[0] = 0x01u;
    out[1] = p_tx->success ? 0x80u : 0x00u;
    out[2] = 0xFFu;
    out[3] = calibration_encode_temp(p_tx->temp_c);
    out[4] = 0xFFu;
    out[5] = 0xFFu;

    if (p_tx->success)
    {
        uint16_t ms = (p_tx->spindown_ms > 65534u) ? 65534u : p_tx->spindown_ms;
        out[6] = (uint8_t)(ms & 0xFFu);
        out[7] = (uint8_t)((ms >> 8u) & 0xFFu);
    }
    else
    {
        out[6] = 0xFFu;
        out[7] = 0xFFu;
    }
}

calibration_rx_action_e calibration_decode_page1_request(const uint8_t buf[8])
{
    if (buf == NULL || buf[0] != 0x01u)
    {
        return CAL_RX_NONE;
    }

    if ((buf[1] & 0x80u) != 0u)
    {
        return CAL_RX_START_MAG_OFF;
    }
    return CAL_RX_REJECT_ZERO_OFFSET;
}

calibration_rx_action_e calibration_decode_irt_command(const uint8_t buf[8], bool* p_skip_warmup)
{
    if (p_skip_warmup != NULL)
    {
        *p_skip_warmup = false;
    }

    if (buf == NULL || buf[0] != 0xF0u || buf[1] != IRT_CALIBRATION_COMMAND)
    {
        return CAL_RX_NONE;
    }

    bool skip = ((buf[3] & 0x01u) != 0u);
    switch (buf[2])
    {
        case 0x00u:
            return CAL_RX_ABORT;

        case 0x01u:
            if (p_skip_warmup != NULL)
            {
                *p_skip_warmup = skip;
            }
            return CAL_RX_START_MAG_OFF;

        case 0x02u:
            if (p_skip_warmup != NULL)
            {
                *p_skip_warmup = skip;
            }
            return CAL_RX_START_MAG_ON;

        default:
            return CAL_RX_NONE;
    }
}

int16_t calibration_encode_gap_offset(float k_gap)
{
    if (!(k_gap > 0.0f))
    {
        return 0;
    }

    long raw = lroundf((k_gap - 1.0f) * 1000.0f);
    if (raw < -32768L)
    {
        raw = -32768L;
    }
    else if (raw > 32767L)
    {
        raw = 32767L;
    }

    int16_t gap_offset = (int16_t)raw;
    if (gap_offset == (int16_t)MAG_GAP_OFFSET_UNINIT)
    {
        gap_offset = 0;
    }
    return gap_offset;
}
