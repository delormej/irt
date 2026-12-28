/* Copyright (c) 2013-2026 Inside Ride Technologies, LLC. All Rights Reserved.
 */

/** @file
 *
 * @brief BLE Fitness Machine Service (FTMS, 0x1826) S310 GATTS adapter.
 */

#ifndef BLE_FTMS_H__
#define BLE_FTMS_H__

#include <stdint.h>
#include <stdbool.h>
#include "ble.h"
#include "ble_srv_common.h"
#include "ble_ftms_codec.h"
#include "irt_common.h"

/**@brief Application callback invoked on accepted FTMS Control Point commands (op != 0x00). */
typedef void (*ble_ftms_evt_handler_t)(const ble_ftms_cmd_t * p_cmd);

/**@brief Callback returning true when spin-down calibration is active. */
typedef bool (*ble_ftms_cal_check_t)(void);

/**@brief Callback returning true when global pause lockout is active. */
typedef bool (*ble_ftms_pause_check_t)(void);

/**@brief FTMS service initialization parameters. */
typedef struct
{
    ble_ftms_evt_handler_t evt_handler;
    ble_ftms_cal_check_t   is_calibration_active;
    ble_ftms_pause_check_t is_paused;
} ble_ftms_init_t;

/**@brief FTMS service runtime state. */
typedef struct ble_ftms_s
{
    ble_ftms_evt_handler_t   evt_handler;
    ble_ftms_cal_check_t     is_calibration_active;
    ble_ftms_pause_check_t   is_paused;
    uint16_t                 service_handle;
    uint16_t                 conn_handle;
    ble_gatts_char_handles_t ibd_handles;
    ble_gatts_char_handles_t ctrl_pt_handles;
    ble_gatts_char_handles_t status_handles;
    ble_ftms_ind_queue_t     ind_queue;
    bool                     has_control;
    bool                     ibd_notify_enabled;
    bool                     ctrl_pt_indicate_enabled;
    bool                     status_notify_enabled;
} ble_ftms_t;

/**@brief Initializes the FTMS primary service (0x1826) and its 6 characteristics.
 *
 * @return NRF_SUCCESS on success, otherwise an S310 / SDK error code.
 */
uint32_t ble_ftms_init(ble_ftms_t * p_ftms, const ble_ftms_init_t * p_ftms_init);

/**@brief Handles SoftDevice BLE events for the FTMS service. */
void ble_ftms_on_ble_evt(ble_ftms_t * p_ftms, ble_evt_t * p_ble_evt);

/**@brief Sends a 1 Hz Indoor Bike Data (0x2AD2) notification if connected and subscribed. */
uint32_t ble_ftms_indoor_bike_data_send(ble_ftms_t *          p_ftms,
                                        const irt_context_t * p_ctx,
                                        uint8_t               resistance_pct_half);

/**@brief Sends a Fitness Machine Status (0x2ADA) notification if connected and subscribed. */
uint32_t ble_ftms_status_send(ble_ftms_t *    p_ftms,
                              const uint8_t * p_data,
                              uint8_t         len);

#endif /* BLE_FTMS_H__ */
