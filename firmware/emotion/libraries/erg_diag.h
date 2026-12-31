/* Copyright (c) 2013-2026 Inside Ride Technologies, LLC. All Rights Reserved.
 */

/** @file
 *
 * @brief Pure SoftDevice-free ERG Diagnostics (Pages 0xF6/0xF7) wire codec
 *        and Phase 19D-Fast 4-Hz EMA (d2v)^2 standing-oscillation freeze gate.
 */

#ifndef ERG_DIAG_H__
#define ERG_DIAG_H__

#include <stdbool.h>
#include <stdint.h>

/* Manufacturer-specific ERG diagnostics page IDs */
#define ERG_DIAG_PAGE_F6                    0xF6u
#define ERG_DIAG_PAGE_F7                    0xF7u

/* Sentinel for invalid/unavailable avg_pm_watts in Page 0xF6 bytes 3..4 */
#define ERG_DIAG_AVG_PM_INVALID             0xFFFFu

/* Page 0xF6 byte 6: gate_flags bitmask */
#define ERG_DIAG_GATE_PM_PAIRED             0x01u
#define ERG_DIAG_GATE_PM_VALID              0x02u
#define ERG_DIAG_GATE_OFFSET_UPDATED        0x04u
#define ERG_DIAG_GATE_SERVO_MOVING          0x08u
#define ERG_DIAG_GATE_ACCEL_REJECT          0x10u
#define ERG_DIAG_GATE_SPEED_LOW             0x20u
#define ERG_DIAG_GATE_DEADBAND_HOLD         0x40u
#define ERG_DIAG_GATE_POWER_LIMITED         0x80u

/* Page 0xF7 byte 6: bits[1:0] erg_path */
#define ERG_DIAG_PATH_MODEL_FF              0u
#define ERG_DIAG_PATH_PM                    1u
#define ERG_DIAG_PATH_DEADBAND_HOLD         2u
#define ERG_DIAG_PATH_PAUSED                3u

/* Page 0xF7 byte 6: bit4 standing_freeze (Phase 19D-Fast EMA gate) */
#define ERG_DIAG_FLAG_STANDING_FREEZE       0x10u

/* Phase 19D-Fast EMA (d2v)^2 standing freeze gate parameters (4 Hz cadence) */
#define ERG_STANDING_EMA_ALPHA              0.20f     /* ~1.25 s time constant at 4 Hz */
#define ERG_STANDING_ASSERT_THRESH_SQ       0.04f     /* (0.20 m/s)^2 assert threshold */
#define ERG_STANDING_RELEASE_THRESH_SQ      0.0225f   /* (0.15 m/s)^2 release threshold */
#define ERG_STANDING_MAX_DT_S               0.50f     /* Reset gate on large sample gap */
#define ERG_STANDING_ASSERT_STREAK_MIN      2u        /* Require 2 consecutive 4 Hz ticks (0.5 s) */
#define ERG_STANDING_MAX_ABS_D2V_MPS        1.5f      /* Treat |d2v| > 1.5 m/s as shift spike */
#define ERG_STANDING_SHIFT_BLANK_TICKS      4u        /* Hold off 4 ticks (1.0 s) on shift spike */

/**@brief Compact 4-Hz EMA (d2v)^2 standing oscillation detector (12 B static RAM). */
typedef struct
{
    float    ema_d2v_sq;
    uint16_t v_prev1_mmps;
    uint16_t v_prev2_mmps;
    uint8_t  sample_count;
    bool     active;
    uint8_t  assert_streak;
    uint8_t  blank_ticks;
} erg_standing_gate_t;

/**@brief Compact quantized snapshot of the last resistance_adjust_internal() (14 B RAM). */
typedef struct
{
    int16_t       model_steady_watts;
    uint16_t      avg_pm_watts;
    uint16_t      target_servo_pos;
    uint16_t      adjust_speed_mmps;
    int8_t        pm_offset_2w;
    uint8_t       gate_flags;
    uint8_t       drum_delta_t_half_c;
    uint8_t       path_limit_flags;
    uint8_t       adjust_seq;
    volatile bool dirty;
} erg_diag_snapshot_t;

/* ---- Phase 19D-Fast Standing Freeze Gate ---- */

void erg_standing_gate_reset(erg_standing_gate_t * p_gate);

/**@brief Clears active/streak/EMA and holds off standing detection for at least ticks calls. */
void erg_standing_gate_blank(erg_standing_gate_t * p_gate, uint8_t ticks);

/**@brief Feeds one 4-Hz flywheel speed sample and updates standing freeze hysteresis.
 * @return Current standing_freeze state after incorporating this sample.
 */
bool erg_standing_gate_update(erg_standing_gate_t * p_gate,
                              float                 v_mps,
                              float                 dt_s,
                              float                 min_speed_mps);

bool erg_standing_gate_is_active(const erg_standing_gate_t * p_gate);

/* ---- Phase 20.2 Quantizers & Wire Encoders ---- */

int16_t  erg_diag_quantize_watts_i16(float watts);
uint16_t erg_diag_quantize_pm_u16(float avg_pm_watts, bool valid);
int8_t   erg_diag_quantize_offset_2w(float pm_offset_watts);
uint8_t  erg_diag_quantize_delta_t_half_c(float delta_t_c);
uint16_t erg_diag_quantize_speed_mmps(float speed_mps);
uint8_t  erg_diag_pack_path_limit_flags(uint8_t erg_path,
                                        uint8_t power_limit,
                                        bool    standing_freeze);

void erg_diag_snapshot_init(erg_diag_snapshot_t * p_snap, uint16_t target_servo_pos);

void erg_diag_encode_f6_from_snapshot(const erg_diag_snapshot_t * p_snap, uint8_t out[8]);
void erg_diag_encode_f7_from_snapshot(const erg_diag_snapshot_t * p_snap, uint8_t out[8]);

void erg_diag_encode_page_f6(int16_t  model_steady_watts,
                             uint16_t avg_pm_watts,
                             float    pm_offset_watts,
                             uint8_t  gate_flags,
                             uint8_t  adjust_seq,
                             uint8_t  out[8]);

void erg_diag_encode_page_f7(uint16_t target_servo_pos,
                             float    drum_delta_t_c,
                             float    adjust_speed_mps,
                             uint8_t  erg_path,
                             uint8_t  power_limit,
                             bool     standing_freeze,
                             uint8_t  adjust_seq,
                             uint8_t  out[8]);

#endif /* ERG_DIAG_H__ */
