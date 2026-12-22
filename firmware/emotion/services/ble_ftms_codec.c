/* Copyright (c) 2013-2026 Inside Ride Technologies, LLC. All Rights Reserved.
 */

#include "ble_ftms_codec.h"
#include <string.h>

static void encode_u16_le(uint16_t val, uint8_t * p_out)
{
    p_out[0] = (uint8_t)(val & 0xFFu);
    p_out[1] = (uint8_t)((val >> 8) & 0xFFu);
}

static void encode_s16_le(int16_t val, uint8_t * p_out)
{
    encode_u16_le((uint16_t)val, p_out);
}

static void encode_u32_le(uint32_t val, uint8_t * p_out)
{
    p_out[0] = (uint8_t)(val & 0xFFu);
    p_out[1] = (uint8_t)((val >> 8) & 0xFFu);
    p_out[2] = (uint8_t)((val >> 16) & 0xFFu);
    p_out[3] = (uint8_t)((val >> 24) & 0xFFu);
}

static uint16_t decode_u16_le(const uint8_t * p_in)
{
    return (uint16_t)((uint16_t)p_in[0] | ((uint16_t)p_in[1] << 8));
}

static int16_t decode_s16_le(const uint8_t * p_in)
{
    return (int16_t)decode_u16_le(p_in);
}

static int16_t float_to_s16_clamped(float val)
{
    if (!(val == val))
    {
        return 0;
    }
    if (val >= 32767.0f)
    {
        return 32767;
    }
    if (val <= -32768.0f)
    {
        return -32768;
    }
    float rounded = (val >= 0.0f) ? (val + 0.5f) : (val - 0.5f);
    if (rounded >= 32767.0f)
    {
        return 32767;
    }
    if (rounded <= -32768.0f)
    {
        return -32768;
    }
    return (int16_t)rounded;
}

static uint8_t float_to_u8_clamped(float val)
{
    if (!(val == val) || (val <= 0.0f))
    {
        return 0u;
    }
    if (val >= 255.0f)
    {
        return 255u;
    }
    float rounded = val + 0.5f;
    if (rounded >= 255.0f)
    {
        return 255u;
    }
    return (uint8_t)rounded;
}

static bool is_supported_opcode(uint8_t op)
{
    switch (op)
    {
        case BLE_FTMS_OP_REQUEST_CONTROL:
        case BLE_FTMS_OP_RESET:
        case BLE_FTMS_OP_SET_TARGET_RESISTANCE:
        case BLE_FTMS_OP_SET_TARGET_POWER:
        case BLE_FTMS_OP_START_OR_RESUME:
        case BLE_FTMS_OP_STOP_OR_PAUSE:
        case BLE_FTMS_OP_SET_INDOOR_BIKE_SIM:
        case BLE_FTMS_OP_SET_WHEEL_CIRCUMFERENCE:
        case BLE_FTMS_OP_SPIN_DOWN_CONTROL:
            return true;

        default:
            return false;
    }
}

uint8_t ble_ftms_encode_features(uint8_t out[BLE_FTMS_FEATURE_LEN])
{
    uint32_t features = BLE_FTMS_FEAT_RESISTANCE_LEVEL |
                        BLE_FTMS_FEAT_POWER_MEASUREMENT;
    uint32_t targets  = BLE_FTMS_TARGET_RESISTANCE_LEVEL |
                        BLE_FTMS_TARGET_POWER |
                        BLE_FTMS_TARGET_INDOOR_BIKE_SIM |
                        BLE_FTMS_TARGET_WHEEL_CIRCUMFERENCE |
                        BLE_FTMS_TARGET_SPIN_DOWN_CONTROL;

    encode_u32_le(features, &out[0]);
    encode_u32_le(targets, &out[4]);
    return BLE_FTMS_FEATURE_LEN;
}

uint8_t ble_ftms_encode_resistance_range(uint8_t out[BLE_FTMS_RES_RANGE_LEN])
{
    encode_s16_le(BLE_FTMS_RES_MIN, &out[0]);
    encode_s16_le(BLE_FTMS_RES_MAX, &out[2]);
    encode_u16_le(BLE_FTMS_RES_INC, &out[4]);
    return BLE_FTMS_RES_RANGE_LEN;
}

uint8_t ble_ftms_encode_power_range(uint8_t out[BLE_FTMS_PWR_RANGE_LEN])
{
    encode_s16_le(BLE_FTMS_PWR_MIN, &out[0]);
    encode_s16_le(BLE_FTMS_PWR_MAX, &out[2]);
    encode_u16_le(BLE_FTMS_PWR_INC, &out[4]);
    return BLE_FTMS_PWR_RANGE_LEN;
}

uint8_t ble_ftms_encode_indoor_bike_data(float   speed_mps,
                                         uint8_t resistance_pct_half,
                                         int16_t instant_power,
                                         uint8_t out[BLE_FTMS_INDOOR_BIKE_DATA_LEN])
{
    uint16_t speed = 0u;
    if (speed_mps > 0.0f)
    {
        float scaled = speed_mps * 360.0f + 0.5f;
        speed = (scaled >= 65535.0f) ? 65535u : (uint16_t)scaled;
    }

    uint16_t res_u = (uint16_t)(resistance_pct_half / 2u);
    if (res_u > (uint16_t)BLE_FTMS_RES_MAX)
    {
        res_u = (uint16_t)BLE_FTMS_RES_MAX;
    }

    encode_u16_le(BLE_FTMS_IBD_FLAGS, &out[0]);
    encode_u16_le(speed, &out[2]);
    encode_s16_le((int16_t)res_u, &out[4]);
    encode_s16_le(instant_power, &out[6]);
    return BLE_FTMS_INDOOR_BIKE_DATA_LEN;
}

bool ble_ftms_decode_ctrl_pt(const uint8_t *  p_data,
                             uint16_t         len,
                             bool             has_control,
                             bool             cal_active,
                             ble_ftms_cmd_t * p_cmd,
                             uint8_t *        p_req_op,
                             uint8_t *        p_result)
{
    ble_ftms_cmd_t cmd;

    if (p_data == NULL || len == 0u)
    {
        return false;
    }

    uint8_t op = p_data[0];
    if (p_req_op != NULL)
    {
        *p_req_op = op;
    }
    if (p_cmd != NULL)
    {
        memset(p_cmd, 0, sizeof(*p_cmd));
    }

    /* 1. Unsupported OpCode -> 0x02 */
    if (!is_supported_opcode(op))
    {
        if (p_result != NULL)
        {
            *p_result = BLE_FTMS_RSP_OP_CODE_NOT_SUPPORTED;
        }
        return true;
    }

    /* 2. Control permission check -> 0x05 */
    if ((op != BLE_FTMS_OP_REQUEST_CONTROL) && !has_control)
    {
        if (p_result != NULL)
        {
            *p_result = BLE_FTMS_RSP_CONTROL_NOT_PERMITTED;
        }
        return true;
    }

    /* 3. Payload length and parameter bounds -> 0x03 */
    memset(&cmd, 0, sizeof(cmd));
    cmd.op_code = op;
    bool valid_param = false;

    switch (op)
    {
        case BLE_FTMS_OP_REQUEST_CONTROL:
        case BLE_FTMS_OP_RESET:
        case BLE_FTMS_OP_START_OR_RESUME:
            valid_param = (len == 1u);
            break;

        case BLE_FTMS_OP_SET_TARGET_RESISTANCE:
            if (len == 2u)
            {
                uint8_t raw_u8 = p_data[1];
                if (raw_u8 <= (uint8_t)BLE_FTMS_RES_MAX)
                {
                    cmd.params.resistance_level = raw_u8;
                    valid_param = true;
                }
            }
            else if (len == 3u)
            {
                int16_t raw_s16 = decode_s16_le(&p_data[1]);
                if ((raw_s16 >= BLE_FTMS_RES_MIN) && (raw_s16 <= BLE_FTMS_RES_MAX))
                {
                    cmd.params.resistance_level = (uint8_t)raw_s16;
                    valid_param = true;
                }
            }
            break;

        case BLE_FTMS_OP_SET_TARGET_POWER:
            if (len == 3u)
            {
                int16_t watts = decode_s16_le(&p_data[1]);
                if ((watts >= BLE_FTMS_PWR_MIN) && (watts <= BLE_FTMS_PWR_MAX))
                {
                    cmd.params.target_power_watts = watts;
                    valid_param = true;
                }
            }
            break;

        case BLE_FTMS_OP_STOP_OR_PAUSE:
            if (len == 2u)
            {
                uint8_t param = p_data[1];
                if ((param == BLE_FTMS_STOP_PAUSE_STOP) || (param == BLE_FTMS_STOP_PAUSE_PAUSE))
                {
                    cmd.params.stop_pause_param = param;
                    valid_param = true;
                }
            }
            break;

        case BLE_FTMS_OP_SET_INDOOR_BIKE_SIM:
            if (len == 7u)
            {
                int16_t wind_raw  = decode_s16_le(&p_data[1]);
                int16_t grade_raw = decode_s16_le(&p_data[3]);
                uint8_t crr_raw   = p_data[5];
                uint8_t cw_raw    = p_data[6];

                if ((grade_raw >= BLE_FTMS_GRADE_RAW_MIN) && (grade_raw <= BLE_FTMS_GRADE_RAW_MAX))
                {
                    cmd.params.sim.wind_speed_raw = wind_raw;
                    cmd.params.sim.grade_raw      = grade_raw;
                    cmd.params.sim.crr_raw        = crr_raw;
                    cmd.params.sim.cw_raw         = cw_raw;
                    cmd.params.sim.wind_speed_mps = (float)wind_raw * 0.001f;
                    cmd.params.sim.grade          = (float)grade_raw * 0.0001f;
                    cmd.params.sim.crr            = (float)crr_raw * 0.0001f;
                    cmd.params.sim.cw             = (float)cw_raw * 0.01f;
                    valid_param = true;
                }
            }
            break;

        case BLE_FTMS_OP_SET_WHEEL_CIRCUMFERENCE:
            if (len == 3u)
            {
                uint16_t circ_01mm = decode_u16_le(&p_data[1]);
                uint16_t mm        = circ_01mm / 10u;
                if ((mm >= BLE_FTMS_WHEEL_MIN_MM) && (mm <= BLE_FTMS_WHEEL_MAX_MM))
                {
                    cmd.params.wheel.circumference_01mm = circ_01mm;
                    cmd.params.wheel.circumference_mm   = mm;
                    valid_param = true;
                }
            }
            break;

        case BLE_FTMS_OP_SPIN_DOWN_CONTROL:
            if (len == 2u)
            {
                uint8_t param = p_data[1];
                if ((param == BLE_FTMS_SPIN_DOWN_START) || (param == BLE_FTMS_SPIN_DOWN_IGNORE))
                {
                    cmd.params.spin_down_param = param;
                    valid_param = true;
                }
            }
            break;

        default:
            break;
    }

    if (!valid_param)
    {
        if (p_result != NULL)
        {
            *p_result = BLE_FTMS_RSP_INVALID_PARAMETER;
        }
        return true;
    }

    /* 4. Calibration-active guard -> 0x04 (Request Control and Spin Down Ignore allowed) */
    bool allow_during_cal = (op == BLE_FTMS_OP_REQUEST_CONTROL) ||
                            ((op == BLE_FTMS_OP_SPIN_DOWN_CONTROL) &&
                             (cmd.params.spin_down_param == BLE_FTMS_SPIN_DOWN_IGNORE));
    if (!allow_during_cal && cal_active)
    {
        if (p_result != NULL)
        {
            *p_result = BLE_FTMS_RSP_OPERATION_FAILED;
        }
        return true;
    }

    /* 5. Valid command -> 0x01 */
    if (p_cmd != NULL)
    {
        *p_cmd = cmd;
    }
    if (p_result != NULL)
    {
        *p_result = BLE_FTMS_RSP_SUCCESS;
    }
    return true;
}

uint8_t ble_ftms_encode_ctrl_rsp(uint8_t req_op,
                                 uint8_t result,
                                 uint8_t out[BLE_FTMS_CTRL_RSP_LEN])
{
    out[0] = BLE_FTMS_OP_RESPONSE_CODE;
    out[1] = req_op;
    out[2] = result;
    return BLE_FTMS_CTRL_RSP_LEN;
}

uint8_t ble_ftms_encode_ctrl_rsp_spindown(uint8_t  result,
                                          uint16_t speed_low_001kmh,
                                          uint16_t speed_high_001kmh,
                                          uint8_t  out[BLE_FTMS_CTRL_RSP_MAX_LEN])
{
    out[0] = BLE_FTMS_OP_RESPONSE_CODE;
    out[1] = BLE_FTMS_OP_SPIN_DOWN_CONTROL;
    out[2] = result;
    if (result == BLE_FTMS_RSP_SUCCESS)
    {
        encode_u16_le(speed_low_001kmh, &out[3]);
        encode_u16_le(speed_high_001kmh, &out[5]);
        return BLE_FTMS_CTRL_RSP_MAX_LEN;
    }
    return BLE_FTMS_CTRL_RSP_LEN;
}

uint8_t ble_ftms_encode_ctrl_rsp_for_cmd(uint8_t                req_op,
                                         uint8_t                result,
                                         const ble_ftms_cmd_t * p_cmd,
                                         uint8_t                out[BLE_FTMS_CTRL_RSP_MAX_LEN])
{
    if ((req_op == BLE_FTMS_OP_SPIN_DOWN_CONTROL) &&
        (result == BLE_FTMS_RSP_SUCCESS) &&
        (p_cmd != NULL) &&
        (p_cmd->params.spin_down_param == BLE_FTMS_SPIN_DOWN_START))
    {
        return ble_ftms_encode_ctrl_rsp_spindown(result,
                                                 BLE_FTMS_SPIN_DOWN_SPEED_LOW_001KMH,
                                                 BLE_FTMS_SPIN_DOWN_SPEED_HIGH_001KMH,
                                                 out);
    }
    return ble_ftms_encode_ctrl_rsp(req_op, result, out);
}

uint8_t ble_ftms_encode_status_for_cmd(const ble_ftms_cmd_t * p_cmd,
                                       uint8_t                out[BLE_FTMS_STATUS_MAX_LEN])
{
    if (p_cmd == NULL)
    {
        return 0u;
    }

    switch (p_cmd->op_code)
    {
        case BLE_FTMS_OP_RESET:
            return ble_ftms_encode_status_simple(BLE_FTMS_STATUS_RESET, out);

        case BLE_FTMS_OP_SET_TARGET_RESISTANCE:
            return ble_ftms_encode_status_resistance(p_cmd->params.resistance_level, out);

        case BLE_FTMS_OP_SET_TARGET_POWER:
            return ble_ftms_encode_status_power(p_cmd->params.target_power_watts, out);

        case BLE_FTMS_OP_START_OR_RESUME:
            return ble_ftms_encode_status_simple(BLE_FTMS_STATUS_STARTED_OR_RESUMED, out);

        case BLE_FTMS_OP_STOP_OR_PAUSE:
            return ble_ftms_encode_status_stop_pause(p_cmd->params.stop_pause_param, out);

        case BLE_FTMS_OP_SET_INDOOR_BIKE_SIM:
            out[0] = BLE_FTMS_STATUS_INDOOR_BIKE_SIM;
            encode_s16_le(p_cmd->params.sim.wind_speed_raw, &out[1]);
            encode_s16_le(p_cmd->params.sim.grade_raw, &out[3]);
            out[5] = p_cmd->params.sim.crr_raw;
            out[6] = p_cmd->params.sim.cw_raw;
            return 7u;

        case BLE_FTMS_OP_SET_WHEEL_CIRCUMFERENCE:
            out[0] = BLE_FTMS_STATUS_WHEEL_CIRCUMFERENCE;
            encode_u16_le(p_cmd->params.wheel.circumference_01mm, &out[1]);
            return 3u;

        default:
            return 0u;
    }
}

uint8_t ble_ftms_encode_status_resistance(uint8_t level_0_100,
                                          uint8_t out[BLE_FTMS_STATUS_MAX_LEN])
{
    if (level_0_100 > (uint8_t)BLE_FTMS_RES_MAX)
    {
        level_0_100 = (uint8_t)BLE_FTMS_RES_MAX;
    }
    out[0] = BLE_FTMS_STATUS_TARGET_RESISTANCE;
    out[1] = level_0_100;
    return 2u;
}

uint8_t ble_ftms_encode_status_power(int16_t watts,
                                     uint8_t out[BLE_FTMS_STATUS_MAX_LEN])
{
    out[0] = BLE_FTMS_STATUS_TARGET_POWER;
    encode_s16_le(watts, &out[1]);
    return 3u;
}

uint8_t ble_ftms_encode_status_sim(float   wind_mps,
                                   float   grade,
                                   float   crr,
                                   float   cw,
                                   uint8_t out[BLE_FTMS_STATUS_MAX_LEN])
{
    int16_t wind_raw  = float_to_s16_clamped(wind_mps * 1000.0f);
    int16_t grade_raw = float_to_s16_clamped(grade * 10000.0f);
    uint8_t crr_raw   = float_to_u8_clamped(crr * 10000.0f);
    uint8_t cw_raw    = float_to_u8_clamped(cw * 100.0f);

    out[0] = BLE_FTMS_STATUS_INDOOR_BIKE_SIM;
    encode_s16_le(wind_raw, &out[1]);
    encode_s16_le(grade_raw, &out[3]);
    out[5] = crr_raw;
    out[6] = cw_raw;
    return 7u;
}

uint8_t ble_ftms_encode_status_stop_pause(uint8_t param,
                                          uint8_t out[BLE_FTMS_STATUS_MAX_LEN])
{
    out[0] = BLE_FTMS_STATUS_STOPPED_OR_PAUSED;
    out[1] = param;
    return 2u;
}

uint8_t ble_ftms_encode_status_spindown(uint8_t status,
                                        uint8_t out[BLE_FTMS_STATUS_MAX_LEN])
{
    out[0] = BLE_FTMS_STATUS_SPIN_DOWN;
    out[1] = status;
    return 2u;
}

uint8_t ble_ftms_encode_status_simple(uint8_t status_op,
                                      uint8_t out[BLE_FTMS_STATUS_MAX_LEN])
{
    out[0] = status_op;
    return 1u;
}

uint8_t ble_ftms_spindown_transition(uint8_t * p_prev_stage,
                                     bool *    p_terminal_sent,
                                     uint8_t   curr_stage,
                                     bool      curr_success)
{
    if (p_prev_stage == NULL || p_terminal_sent == NULL)
    {
        return 0u;
    }

    uint8_t prev_stage    = *p_prev_stage;
    bool    terminal_sent = *p_terminal_sent;

    switch (curr_stage)
    {
        case BLE_FTMS_CAL_STAGE_REQUESTED:
            if (prev_stage != (uint8_t)BLE_FTMS_CAL_STAGE_REQUESTED)
            {
                *p_prev_stage    = (uint8_t)BLE_FTMS_CAL_STAGE_REQUESTED;
                *p_terminal_sent = false;
                return BLE_FTMS_SPIN_DOWN_STATUS_REQUESTED;
            }
            return 0u;

        case BLE_FTMS_CAL_STAGE_STOP_PEDALING:
            if (prev_stage != (uint8_t)BLE_FTMS_CAL_STAGE_STOP_PEDALING)
            {
                *p_prev_stage    = (uint8_t)BLE_FTMS_CAL_STAGE_STOP_PEDALING;
                *p_terminal_sent = false;
                return BLE_FTMS_SPIN_DOWN_STATUS_STOP_PEDALING;
            }
            return 0u;

        case BLE_FTMS_CAL_STAGE_RESPONDING:
            if (!terminal_sent)
            {
                *p_prev_stage    = (uint8_t)BLE_FTMS_CAL_STAGE_RESPONDING;
                *p_terminal_sent = true;
                return curr_success ? BLE_FTMS_SPIN_DOWN_STATUS_SUCCESS
                                    : BLE_FTMS_SPIN_DOWN_STATUS_ERROR;
            }
            return 0u;

        case BLE_FTMS_CAL_STAGE_IDLE:
        default:
            *p_prev_stage    = (uint8_t)BLE_FTMS_CAL_STAGE_IDLE;
            *p_terminal_sent = false;
            if ((prev_stage != (uint8_t)BLE_FTMS_CAL_STAGE_IDLE) && !terminal_sent)
            {
                return BLE_FTMS_SPIN_DOWN_STATUS_ERROR;
            }
            return 0u;
    }
}

void ble_ftms_ind_queue_reset(ble_ftms_ind_queue_t * p_q)
{
    if (p_q == NULL)
    {
        return;
    }
    memset(p_q, 0, sizeof(*p_q));
}

bool ble_ftms_ind_queue_prepare(ble_ftms_ind_queue_t * p_q,
                                const uint8_t *        p_rsp,
                                uint8_t                rsp_len,
                                uint8_t                out_rsp[BLE_FTMS_CTRL_RSP_MAX_LEN],
                                uint8_t *              p_out_len)
{
    if (p_rsp == NULL || rsp_len == 0u || rsp_len > BLE_FTMS_CTRL_RSP_MAX_LEN)
    {
        return false;
    }

    if ((p_q == NULL) || !p_q->ind_pending)
    {
        if (out_rsp != NULL)
        {
            memcpy(out_rsp, p_rsp, rsp_len);
        }
        if (p_out_len != NULL)
        {
            *p_out_len = rsp_len;
        }
        return true;
    }

    memcpy(p_q->queued_rsp, p_rsp, rsp_len);
    p_q->queued_len = rsp_len;
    p_q->has_queued = true;
    return false;
}

void ble_ftms_ind_queue_mark_sent(ble_ftms_ind_queue_t * p_q)
{
    if (p_q != NULL)
    {
        p_q->ind_pending = true;
    }
}

void ble_ftms_ind_queue_stash(ble_ftms_ind_queue_t * p_q,
                              const uint8_t *        p_rsp,
                              uint8_t                rsp_len)
{
    if (p_q != NULL && p_rsp != NULL && rsp_len > 0u && rsp_len <= BLE_FTMS_CTRL_RSP_MAX_LEN)
    {
        memcpy(p_q->queued_rsp, p_rsp, rsp_len);
        p_q->queued_len  = rsp_len;
        p_q->has_queued  = true;
        p_q->ind_pending = true;
    }
}

bool ble_ftms_ind_queue_on_hvc(ble_ftms_ind_queue_t * p_q,
                               uint8_t                out_rsp[BLE_FTMS_CTRL_RSP_MAX_LEN],
                               uint8_t *              p_out_len)
{
    if (p_q == NULL)
    {
        return false;
    }

    p_q->ind_pending = false;
    if (p_q->has_queued && p_q->queued_len > 0u && p_q->queued_len <= BLE_FTMS_CTRL_RSP_MAX_LEN)
    {
        uint8_t len = p_q->queued_len;
        if (out_rsp != NULL)
        {
            memcpy(out_rsp, p_q->queued_rsp, len);
        }
        if (p_out_len != NULL)
        {
            *p_out_len = len;
        }
        p_q->queued_len = 0u;
        p_q->has_queued = false;
        return true;
    }

    p_q->queued_len = 0u;
    p_q->has_queued = false;
    return false;
}
