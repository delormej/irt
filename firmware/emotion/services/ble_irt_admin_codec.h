/* Copyright (c) 2013-2026 Inside Ride Technologies, LLC. All Rights Reserved.
 */

/** @file
 *
 * @brief Pure SoftDevice-free BLE IRT Admin Service wire codec and command validator.
 *
 * Air UUIDs (verified on hardware in Phase 10D Step 0 spike):
 *   Service: e8990001-efd1-41bf-408c-e54bbbc844c4
 *   CMD RX:  e8990002-efd1-41bf-408c-e54bbbc844c4 (Write w/ response, 8 B page)
 *   EVT TX:  e8990003-efd1-41bf-408c-e54bbbc844c4 (Notify + CCCD, 10 B envelope)
 */

#ifndef BLE_IRT_ADMIN_CODEC_H__
#define BLE_IRT_ADMIN_CODEC_H__

#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>

/* Nordic little-endian 128-bit base UUID initializer */
#define BLE_IRT_ADMIN_BASE_UUID_INIT \
    { 0xC4, 0x44, 0xC8, 0xBB, 0x4B, 0xE5, 0x8C, 0x40, \
      0xBF, 0x41, 0xD1, 0xEF, 0x00, 0x00, 0x99, 0xE8 }

/* 16-bit offsets into base UUID */
#define BLE_UUID_IRT_ADMIN_SERVICE              0x0001u
#define BLE_UUID_IRT_ADMIN_CMD_CHAR             0x0002u
#define BLE_UUID_IRT_ADMIN_EVT_CHAR             0x0003u

/* Wire lengths */
#define BLE_IRT_ADMIN_CMD_LEN                   8u
#define BLE_IRT_ADMIN_EVT_LEN                   10u
#define BLE_IRT_ADMIN_MAX_ATTR_LEN              10u
#define BLE_IRT_ADMIN_STREAM_MAX_LEN            20u

/* TX envelope status codes (byte 0 of 10 B notification) */
#define BLE_IRT_ADMIN_STATUS_DATA_PAGE          0x00u
#define BLE_IRT_ADMIN_STATUS_ACK_OK             0x01u
#define BLE_IRT_ADMIN_STATUS_ERR_UNSUPPORTED    0x02u
#define BLE_IRT_ADMIN_STATUS_ERR_INVALID_PARAM  0x03u
#define BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL       0x04u

/* Page IDs accepted on Admin RX (0x0002) */
#define BLE_IRT_ADMIN_PAGE_CAL_REQUEST          0x01u
#define BLE_IRT_ADMIN_PAGE_USER_CONFIG          0x37u
#define BLE_IRT_ADMIN_PAGE_REQUEST_DATA         0x46u
#define BLE_IRT_ADMIN_PAGE_VENDOR_CMD           0xF0u
#define BLE_IRT_ADMIN_PAGE_SETTINGS             0xF2u
#define BLE_IRT_ADMIN_PAGE_POWER_ADJUST         0xF3u
#define BLE_IRT_ADMIN_PAGE_ERG_DIAG_F6          0xF6u
#define BLE_IRT_ADMIN_PAGE_ERG_DIAG_F7          0xF7u
#define BLE_IRT_ADMIN_PAGE_BOOT_DIAG_EXT        0xFAu

/* Page 0xF0 vendor sub-commands (byte 1) */
#define BLE_IRT_ADMIN_CMD_MOVE_SERVO            0x61u
#define BLE_IRT_ADMIN_CMD_ENTER_DFU             0x64u
#define BLE_IRT_ADMIN_CMD_TOGGLE_BG_SCAN        0x65u
#define BLE_IRT_ADMIN_CMD_BLINK_LED             0x66u
#define BLE_IRT_ADMIN_CMD_SET_PARAMETER         0x67u
#define BLE_IRT_ADMIN_CMD_CALIBRATION           0x68u

/* Page 0xF0:0x67 subpages (byte 2) */
#define BLE_IRT_ADMIN_SUBPAGE_CHARGER           0x15u
#define BLE_IRT_ADMIN_SUBPAGE_SLEEP             0x1Bu
#define BLE_IRT_ADMIN_SUBPAGE_GAP_OFFSET        0x20u
#define BLE_IRT_ADMIN_SUBPAGE_MAGNET_TYPE       0x21u
#define BLE_IRT_ADMIN_SUBPAGE_ANT_CHANNELS      0x22u
#define BLE_IRT_ADMIN_SUBPAGE_BLE_CPS           0x23u
#define BLE_IRT_ADMIN_SUBPAGE_PAUSE             0x24u
#define BLE_IRT_ADMIN_SUBPAGE_RAW_STREAM        0x25u
#define BLE_IRT_ADMIN_SUBPAGE_ANT_ERG_DIAG      0x26u

/* Page 0x46 request command_type (byte 7) */
#define BLE_IRT_ADMIN_REQ_CMD_DATA_PAGE         0x01u

/**@brief Validated action produced by ble_irt_admin_decode_cmd(). */
typedef enum
{
    BLE_IRT_ADMIN_ACTION_NONE = 0u,
    BLE_IRT_ADMIN_ACTION_CAL_PAGE1,
    BLE_IRT_ADMIN_ACTION_USER_CONFIG,
    BLE_IRT_ADMIN_ACTION_PAGE_REQ,
    BLE_IRT_ADMIN_ACTION_MOVE_SERVO,
    BLE_IRT_ADMIN_ACTION_ENTER_DFU,
    BLE_IRT_ADMIN_ACTION_TOGGLE_BG_SCAN,
    BLE_IRT_ADMIN_ACTION_BLINK_LED,
    BLE_IRT_ADMIN_ACTION_SET_PARAM_CHARGER,
    BLE_IRT_ADMIN_ACTION_SET_PARAM_SLEEP,
    BLE_IRT_ADMIN_ACTION_SET_PARAM_GAP_OFFSET,
    BLE_IRT_ADMIN_ACTION_SET_PARAM_MAGNET_TYPE,
    BLE_IRT_ADMIN_ACTION_SET_PARAM_ANT_CHANNELS,
    BLE_IRT_ADMIN_ACTION_SET_PARAM_BLE_CPS,
    BLE_IRT_ADMIN_ACTION_SET_PARAM_PAUSE,
    BLE_IRT_ADMIN_ACTION_SET_PARAM_RAW_STREAM,
    BLE_IRT_ADMIN_ACTION_SET_PARAM_ANT_ERG_DIAG,
    BLE_IRT_ADMIN_ACTION_CAL_IRT,
    BLE_IRT_ADMIN_ACTION_IRT_SETTINGS,
    BLE_IRT_ADMIN_ACTION_POWER_ADJUST
} ble_irt_admin_action_e;

/**@brief Decoded Admin RX command result. */
typedef struct
{
    ble_irt_admin_action_e action;
    uint8_t                status;
    uint8_t                req_page_id;
} ble_irt_admin_decoded_t;

/**@brief Returns true iff page_id is in the Page 0x46 Admin allowlist:
 *        {0x37, 0x52, 0xF1, 0xF2, 0xF3, 0xF4, 0xF5, 0xF6, 0xF7, 0xFA}.
 */
bool ble_irt_admin_page46_is_allowed(uint8_t page_id);

/**@brief Validates and classifies an Admin Command (0x0002) write payload. */
void ble_irt_admin_decode_cmd(const uint8_t *           p_data,
                              uint16_t                  len,
                              bool                      cal_active,
                              ble_irt_admin_decoded_t * p_out);

/**@brief Encodes a 10-byte Admin TX envelope [status, seq, page[0..7]]. */
uint8_t ble_irt_admin_encode_evt(uint8_t       status,
                                 uint8_t       seq,
                                 const uint8_t page[BLE_IRT_ADMIN_CMD_LEN],
                                 uint8_t       out[BLE_IRT_ADMIN_EVT_LEN]);

/**@brief Encodes a 10-byte echo envelope, zero-padding when rx_len < 8. */
uint8_t ble_irt_admin_encode_echo_evt(uint8_t         status,
                                      uint8_t         seq,
                                      const uint8_t * p_rx,
                                      uint16_t        rx_len,
                                      uint8_t         out[BLE_IRT_ADMIN_EVT_LEN]);

#endif /* BLE_IRT_ADMIN_CODEC_H__ */
