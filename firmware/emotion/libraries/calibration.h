/* Copyright (c) 2016-2026 Inside Ride Technologies, LLC. All Rights Reserved.
 */

#ifndef CALIBRATION_H
#define CALIBRATION_H

#include <stdbool.h>
#include <stdint.h>
#include "irt_common.h"
#include "user_profile.h"
#include "speed.h"
#include "magnet.h"

#define CALIBRATION_WARMUP_TICKS                35000u
#define CALIBRATION_WARMUP_DECAY_PER_TICK       29u
#define CALIBRATION_TARGET_SPEED_MPS            11.180f
#define CALIBRATION_TARGET_SPEED_MMPS           11180u
#define CALIBRATION_TARGET_SPEED_MAG_ON_MPS     12.070f
#define CALIBRATION_TARGET_SPEED_MAG_ON_MMPS    12070u
#define CALIBRATION_TARGET_TIME_MAG_OFF_MS      4250u
#define CALIBRATION_TARGET_TIME_MAG_ON_MS       1140u
#define CALIBRATION_COAST_MIN_SETTLE_TICKS      3u
#define CALIBRATION_FREEWHEEL_DECEL_MPS2        (-0.55f)
#define CALIBRATION_FREEWHEEL_CONFIRM_TICKS     2u
#define CALIBRATION_ENGAGED_REPEDAL_DECEL_MPS2  (-0.25f)
#define CALIBRATION_SERVO_MAG_OFF               MAGNET_POSITION_OFF
#define CALIBRATION_SERVO_MAG_ON                1100u
#define CALIBRATION_BAND_COUNT                  4u
#define CALIBRATION_BAND_COUNT_MAG_OFF          4u
#define CALIBRATION_BAND_COUNT_MAG_ON           2u
#define CALIBRATION_FRR_MIN_N                   5.0f
#define CALIBRATION_FRR_MAX_N                   35.0f
#define CALIBRATION_KGAP_MIN                    0.50f
#define CALIBRATION_KGAP_MAX                    2.00f
#define CALIBRATION_CONSISTENCY_MAX_REL         0.25f
#define CALIBRATION_CONSISTENCY_MAX_REL_MAG_ON  0.15f
#define CALIBRATION_REPEDAL_DELTA_MPS           0.25f
#define CALIBRATION_RESPONSE_TX_COUNT           3u
#define CALIBRATION_TEMP_INVALID                0xFFu
#define CALIBRATION_SPINDOWN_INVALID_MS         0xFFFFu
#define CALIBRATION_FLYWHEEL_TICKS_PER_M        17.391304f

typedef enum
{
    CAL_MODE_NONE    = 0u,
    CAL_MODE_MAG_OFF = 1u,
    CAL_MODE_MAG_ON  = 2u
} calibration_mode_e;

typedef enum
{
    CAL_STATE_IDLE        = 0u,
    CAL_STATE_WARMUP      = 1u,
    CAL_STATE_ACCEL       = 2u,
    CAL_STATE_COAST_READY = 3u,
    CAL_STATE_COASTING    = 4u,
    CAL_STATE_RESPONDING  = 5u
} calibration_state_e;

typedef enum
{
    CAL_RX_NONE               = 0u,
    CAL_RX_START_MAG_OFF      = 1u,
    CAL_RX_START_MAG_ON       = 2u,
    CAL_RX_REJECT_ZERO_OFFSET = 3u,
    CAL_RX_ABORT              = 4u
} calibration_rx_action_e;

typedef struct
{
    void     (*hold_servo)(uint16_t servo_pos);
    bool     (*is_servo_moving)(void);
    bool     (*get_last_speed_event)(speed_event_t* p_event);
    float    (*get_drum_delta_t)(void);
    uint32_t (*store_profile)(void);
    void     (*on_led)(bool active);
    void     (*on_magnet_updated)(void);
} calibration_ops_t;

typedef struct
{
    calibration_state_e state;
    calibration_mode_e  mode;
    bool                success;
    float               temp_c;
    uint16_t            spindown_ms;
} calibration_tx_state_t;

// Lifecycle & state management
void calibration_init(user_profile_t* p_profile, const calibration_ops_t* p_ops);
void calibration_warmup_tick(uint16_t accum_flywheel_ticks);
uint32_t calibration_warmup_ticks_get(void);
bool calibration_is_active(void);
calibration_state_e calibration_state_get(void);
void calibration_request_start(calibration_mode_e mode, bool skip_warmup);
void calibration_request_reject_zero_offset(float temp_c);
void calibration_request_abort(void);
void calibration_stop(void);
void calibration_progress(irt_context_t* p_context);
void calibration_tx_state_get(calibration_tx_state_t* p_tx);
bool calibration_should_send_page2(void);
void calibration_on_response_sent(void);

// Pure ANT+ FE-C / IRT wire codec & encoding helpers
uint8_t calibration_encode_temp(float temp_c);
void calibration_encode_page2(const calibration_tx_state_t* p_tx, uint8_t out[8]);
void calibration_encode_page1_response(const calibration_tx_state_t* p_tx, uint8_t out[8]);
calibration_rx_action_e calibration_decode_page1_request(const uint8_t buf[8]);
calibration_rx_action_e calibration_decode_irt_command(const uint8_t buf[8], bool* p_skip_warmup);
int16_t calibration_encode_gap_offset(float k_gap);

#endif // CALIBRATION_H
