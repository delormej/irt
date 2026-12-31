/* Copyright (c) 2013-2026 Inside Ride Technologies, LLC. All Rights Reserved.
 */

#include "erg_diag.h"
#include <math.h>
#include <stddef.h>
#include <string.h>

typedef char erg_standing_gate_size_check[(sizeof(erg_standing_gate_t) <= 12u) ? 1 : -1];
typedef char erg_diag_snapshot_size_check[(sizeof(erg_diag_snapshot_t) <= 14u) ? 1 : -1];

void erg_standing_gate_reset(erg_standing_gate_t * p_gate)
{
    if (p_gate == NULL)
    {
        return;
    }
    p_gate->ema_d2v_sq    = 0.0f;
    p_gate->v_prev1_mmps  = 0u;
    p_gate->v_prev2_mmps  = 0u;
    p_gate->sample_count  = 0u;
    p_gate->active        = false;
    p_gate->assert_streak = 0u;
    p_gate->blank_ticks   = 0u;
}

void erg_standing_gate_blank(erg_standing_gate_t * p_gate, uint8_t ticks)
{
    if (p_gate == NULL)
    {
        return;
    }
    p_gate->active        = false;
    p_gate->assert_streak = 0u;
    p_gate->ema_d2v_sq    = 0.0f;
    if (ticks > p_gate->blank_ticks)
    {
        p_gate->blank_ticks = ticks;
    }
}

bool erg_standing_gate_update(erg_standing_gate_t * p_gate,
                              float                 v_mps,
                              float                 dt_s,
                              float                 min_speed_mps)
{
    if (p_gate == NULL)
    {
        return false;
    }

    if (!isfinite(v_mps) || !(v_mps > 0.0f) || (v_mps < min_speed_mps) ||
        !isfinite(dt_s) || !(dt_s > 0.0f) || (dt_s > ERG_STANDING_MAX_DT_S))
    {
        erg_standing_gate_reset(p_gate);
        return false;
    }

    uint16_t v_mmps = erg_diag_quantize_speed_mmps(v_mps);

    if (p_gate->blank_ticks > 0u)
    {
        p_gate->blank_ticks--;
        p_gate->active        = false;
        p_gate->assert_streak = 0u;
        p_gate->ema_d2v_sq    = 0.0f;
        p_gate->v_prev2_mmps  = p_gate->v_prev1_mmps;
        p_gate->v_prev1_mmps  = v_mmps;
        if (p_gate->sample_count < 2u)
        {
            p_gate->sample_count++;
        }
        return false;
    }

    if (p_gate->sample_count == 0u)
    {
        p_gate->v_prev1_mmps = v_mmps;
        p_gate->sample_count = 1u;
        return p_gate->active;
    }

    if (p_gate->sample_count == 1u)
    {
        p_gate->v_prev2_mmps = p_gate->v_prev1_mmps;
        p_gate->v_prev1_mmps = v_mmps;
        p_gate->sample_count = 2u;
        return p_gate->active;
    }

    int32_t d2v_mmps = (int32_t)v_mmps -
                       (2 * (int32_t)p_gate->v_prev1_mmps) +
                       (int32_t)p_gate->v_prev2_mmps;
    float d2v = (float)d2v_mmps * 0.001f;

    if (fabsf(d2v) > ERG_STANDING_MAX_ABS_D2V_MPS)
    {
        erg_standing_gate_blank(p_gate, ERG_STANDING_SHIFT_BLANK_TICKS);
        p_gate->v_prev2_mmps = p_gate->v_prev1_mmps;
        p_gate->v_prev1_mmps = v_mmps;
        return false;
    }

    float d2v_sq = d2v * d2v;

    p_gate->ema_d2v_sq  += ERG_STANDING_EMA_ALPHA * (d2v_sq - p_gate->ema_d2v_sq);
    p_gate->v_prev2_mmps = p_gate->v_prev1_mmps;
    p_gate->v_prev1_mmps = v_mmps;

    if (!p_gate->active)
    {
        if (p_gate->ema_d2v_sq > ERG_STANDING_ASSERT_THRESH_SQ)
        {
            if (p_gate->assert_streak < 255u)
            {
                p_gate->assert_streak++;
            }
            if (p_gate->assert_streak >= ERG_STANDING_ASSERT_STREAK_MIN)
            {
                p_gate->active = true;
            }
        }
        else
        {
            p_gate->assert_streak = 0u;
        }
    }
    else if (p_gate->ema_d2v_sq < ERG_STANDING_RELEASE_THRESH_SQ)
    {
        p_gate->active        = false;
        p_gate->assert_streak = 0u;
    }

    return p_gate->active;
}

bool erg_standing_gate_is_active(const erg_standing_gate_t * p_gate)
{
    return (p_gate != NULL) && p_gate->active;
}

static int32_t round_clamp_f(float val, float lo, float hi)
{
    if (!isfinite(val))
    {
        if (isnan(val))
        {
            return 0;
        }
        val = (val > 0.0f) ? hi : lo;
    }
    if (val >= hi)
    {
        return (int32_t)hi;
    }
    if (val <= lo)
    {
        return (int32_t)lo;
    }
    return (val >= 0.0f) ? (int32_t)(val + 0.5f) : (int32_t)(val - 0.5f);
}

int16_t erg_diag_quantize_watts_i16(float watts)
{
    return (int16_t)round_clamp_f(watts, -32768.0f, 32767.0f);
}

uint16_t erg_diag_quantize_pm_u16(float avg_pm_watts, bool valid)
{
    if (!valid || !isfinite(avg_pm_watts))
    {
        return ERG_DIAG_AVG_PM_INVALID;
    }
    return (uint16_t)round_clamp_f(avg_pm_watts, 0.0f, 65534.0f);
}

int8_t erg_diag_quantize_offset_2w(float pm_offset_watts)
{
    return (int8_t)round_clamp_f(pm_offset_watts * 0.5f, -127.0f, 127.0f);
}

uint8_t erg_diag_quantize_delta_t_half_c(float delta_t_c)
{
    return (uint8_t)round_clamp_f(delta_t_c * 2.0f, 0.0f, 255.0f);
}

uint16_t erg_diag_quantize_speed_mmps(float speed_mps)
{
    return (uint16_t)round_clamp_f(speed_mps * 1000.0f, 0.0f, 65535.0f);
}

uint8_t erg_diag_pack_path_limit_flags(uint8_t erg_path,
                                       uint8_t power_limit,
                                       bool    standing_freeze)
{
    return (uint8_t)((erg_path & 0x03u) |
                     ((power_limit & 0x03u) << 2u) |
                     (standing_freeze ? ERG_DIAG_FLAG_STANDING_FREEZE : 0u));
}

void erg_diag_snapshot_init(erg_diag_snapshot_t * p_snap, uint16_t target_servo_pos)
{
    if (p_snap == NULL)
    {
        return;
    }
    memset(p_snap, 0, sizeof(*p_snap));
    p_snap->avg_pm_watts     = ERG_DIAG_AVG_PM_INVALID;
    p_snap->target_servo_pos = target_servo_pos;
}

void erg_diag_encode_f6_from_snapshot(const erg_diag_snapshot_t * p_snap, uint8_t out[8])
{
    if (out == NULL)
    {
        return;
    }
    if (p_snap == NULL)
    {
        out[0] = ERG_DIAG_PAGE_F6;
        out[1] = 0u;
        out[2] = 0u;
        out[3] = 0xFFu;
        out[4] = 0xFFu;
        out[5] = 0u;
        out[6] = 0u;
        out[7] = 0u;
        return;
    }

    uint16_t model_u16 = (uint16_t)p_snap->model_steady_watts;
    out[0] = ERG_DIAG_PAGE_F6;
    out[1] = (uint8_t)(model_u16 & 0xFFu);
    out[2] = (uint8_t)((model_u16 >> 8u) & 0xFFu);
    out[3] = (uint8_t)(p_snap->avg_pm_watts & 0xFFu);
    out[4] = (uint8_t)((p_snap->avg_pm_watts >> 8u) & 0xFFu);
    out[5] = (uint8_t)p_snap->pm_offset_2w;
    out[6] = p_snap->gate_flags;
    out[7] = p_snap->adjust_seq;
}

void erg_diag_encode_f7_from_snapshot(const erg_diag_snapshot_t * p_snap, uint8_t out[8])
{
    if (out == NULL)
    {
        return;
    }
    if (p_snap == NULL)
    {
        memset(out, 0, 8u);
        out[0] = ERG_DIAG_PAGE_F7;
        return;
    }

    out[0] = ERG_DIAG_PAGE_F7;
    out[1] = (uint8_t)(p_snap->target_servo_pos & 0xFFu);
    out[2] = (uint8_t)((p_snap->target_servo_pos >> 8u) & 0xFFu);
    out[3] = p_snap->drum_delta_t_half_c;
    out[4] = (uint8_t)(p_snap->adjust_speed_mmps & 0xFFu);
    out[5] = (uint8_t)((p_snap->adjust_speed_mmps >> 8u) & 0xFFu);
    out[6] = p_snap->path_limit_flags;
    out[7] = p_snap->adjust_seq;
}

void erg_diag_encode_page_f6(int16_t  model_steady_watts,
                             uint16_t avg_pm_watts,
                             float    pm_offset_watts,
                             uint8_t  gate_flags,
                             uint8_t  adjust_seq,
                             uint8_t  out[8])
{
    erg_diag_snapshot_t snap;
    memset(&snap, 0, sizeof(snap));
    snap.model_steady_watts = model_steady_watts;
    snap.avg_pm_watts       = avg_pm_watts;
    snap.pm_offset_2w       = erg_diag_quantize_offset_2w(pm_offset_watts);
    snap.gate_flags         = gate_flags;
    snap.adjust_seq         = adjust_seq;
    erg_diag_encode_f6_from_snapshot(&snap, out);
}

void erg_diag_encode_page_f7(uint16_t target_servo_pos,
                             float    drum_delta_t_c,
                             float    adjust_speed_mps,
                             uint8_t  erg_path,
                             uint8_t  power_limit,
                             bool     standing_freeze,
                             uint8_t  adjust_seq,
                             uint8_t  out[8])
{
    erg_diag_snapshot_t snap;
    memset(&snap, 0, sizeof(snap));
    snap.target_servo_pos    = target_servo_pos;
    snap.drum_delta_t_half_c = erg_diag_quantize_delta_t_half_c(drum_delta_t_c);
    snap.adjust_speed_mmps   = erg_diag_quantize_speed_mmps(adjust_speed_mps);
    snap.path_limit_flags    = erg_diag_pack_path_limit_flags(erg_path, power_limit, standing_freeze);
    snap.adjust_seq          = adjust_seq;
    erg_diag_encode_f7_from_snapshot(&snap, out);
}
