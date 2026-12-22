/* Copyright (c) 2013-2026 Inside Ride Technologies, LLC. All Rights Reserved.
 */

/** @file
 *
 * @brief Pure SoftDevice-free BLE Fitness Machine Service (FTMS, 0x1826) wire codec
 *        and 1-deep Control Point indication pacing state machine.
 */

#ifndef BLE_FTMS_CODEC_H__
#define BLE_FTMS_CODEC_H__

#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>

/* 16-bit SIG UUIDs */
#define BLE_UUID_FTMS_SERVICE                       0x1826u
#define BLE_UUID_FTMS_FEATURE_CHAR                  0x2ACCu
#define BLE_UUID_FTMS_INDOOR_BIKE_DATA_CHAR         0x2AD2u
#define BLE_UUID_FTMS_SUPP_RES_LEVEL_RANGE_CHAR     0x2AD6u
#define BLE_UUID_FTMS_SUPP_POWER_RANGE_CHAR         0x2AD8u
#define BLE_UUID_FTMS_CONTROL_POINT_CHAR            0x2AD9u
#define BLE_UUID_FTMS_STATUS_CHAR                   0x2ADAu

/* Advertising Service Data (AD Type 0x16) for FTMS Indoor Bike */
#define BLE_FTMS_ADV_SERVICE_DATA_LEN               3u
#define BLE_FTMS_ADV_FLAG_AVAILABLE                 0x01u
#define BLE_FTMS_ADV_TYPE_INDOOR_BIKE_LSB           0x20u
#define BLE_FTMS_ADV_TYPE_INDOOR_BIKE_MSB           0x00u

/* Characteristic wire lengths */
#define BLE_FTMS_FEATURE_LEN                        8u
#define BLE_FTMS_INDOOR_BIKE_DATA_LEN               8u
#define BLE_FTMS_RES_RANGE_LEN                      6u
#define BLE_FTMS_PWR_RANGE_LEN                      6u
#define BLE_FTMS_CTRL_PT_MAX_LEN                    10u
#define BLE_FTMS_CTRL_RSP_LEN                       3u
#define BLE_FTMS_CTRL_RSP_MAX_LEN                   7u
#define BLE_FTMS_STATUS_MAX_LEN                     8u

/* Fitness Machine Features (0x2ACC bytes 0..3) */
#define BLE_FTMS_FEAT_RESISTANCE_LEVEL              (1UL << 7)
#define BLE_FTMS_FEAT_POWER_MEASUREMENT             (1UL << 14)

/* Target Setting Features (0x2ACC bytes 4..7) */
#define BLE_FTMS_TARGET_RESISTANCE_LEVEL            (1UL << 2)
#define BLE_FTMS_TARGET_POWER                       (1UL << 3)
#define BLE_FTMS_TARGET_INDOOR_BIKE_SIM             (1UL << 13)
#define BLE_FTMS_TARGET_WHEEL_CIRCUMFERENCE         (1UL << 14)
#define BLE_FTMS_TARGET_SPIN_DOWN_CONTROL           (1UL << 15)

/* Indoor Bike Data Flags (0x2AD2 bytes 0..1):
 * Bit 0 = 0 (More Data = 0 -> Instantaneous Speed present)
 * Bit 5 = 1 (Resistance Level present)
 * Bit 6 = 1 (Instantaneous Power present)
 */
#define BLE_FTMS_IBD_FLAGS                          0x0060u

/* Supported Range Limits */
#define BLE_FTMS_RES_MIN                            0
#define BLE_FTMS_RES_MAX                            100
#define BLE_FTMS_RES_INC                            1u

#define BLE_FTMS_PWR_MIN                            0
#define BLE_FTMS_PWR_MAX                            2000
#define BLE_FTMS_PWR_INC                            1u

#define BLE_FTMS_WHEEL_MIN_MM                       1801u
#define BLE_FTMS_WHEEL_MAX_MM                       2540u

#define BLE_FTMS_GRADE_RAW_MIN                      (-20000)
#define BLE_FTMS_GRADE_RAW_MAX                      20000

/* Control Point OpCodes (0x2AD9) */
#define BLE_FTMS_OP_REQUEST_CONTROL                 0x00u
#define BLE_FTMS_OP_RESET                           0x01u
#define BLE_FTMS_OP_SET_TARGET_RESISTANCE           0x04u
#define BLE_FTMS_OP_SET_TARGET_POWER                0x05u
#define BLE_FTMS_OP_START_OR_RESUME                 0x07u
#define BLE_FTMS_OP_STOP_OR_PAUSE                   0x08u
#define BLE_FTMS_OP_SET_INDOOR_BIKE_SIM             0x11u
#define BLE_FTMS_OP_SET_WHEEL_CIRCUMFERENCE         0x12u
#define BLE_FTMS_OP_SPIN_DOWN_CONTROL               0x13u
#define BLE_FTMS_OP_RESPONSE_CODE                   0x80u

/* Stop or Pause parameter values (Op 0x08 / Status 0x02) */
#define BLE_FTMS_STOP_PAUSE_STOP                    0x01u
#define BLE_FTMS_STOP_PAUSE_PAUSE                   0x02u

/* Spin Down Control parameter values (Op 0x13) */
#define BLE_FTMS_SPIN_DOWN_START                    0x01u
#define BLE_FTMS_SPIN_DOWN_IGNORE                   0x02u

/* Spin Down target speed window (0.01 km/h, integer math from 11180 +/- 500 mm/s) */
#define BLE_FTMS_SPIN_DOWN_TARGET_MMPS              11180u
#define BLE_FTMS_SPIN_DOWN_TOL_MMPS                 500u
#define BLE_FTMS_SPIN_DOWN_SPEED_MMPS_TO_001KMH(mmps) \
    ((uint16_t)((((uint32_t)(mmps) * 36u) + 50u) / 100u))
#define BLE_FTMS_SPIN_DOWN_SPEED_LOW_001KMH \
    BLE_FTMS_SPIN_DOWN_SPEED_MMPS_TO_001KMH(BLE_FTMS_SPIN_DOWN_TARGET_MMPS - BLE_FTMS_SPIN_DOWN_TOL_MMPS)
#define BLE_FTMS_SPIN_DOWN_SPEED_HIGH_001KMH \
    BLE_FTMS_SPIN_DOWN_SPEED_MMPS_TO_001KMH(BLE_FTMS_SPIN_DOWN_TARGET_MMPS + BLE_FTMS_SPIN_DOWN_TOL_MMPS)

/* Control Point Result Codes */
#define BLE_FTMS_RSP_SUCCESS                        0x01u
#define BLE_FTMS_RSP_OP_CODE_NOT_SUPPORTED          0x02u
#define BLE_FTMS_RSP_INVALID_PARAMETER              0x03u
#define BLE_FTMS_RSP_OPERATION_FAILED               0x04u
#define BLE_FTMS_RSP_CONTROL_NOT_PERMITTED          0x05u

/* Fitness Machine Status OpCodes (0x2ADA) */
#define BLE_FTMS_STATUS_RESET                       0x01u
#define BLE_FTMS_STATUS_STOPPED_OR_PAUSED           0x02u
#define BLE_FTMS_STATUS_STARTED_OR_RESUMED          0x04u
#define BLE_FTMS_STATUS_TARGET_RESISTANCE           0x07u
#define BLE_FTMS_STATUS_TARGET_POWER                0x08u
#define BLE_FTMS_STATUS_INDOOR_BIKE_SIM             0x12u
#define BLE_FTMS_STATUS_WHEEL_CIRCUMFERENCE         0x13u
#define BLE_FTMS_STATUS_SPIN_DOWN                   0x14u
#define BLE_FTMS_STATUS_CONTROL_LOST                0xFFu

/* Spin Down Status values (Status Op 0x14) */
#define BLE_FTMS_SPIN_DOWN_STATUS_REQUESTED         0x01u
#define BLE_FTMS_SPIN_DOWN_STATUS_SUCCESS           0x02u
#define BLE_FTMS_SPIN_DOWN_STATUS_ERROR             0x03u
#define BLE_FTMS_SPIN_DOWN_STATUS_STOP_PEDALING     0x04u

/**@brief Collapsed calibration stage fed into edge-triggered 0x2ADA Op 0x14 tracker. */
typedef enum
{
    BLE_FTMS_CAL_STAGE_IDLE          = 0u,
    BLE_FTMS_CAL_STAGE_REQUESTED     = 1u,      /* WARMUP / ACCEL */
    BLE_FTMS_CAL_STAGE_STOP_PEDALING = 2u,      /* COAST_READY / COASTING */
    BLE_FTMS_CAL_STAGE_RESPONDING    = 3u
} ble_ftms_cal_stage_e;

/**@brief Decoded FTMS Control Point command. */
typedef struct
{
    uint8_t op_code;
    union
    {
        uint8_t resistance_level;               /* 0..100 (Op 0x04) */
        int16_t target_power_watts;             /* 0..2000 W (Op 0x05) */
        uint8_t stop_pause_param;               /* 0x01 Stop, 0x02 Pause (Op 0x08) */
        uint8_t spin_down_param;                /* 0x01 Start, 0x02 Ignore (Op 0x13) */
        struct
        {
            int16_t wind_speed_raw;             /* 0.001 m/s */
            int16_t grade_raw;                  /* 0.01 % (-20000..+20000) */
            uint8_t crr_raw;                    /* 0.0001 */
            uint8_t cw_raw;                     /* 0.01 kg/m */
            float   wind_speed_mps;
            float   grade;                      /* fraction, e.g. 0.055f = +5.5% */
            float   crr;
            float   cw;
        } sim;                                  /* Op 0x11 */
        struct
        {
            uint16_t circumference_01mm;        /* 0.1 mm */
            uint16_t circumference_mm;          /* 1801..2540 mm */
        } wheel;                                /* Op 0x12 */
    } params;
} ble_ftms_cmd_t;

/**@brief 1-deep variable-length Control Point Indication pacing queue (10 bytes). */
typedef struct
{
    bool    ind_pending;
    bool    has_queued;
    uint8_t queued_len;
    uint8_t queued_rsp[BLE_FTMS_CTRL_RSP_MAX_LEN];
} ble_ftms_ind_queue_t;

/* Static characteristic encoders */
uint8_t ble_ftms_encode_features(uint8_t out[BLE_FTMS_FEATURE_LEN]);
uint8_t ble_ftms_encode_resistance_range(uint8_t out[BLE_FTMS_RES_RANGE_LEN]);
uint8_t ble_ftms_encode_power_range(uint8_t out[BLE_FTMS_PWR_RANGE_LEN]);

/* Indoor Bike Data (0x2AD2) encoder */
uint8_t ble_ftms_encode_indoor_bike_data(float   speed_mps,
                                         uint8_t resistance_pct_half,
                                         int16_t instant_power,
                                         uint8_t out[BLE_FTMS_INDOOR_BIKE_DATA_LEN]);

/* Control Point (0x2AD9) decoder & response encoder */
bool ble_ftms_decode_ctrl_pt(const uint8_t *  p_data,
                             uint16_t         len,
                             bool             has_control,
                             bool             cal_active,
                             ble_ftms_cmd_t * p_cmd,
                             uint8_t *        p_req_op,
                             uint8_t *        p_result);

uint8_t ble_ftms_encode_ctrl_rsp(uint8_t req_op,
                                 uint8_t result,
                                 uint8_t out[BLE_FTMS_CTRL_RSP_LEN]);

uint8_t ble_ftms_encode_ctrl_rsp_spindown(uint8_t  result,
                                          uint16_t speed_low_001kmh,
                                          uint16_t speed_high_001kmh,
                                          uint8_t  out[BLE_FTMS_CTRL_RSP_MAX_LEN]);

uint8_t ble_ftms_encode_ctrl_rsp_for_cmd(uint8_t                req_op,
                                         uint8_t                result,
                                         const ble_ftms_cmd_t * p_cmd,
                                         uint8_t                out[BLE_FTMS_CTRL_RSP_MAX_LEN]);

/* Status (0x2ADA) encoders */
uint8_t ble_ftms_encode_status_for_cmd(const ble_ftms_cmd_t * p_cmd,
                                       uint8_t                out[BLE_FTMS_STATUS_MAX_LEN]);
uint8_t ble_ftms_encode_status_resistance(uint8_t level_0_100,
                                          uint8_t out[BLE_FTMS_STATUS_MAX_LEN]);
uint8_t ble_ftms_encode_status_power(int16_t watts,
                                     uint8_t out[BLE_FTMS_STATUS_MAX_LEN]);
uint8_t ble_ftms_encode_status_sim(float   wind_mps,
                                   float   grade,
                                   float   crr,
                                   float   cw,
                                   uint8_t out[BLE_FTMS_STATUS_MAX_LEN]);
uint8_t ble_ftms_encode_status_stop_pause(uint8_t param,
                                          uint8_t out[BLE_FTMS_STATUS_MAX_LEN]);
uint8_t ble_ftms_encode_status_spindown(uint8_t status,
                                        uint8_t out[BLE_FTMS_STATUS_MAX_LEN]);
uint8_t ble_ftms_encode_status_simple(uint8_t status_op,
                                      uint8_t out[BLE_FTMS_STATUS_MAX_LEN]);

/* Edge-triggered Spin Down Status transition helper (returns 0 if no notify due). */
uint8_t ble_ftms_spindown_transition(uint8_t * p_prev_stage,
                                     bool *    p_terminal_sent,
                                     uint8_t   curr_stage,
                                     bool      curr_success);

/* 1-deep variable-length Indication pacing queue */
void ble_ftms_ind_queue_reset(ble_ftms_ind_queue_t * p_q);
bool ble_ftms_ind_queue_prepare(ble_ftms_ind_queue_t * p_q,
                                const uint8_t *        p_rsp,
                                uint8_t                rsp_len,
                                uint8_t                out_rsp[BLE_FTMS_CTRL_RSP_MAX_LEN],
                                uint8_t *              p_out_len);
void ble_ftms_ind_queue_mark_sent(ble_ftms_ind_queue_t * p_q);
void ble_ftms_ind_queue_stash(ble_ftms_ind_queue_t * p_q,
                              const uint8_t *        p_rsp,
                              uint8_t                rsp_len);
bool ble_ftms_ind_queue_on_hvc(ble_ftms_ind_queue_t * p_q,
                               uint8_t                out_rsp[BLE_FTMS_CTRL_RSP_MAX_LEN],
                               uint8_t *              p_out_len);

#endif /* BLE_FTMS_CODEC_H__ */
