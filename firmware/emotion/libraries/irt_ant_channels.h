/* Copyright (c) 2013-2026 Inside Ride Technologies, LLC. All Rights Reserved.
 */

/** @file
 *
 * @brief Pure SoftDevice-free helpers for configurable auxiliary ANT+ channels
 *        (Bike Speed Ch 3 and Remote Control Ch 2).
 */

#ifndef IRT_ANT_CHANNELS_H__
#define IRT_ANT_CHANNELS_H__

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/* Wire mask bits in 0xF0:0x67:0x22 byte 3 */
#define IRT_ANT_CH_MASK_SPEED       0x01u
#define IRT_ANT_CH_MASK_CTRL        0x02u
#define IRT_ANT_CH_MASK_VALID       (IRT_ANT_CH_MASK_SPEED | IRT_ANT_CH_MASK_CTRL)

/* Persistent bit positions inside user_profile_t.settings (uint16_t) */
#define IRT_SETTINGS_BLE_CPS_BIT        0x0002u /* bit 1: SETTING_BLE_CPS_ENABLED */
#define IRT_SETTINGS_ANT_CTRL_BIT       0x0004u /* bit 2: SETTING_ANT_CTRL_ENABLED */
#define IRT_SETTINGS_ANT_ERG_DIAG_BIT   0x0020u /* bit 5: SETTING_ANT_ERG_DIAG_ENABLED */
#define IRT_SETTINGS_ANT_SPEED_BIT      0x0040u /* bit 6: SETTING_ANT_BIKE_SPEED_ENABLED */
#define IRT_SETTINGS_ANT_CH_MASK        (IRT_SETTINGS_ANT_CTRL_BIT | IRT_SETTINGS_ANT_SPEED_BIT)

/* 1-byte async close/open FSM state flags */
#define ANT_AUX_FLAG_DESIRED        0x01u
#define ANT_AUX_FLAG_OPEN           0x02u
#define ANT_AUX_FLAG_CLOSING        0x04u

typedef enum
{
    ANT_AUX_ACT_NONE = 0u,
    ANT_AUX_ACT_OPEN,
    ANT_AUX_ACT_CLOSE
} ant_aux_action_e;

static inline bool irt_ant_channels_mask_is_valid(uint8_t mask)
{
    return (mask & (uint8_t)~IRT_ANT_CH_MASK_VALID) == 0u;
}

static inline bool irt_ant_sp_setting_enabled(uint16_t settings)
{
    return (settings & IRT_SETTINGS_ANT_SPEED_BIT) != 0u;
}

static inline bool irt_ant_ctrl_setting_enabled(uint16_t settings)
{
    return (settings & IRT_SETTINGS_ANT_CTRL_BIT) != 0u;
}

static inline bool irt_ble_cps_value_is_valid(uint8_t val)
{
    return val <= 1u;
}

static inline bool irt_ble_cps_setting_enabled(uint16_t settings)
{
    return (settings & IRT_SETTINGS_BLE_CPS_BIT) != 0u;
}

static inline bool irt_ant_erg_diag_value_is_valid(uint8_t val)
{
    return val <= 1u;
}

static inline bool irt_ant_erg_diag_setting_enabled(uint16_t settings)
{
    return (settings & IRT_SETTINGS_ANT_ERG_DIAG_BIT) != 0u;
}

/**@brief Applies a 2-bit channel mask to user_profile_t.settings while preserving
 *        every bit outside (IRT_SETTINGS_ANT_CTRL_BIT | IRT_SETTINGS_ANT_SPEED_BIT).
 *
 * @return true iff mask is valid and the resulting settings value changed.
 */
static inline bool irt_ant_channels_apply_mask(uint16_t   current_settings,
                                               uint8_t    mask,
                                               uint16_t * p_next_settings)
{
    if (!irt_ant_channels_mask_is_valid(mask))
    {
        return false;
    }

    uint16_t next = (uint16_t)(current_settings & (uint16_t)~IRT_SETTINGS_ANT_CH_MASK);
    if ((mask & IRT_ANT_CH_MASK_SPEED) != 0u)
    {
        next |= IRT_SETTINGS_ANT_SPEED_BIT;
    }
    if ((mask & IRT_ANT_CH_MASK_CTRL) != 0u)
    {
        next |= IRT_SETTINGS_ANT_CTRL_BIT;
    }

    if (next == current_settings)
    {
        return false;
    }

    if (p_next_settings != NULL)
    {
        *p_next_settings = next;
    }
    return true;
}

/**@brief Applies a boolean BLE CPS setting (0=OFF, 1=ON) to user_profile_t.settings
 *        while preserving every bit outside IRT_SETTINGS_BLE_CPS_BIT.
 *
 * @return true iff val is valid and the resulting settings value changed.
 */
static inline bool irt_ble_cps_apply_setting(uint16_t   current_settings,
                                             uint8_t    val,
                                             uint16_t * p_next_settings)
{
    if (!irt_ble_cps_value_is_valid(val))
    {
        return false;
    }

    uint16_t next = (uint16_t)(current_settings & (uint16_t)~IRT_SETTINGS_BLE_CPS_BIT);
    if (val != 0u)
    {
        next |= IRT_SETTINGS_BLE_CPS_BIT;
    }

    if (next == current_settings)
    {
        return false;
    }

    if (p_next_settings != NULL)
    {
        *p_next_settings = next;
    }
    return true;
}

/**@brief Applies a boolean ANT+ ERG diagnostics setting (0=OFF, 1=ON) to user_profile_t.settings
 *        while preserving every bit outside IRT_SETTINGS_ANT_ERG_DIAG_BIT.
 *
 * @return true iff val is valid and the resulting settings value changed.
 */
static inline bool irt_ant_erg_diag_apply_setting(uint16_t   current_settings,
                                                  uint8_t    val,
                                                  uint16_t * p_next_settings)
{
    if (!irt_ant_erg_diag_value_is_valid(val))
    {
        return false;
    }

    uint16_t next = (uint16_t)(current_settings & (uint16_t)~IRT_SETTINGS_ANT_ERG_DIAG_BIT);
    if (val != 0u)
    {
        next |= IRT_SETTINGS_ANT_ERG_DIAG_BIT;
    }

    if (next == current_settings)
    {
        return false;
    }

    if (p_next_settings != NULL)
    {
        *p_next_settings = next;
    }
    return true;
}

static inline ant_aux_action_e ant_aux_ch_request(uint8_t * p_flags, bool enable)
{
    if (p_flags == NULL)
    {
        return ANT_AUX_ACT_NONE;
    }

    uint8_t flags = *p_flags;
    if (enable)
    {
        flags |= ANT_AUX_FLAG_DESIRED;
        *p_flags = flags;
        if ((flags & (ANT_AUX_FLAG_OPEN | ANT_AUX_FLAG_CLOSING)) != 0u)
        {
            return ANT_AUX_ACT_NONE;
        }
        return ANT_AUX_ACT_OPEN;
    }

    flags &= (uint8_t)~ANT_AUX_FLAG_DESIRED;
    *p_flags = flags;
    if ((flags & ANT_AUX_FLAG_CLOSING) != 0u || (flags & ANT_AUX_FLAG_OPEN) == 0u)
    {
        return ANT_AUX_ACT_NONE;
    }
    return ANT_AUX_ACT_CLOSE;
}

static inline void ant_aux_ch_on_open_result(uint8_t * p_flags,
                                             bool      err_ok,
                                             bool      err_wrong_state,
                                             bool      hw_active)
{
    if (p_flags == NULL)
    {
        return;
    }

    if (err_ok || (err_wrong_state && hw_active))
    {
        *p_flags = (uint8_t)((*p_flags | ANT_AUX_FLAG_OPEN) & (uint8_t)~ANT_AUX_FLAG_CLOSING);
    }
    else
    {
        *p_flags &= (uint8_t)~ANT_AUX_FLAG_OPEN;
    }
}

static inline void ant_aux_ch_on_close_result(uint8_t * p_flags,
                                              bool      err_ok,
                                              bool      err_wrong_state,
                                              bool      hw_closed)
{
    if (p_flags == NULL)
    {
        return;
    }

    if (err_ok)
    {
        *p_flags = (uint8_t)((*p_flags & (uint8_t)~ANT_AUX_FLAG_OPEN) | ANT_AUX_FLAG_CLOSING);
    }
    else if (err_wrong_state && hw_closed)
    {
        *p_flags &= (uint8_t)~(ANT_AUX_FLAG_OPEN | ANT_AUX_FLAG_CLOSING);
    }
}

static inline ant_aux_action_e ant_aux_ch_on_closed_event(uint8_t * p_flags)
{
    if (p_flags == NULL)
    {
        return ANT_AUX_ACT_NONE;
    }

    *p_flags &= (uint8_t)~(ANT_AUX_FLAG_OPEN | ANT_AUX_FLAG_CLOSING);
    return ((*p_flags & ANT_AUX_FLAG_DESIRED) != 0u) ? ANT_AUX_ACT_OPEN : ANT_AUX_ACT_NONE;
}

static inline bool ant_aux_ch_is_tx_ready(uint8_t flags)
{
    return (flags & (ANT_AUX_FLAG_DESIRED | ANT_AUX_FLAG_OPEN)) ==
           (ANT_AUX_FLAG_DESIRED | ANT_AUX_FLAG_OPEN);
}

#endif /* IRT_ANT_CHANNELS_H__ */
