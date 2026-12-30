/* Copyright (c) 2013-2026 Inside Ride Technologies, LLC. All Rights Reserved.
 */

/** @file
 *
 * @brief BLE IRT Admin Service (e8990001-efd1-41bf-408c-e54bbbc844c4) S310 GATTS adapter.
 */

#ifndef BLE_IRT_ADMIN_H__
#define BLE_IRT_ADMIN_H__

#include <stdint.h>
#include <stdbool.h>
#include "ble.h"
#include "ble_srv_common.h"
#include "ble_irt_admin_codec.h"

/**@brief Application callbacks stored in flash (keeps ble_irt_admin_t at 28 B RAM). */
typedef struct
{
    bool (*is_calibration_active)(void);
    bool (*encode_page)(uint8_t page_id, uint8_t out[BLE_IRT_ADMIN_CMD_LEN]);
    void (*on_apply_user_config)(const uint8_t page[BLE_IRT_ADMIN_CMD_LEN]);
    void (*on_apply_irt_settings)(const uint8_t page[BLE_IRT_ADMIN_CMD_LEN]);
    void (*on_apply_power_adjust)(const uint8_t page[BLE_IRT_ADMIN_CMD_LEN]);
    void (*on_move_servo)(uint8_t page[BLE_IRT_ADMIN_CMD_LEN]);
    void (*on_enter_dfu)(void);
    void (*on_toggle_bg_scan)(void);
    void (*on_blink_led)(void);
    void (*on_set_parameter)(uint8_t page[BLE_IRT_ADMIN_CMD_LEN]);
    void (*on_request_calibration)(uint8_t action, bool skip_warmup);
    void (*on_raw_stream_stop)(void);
} ble_irt_admin_ops_t;

/**@brief IRT Admin Service runtime state (28 bytes RAM). */
typedef struct ble_irt_admin_s
{
    const ble_irt_admin_ops_t * p_ops;
    uint16_t                    service_handle;
    uint16_t                    conn_handle;
    ble_gatts_char_handles_t    cmd_handles;
    ble_gatts_char_handles_t    evt_handles;
    uint8_t                     uuid_type;
    uint8_t                     tx_seq;
    bool                        evt_notify_enabled;
} ble_irt_admin_t;

/**@brief Initializes the IRT Admin Service (1 VS UUID, 1 primary service, 2 chars, 1 CCCD). */
uint32_t ble_irt_admin_init(ble_irt_admin_t * p_admin, const ble_irt_admin_ops_t * p_ops);

/**@brief Handles SoftDevice BLE events for the IRT Admin Service. */
void ble_irt_admin_on_ble_evt(ble_irt_admin_t * p_admin, ble_evt_t * p_ble_evt);

/**@brief Returns true when connected and TX CCCD notifications are enabled. */
bool ble_irt_admin_is_notify_enabled(const ble_irt_admin_t * p_admin);

/**@brief Sends a DATA_PAGE (0x00) 10-byte notification if connected and subscribed. */
uint32_t ble_irt_admin_notify_data_page(ble_irt_admin_t * p_admin,
                                        const uint8_t     page[BLE_IRT_ADMIN_CMD_LEN]);

/**@brief Sends an un-enveloped raw stream notification (1..20 bytes, e.g. 0xF8/0xF9).
 *        Never calls APP_ERROR_CHECK(); caller handles transient TX busy/full errors.
 */
uint32_t ble_irt_admin_notify_raw(ble_irt_admin_t * p_admin,
                                  const uint8_t *   p_data,
                                  uint16_t          len);

#endif /* BLE_IRT_ADMIN_H__ */
