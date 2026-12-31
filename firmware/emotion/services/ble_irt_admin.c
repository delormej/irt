/* Copyright (c) 2013-2026 Inside Ride Technologies, LLC. All Rights Reserved.
 */

#include "ble_irt_admin.h"
#include <string.h>
#include "nrf_error.h"
#include "app_util.h"
#include "ble_ant.h"
#include "ant_fec.h"
#include "irt_common.h"
#include "fec_req_queue.h"
#include "calibration.h"
#include "debug.h"

#ifdef ENABLE_DEBUG_LOG
#define ADMIN_LOG debug_log
#else
#define ADMIN_LOG(...)
#endif

/* Compile-time guard keeping standalone codec constants aligned with firmware headers. */
STATIC_ASSERT(BLE_IRT_ADMIN_PAGE_CAL_REQUEST  == CALIBRATION_REQUEST_PAGE);
STATIC_ASSERT(BLE_IRT_ADMIN_PAGE_USER_CONFIG  == USER_CONFIGURATION_PAGE);
STATIC_ASSERT(BLE_IRT_ADMIN_PAGE_VENDOR_CMD   == WF_ANT_RESPONSE_PAGE_ID);
STATIC_ASSERT(BLE_IRT_ADMIN_PAGE_REQUEST_DATA == ANT_PAGE_REQUEST_DATA);
STATIC_ASSERT(BLE_IRT_ADMIN_PAGE_SETTINGS     == ANT_IRT_PAGE_SETTINGS);
STATIC_ASSERT(BLE_IRT_ADMIN_PAGE_POWER_ADJUST == ANT_IRT_PAGE_POWER_ADJUST);
STATIC_ASSERT(BLE_IRT_ADMIN_PAGE_ERG_DIAG_F6  == ANT_IRT_PAGE_ERG_DIAG_F6);
STATIC_ASSERT(BLE_IRT_ADMIN_PAGE_ERG_DIAG_F7  == ANT_IRT_PAGE_ERG_DIAG_F7);
STATIC_ASSERT(BLE_IRT_ADMIN_PAGE_BOOT_DIAG_EXT == ANT_IRT_PAGE_DIAGNOSTICS_EXT);
STATIC_ASSERT(BLE_IRT_ADMIN_CMD_MOVE_SERVO    == ANT_BP_MOVE_SERVO_COMMAND);
STATIC_ASSERT(BLE_IRT_ADMIN_CMD_ENTER_DFU     == ANT_BP_ENABLE_DFU_COMMAND);
STATIC_ASSERT(BLE_IRT_ADMIN_CMD_TOGGLE_BG_SCAN == TOGGLE_BG_SCANNING_COMMAND);
STATIC_ASSERT(BLE_IRT_ADMIN_CMD_BLINK_LED     == BLINK_LED_COMMAND);
STATIC_ASSERT(BLE_IRT_ADMIN_CMD_SET_PARAMETER == SET_PARAMETER_COMMAND);
STATIC_ASSERT(BLE_IRT_ADMIN_CMD_CALIBRATION   == IRT_CALIBRATION_COMMAND);
STATIC_ASSERT(BLE_IRT_ADMIN_SUBPAGE_CHARGER   == IRT_MSG_SUBPAGE_CHARGER);
STATIC_ASSERT(BLE_IRT_ADMIN_SUBPAGE_SLEEP     == IRT_MSG_SUBPAGE_SLEEP);
STATIC_ASSERT(BLE_IRT_ADMIN_SUBPAGE_GAP_OFFSET == IRT_MSG_SUBPAGE_GAP_OFFSET);
STATIC_ASSERT(BLE_IRT_ADMIN_SUBPAGE_MAGNET_TYPE == IRT_MSG_SUBPAGE_MAGNET_TYPE);
STATIC_ASSERT(BLE_IRT_ADMIN_SUBPAGE_ANT_CHANNELS == IRT_MSG_SUBPAGE_ANT_CHANNELS);
STATIC_ASSERT(BLE_IRT_ADMIN_SUBPAGE_BLE_CPS == IRT_MSG_SUBPAGE_BLE_CPS);
STATIC_ASSERT(BLE_IRT_ADMIN_SUBPAGE_PAUSE == IRT_MSG_SUBPAGE_PAUSE);
STATIC_ASSERT(BLE_IRT_ADMIN_SUBPAGE_RAW_STREAM == IRT_MSG_SUBPAGE_RAW_STREAM);
STATIC_ASSERT(BLE_IRT_ADMIN_SUBPAGE_ANT_ERG_DIAG == IRT_MSG_SUBPAGE_ANT_ERG_DIAG);
STATIC_ASSERT(BLE_IRT_ADMIN_REQ_CMD_DATA_PAGE == FEC_REQ_CMD_DATA_PAGE);

static void reset_session_state(ble_irt_admin_t * p_admin, bool stop_streams)
{
    p_admin->tx_seq             = 0u;
    p_admin->evt_notify_enabled = false;
    if (stop_streams && p_admin->p_ops != NULL && p_admin->p_ops->on_raw_stream_stop != NULL)
    {
        p_admin->p_ops->on_raw_stream_stop();
    }
}

static uint32_t send_evt_buf(ble_irt_admin_t * p_admin, const uint8_t buf[BLE_IRT_ADMIN_EVT_LEN])
{
    if (p_admin == NULL ||
        p_admin->conn_handle == BLE_CONN_HANDLE_INVALID ||
        !p_admin->evt_notify_enabled)
    {
        return NRF_SUCCESS;
    }

    uint8_t                tx_buf[BLE_IRT_ADMIN_EVT_LEN];
    uint16_t               hvx_len = BLE_IRT_ADMIN_EVT_LEN;
    ble_gatts_hvx_params_t hvx_params;
    uint32_t               err_code;

    memcpy(tx_buf, buf, BLE_IRT_ADMIN_EVT_LEN);
    memset(&hvx_params, 0, sizeof(hvx_params));
    hvx_params.handle = p_admin->evt_handles.value_handle;
    hvx_params.type   = BLE_GATT_HVX_NOTIFICATION;
    hvx_params.offset = 0;
    hvx_params.p_len  = &hvx_len;
    hvx_params.p_data = tx_buf;

    err_code = sd_ble_gatts_hvx(p_admin->conn_handle, &hvx_params);
    if (err_code == BLE_ERROR_GATTS_SYS_ATTR_MISSING)
    {
        (void)sd_ble_gatts_sys_attr_set(p_admin->conn_handle, NULL, 0);
    }
    else if ((err_code == NRF_SUCCESS) && (hvx_len != BLE_IRT_ADMIN_EVT_LEN))
    {
        err_code = NRF_ERROR_DATA_SIZE;
    }
    else if (err_code != NRF_SUCCESS)
    {
        ADMIN_LOG("[ADMIN]:evt notify err: 0x%08lx\r\n", (unsigned long)err_code);
    }

    return err_code;
}

static uint32_t notify_echo(ble_irt_admin_t * p_admin,
                            uint8_t           status,
                            const uint8_t *   p_rx,
                            uint16_t          rx_len)
{
    if (p_admin == NULL ||
        p_admin->conn_handle == BLE_CONN_HANDLE_INVALID ||
        !p_admin->evt_notify_enabled)
    {
        return NRF_SUCCESS;
    }

    uint8_t evt_buf[BLE_IRT_ADMIN_EVT_LEN];
    (void)ble_irt_admin_encode_echo_evt(status, p_admin->tx_seq++, p_rx, rx_len, evt_buf);
    return send_evt_buf(p_admin, evt_buf);
}

static uint32_t cmd_char_add(ble_irt_admin_t * p_admin)
{
    ble_gatts_char_md_t char_md;
    ble_gatts_attr_md_t attr_md;
    ble_gatts_attr_t    attr_char_value;
    ble_uuid_t          ble_uuid;

    memset(&char_md, 0, sizeof(char_md));
    char_md.char_props.write = 1;
    char_md.p_cccd_md        = NULL;
    char_md.p_sccd_md        = NULL;

    ble_uuid.type = p_admin->uuid_type;
    ble_uuid.uuid = BLE_UUID_IRT_ADMIN_CMD_CHAR;

    memset(&attr_md, 0, sizeof(attr_md));
    BLE_GAP_CONN_SEC_MODE_SET_NO_ACCESS(&attr_md.read_perm);
    BLE_GAP_CONN_SEC_MODE_SET_OPEN(&attr_md.write_perm);
    attr_md.vloc    = BLE_GATTS_VLOC_STACK;
    attr_md.rd_auth = 0;
    attr_md.wr_auth = 0;
    attr_md.vlen    = 1;

    memset(&attr_char_value, 0, sizeof(attr_char_value));
    attr_char_value.p_uuid    = &ble_uuid;
    attr_char_value.p_attr_md = &attr_md;
    attr_char_value.init_len  = 0;
    attr_char_value.init_offs = 0;
    attr_char_value.max_len   = BLE_IRT_ADMIN_MAX_ATTR_LEN;
    attr_char_value.p_value   = NULL;

    return sd_ble_gatts_characteristic_add(p_admin->service_handle,
                                           &char_md,
                                           &attr_char_value,
                                           &p_admin->cmd_handles);
}

static uint32_t evt_char_add(ble_irt_admin_t * p_admin)
{
    ble_gatts_char_md_t char_md;
    ble_gatts_attr_md_t cccd_md;
    ble_gatts_attr_md_t attr_md;
    ble_gatts_attr_t    attr_char_value;
    ble_uuid_t          ble_uuid;

    memset(&cccd_md, 0, sizeof(cccd_md));
    BLE_GAP_CONN_SEC_MODE_SET_OPEN(&cccd_md.read_perm);
    BLE_GAP_CONN_SEC_MODE_SET_OPEN(&cccd_md.write_perm);
    cccd_md.vloc = BLE_GATTS_VLOC_STACK;

    memset(&char_md, 0, sizeof(char_md));
    char_md.char_props.notify = 1;
    char_md.p_cccd_md         = &cccd_md;
    char_md.p_sccd_md         = NULL;

    ble_uuid.type = p_admin->uuid_type;
    ble_uuid.uuid = BLE_UUID_IRT_ADMIN_EVT_CHAR;

    memset(&attr_md, 0, sizeof(attr_md));
    BLE_GAP_CONN_SEC_MODE_SET_NO_ACCESS(&attr_md.read_perm);
    BLE_GAP_CONN_SEC_MODE_SET_NO_ACCESS(&attr_md.write_perm);
    attr_md.vloc    = BLE_GATTS_VLOC_STACK;
    attr_md.rd_auth = 0;
    attr_md.wr_auth = 0;
    attr_md.vlen    = 1;

    memset(&attr_char_value, 0, sizeof(attr_char_value));
    attr_char_value.p_uuid    = &ble_uuid;
    attr_char_value.p_attr_md = &attr_md;
    attr_char_value.init_len  = 0;
    attr_char_value.init_offs = 0;
    attr_char_value.max_len   = BLE_IRT_ADMIN_STREAM_MAX_LEN;
    attr_char_value.p_value   = NULL;

    return sd_ble_gatts_characteristic_add(p_admin->service_handle,
                                           &char_md,
                                           &attr_char_value,
                                           &p_admin->evt_handles);
}

static void on_write(ble_irt_admin_t * p_admin, ble_evt_t * p_ble_evt)
{
    ble_gatts_evt_write_t * p_evt_write = &p_ble_evt->evt.gatts_evt.params.write;
    const ble_irt_admin_ops_t * p_ops   = p_admin->p_ops;

    if (p_evt_write->handle == p_admin->evt_handles.cccd_handle)
    {
        if (p_evt_write->len == BLE_CCCD_VALUE_LEN)
        {
            bool was_enabled = p_admin->evt_notify_enabled;
            bool now_enabled = ble_srv_is_notification_enabled(p_evt_write->data);
            p_admin->evt_notify_enabled = now_enabled;

            /* Emit Boot Diagnostics (0xF4) once automatically on CCCD 0 -> 1. */
            if (!was_enabled && now_enabled &&
                p_ops != NULL && p_ops->encode_page != NULL)
            {
                uint8_t page_buf[BLE_IRT_ADMIN_CMD_LEN];
                if (p_ops->encode_page(ANT_IRT_PAGE_DIAGNOSTICS, page_buf))
                {
                    (void)ble_irt_admin_notify_data_page(p_admin, page_buf);
                }
            }
            /* Auto-stop raw dynamics streams if client unsubscribes (CCCD 1 -> 0). */
            else if (was_enabled && !now_enabled &&
                     p_ops != NULL && p_ops->on_raw_stream_stop != NULL)
            {
                p_ops->on_raw_stream_stop();
            }
        }
        return;
    }

    if (p_evt_write->handle != p_admin->cmd_handles.value_handle)
    {
        return;
    }

    bool cal_active = (p_ops != NULL) &&
                      (p_ops->is_calibration_active != NULL) &&
                      p_ops->is_calibration_active();

    ble_irt_admin_decoded_t decoded;
    ble_irt_admin_decode_cmd(p_evt_write->data, p_evt_write->len, cal_active, &decoded);

    if (decoded.action == BLE_IRT_ADMIN_ACTION_NONE)
    {
        (void)notify_echo(p_admin, decoded.status, p_evt_write->data, p_evt_write->len);
        return;
    }

    uint8_t page_copy[BLE_IRT_ADMIN_CMD_LEN];
    memcpy(page_copy, p_evt_write->data, BLE_IRT_ADMIN_CMD_LEN);

    switch (decoded.action)
    {
        case BLE_IRT_ADMIN_ACTION_CAL_PAGE1:
        {
            calibration_rx_action_e cal_action = calibration_decode_page1_request(page_copy);
            if (cal_action == CAL_RX_NONE)
            {
                (void)notify_echo(p_admin, BLE_IRT_ADMIN_STATUS_ERR_INVALID_PARAM, page_copy, BLE_IRT_ADMIN_CMD_LEN);
                return;
            }
            if (cal_active && (cal_action != CAL_RX_ABORT))
            {
                (void)notify_echo(p_admin, BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL, page_copy, BLE_IRT_ADMIN_CMD_LEN);
                return;
            }
            if (p_ops != NULL && p_ops->on_request_calibration != NULL)
            {
                p_ops->on_request_calibration((uint8_t)cal_action, false);
            }
            (void)notify_echo(p_admin, BLE_IRT_ADMIN_STATUS_ACK_OK, page_copy, BLE_IRT_ADMIN_CMD_LEN);
            break;
        }

        case BLE_IRT_ADMIN_ACTION_CAL_IRT:
        {
            bool skip_warmup = false;
            calibration_rx_action_e cal_action = calibration_decode_irt_command(page_copy, &skip_warmup);
            if (cal_action == CAL_RX_NONE)
            {
                (void)notify_echo(p_admin, BLE_IRT_ADMIN_STATUS_ERR_INVALID_PARAM, page_copy, BLE_IRT_ADMIN_CMD_LEN);
                return;
            }
            if (cal_active && (cal_action != CAL_RX_ABORT))
            {
                (void)notify_echo(p_admin, BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL, page_copy, BLE_IRT_ADMIN_CMD_LEN);
                return;
            }
            if (p_ops != NULL && p_ops->on_request_calibration != NULL)
            {
                p_ops->on_request_calibration((uint8_t)cal_action, skip_warmup);
            }
            (void)notify_echo(p_admin, BLE_IRT_ADMIN_STATUS_ACK_OK, page_copy, BLE_IRT_ADMIN_CMD_LEN);
            break;
        }

        case BLE_IRT_ADMIN_ACTION_USER_CONFIG:
            if (p_ops != NULL && p_ops->on_apply_user_config != NULL)
            {
                p_ops->on_apply_user_config(page_copy);
            }
            (void)notify_echo(p_admin, BLE_IRT_ADMIN_STATUS_ACK_OK, page_copy, BLE_IRT_ADMIN_CMD_LEN);
            break;

        case BLE_IRT_ADMIN_ACTION_PAGE_REQ:
        {
            uint8_t page_buf[BLE_IRT_ADMIN_CMD_LEN];
            if (p_ops != NULL && p_ops->encode_page != NULL &&
                p_ops->encode_page(decoded.req_page_id, page_buf))
            {
                (void)ble_irt_admin_notify_data_page(p_admin, page_buf);
            }
            else
            {
                (void)notify_echo(p_admin, BLE_IRT_ADMIN_STATUS_ERR_UNSUPPORTED, page_copy, BLE_IRT_ADMIN_CMD_LEN);
            }
            break;
        }

        case BLE_IRT_ADMIN_ACTION_MOVE_SERVO:
            if (p_ops != NULL && p_ops->on_move_servo != NULL)
            {
                p_ops->on_move_servo(page_copy);
            }
            (void)notify_echo(p_admin, BLE_IRT_ADMIN_STATUS_ACK_OK, page_copy, BLE_IRT_ADMIN_CMD_LEN);
            break;

        case BLE_IRT_ADMIN_ACTION_ENTER_DFU:
            /* Emit ACK_OK BEFORE scheduling deferred DFU reset. */
            (void)notify_echo(p_admin, BLE_IRT_ADMIN_STATUS_ACK_OK, page_copy, BLE_IRT_ADMIN_CMD_LEN);
            if (p_ops != NULL && p_ops->on_enter_dfu != NULL)
            {
                p_ops->on_enter_dfu();
            }
            break;

        case BLE_IRT_ADMIN_ACTION_TOGGLE_BG_SCAN:
            if (p_ops != NULL && p_ops->on_toggle_bg_scan != NULL)
            {
                p_ops->on_toggle_bg_scan();
            }
            (void)notify_echo(p_admin, BLE_IRT_ADMIN_STATUS_ACK_OK, page_copy, BLE_IRT_ADMIN_CMD_LEN);
            break;

        case BLE_IRT_ADMIN_ACTION_BLINK_LED:
            if (p_ops != NULL && p_ops->on_blink_led != NULL)
            {
                p_ops->on_blink_led();
            }
            (void)notify_echo(p_admin, BLE_IRT_ADMIN_STATUS_ACK_OK, page_copy, BLE_IRT_ADMIN_CMD_LEN);
            break;

        case BLE_IRT_ADMIN_ACTION_SET_PARAM_SLEEP:
            /* Best-effort ACK_OK before on_set_parameter() enters SYSTEMOFF. */
            (void)notify_echo(p_admin, BLE_IRT_ADMIN_STATUS_ACK_OK, page_copy, BLE_IRT_ADMIN_CMD_LEN);
            if (p_ops != NULL && p_ops->on_set_parameter != NULL)
            {
                p_ops->on_set_parameter(page_copy);
            }
            break;

        case BLE_IRT_ADMIN_ACTION_SET_PARAM_CHARGER:
        case BLE_IRT_ADMIN_ACTION_SET_PARAM_GAP_OFFSET:
        case BLE_IRT_ADMIN_ACTION_SET_PARAM_MAGNET_TYPE:
        case BLE_IRT_ADMIN_ACTION_SET_PARAM_ANT_CHANNELS:
        case BLE_IRT_ADMIN_ACTION_SET_PARAM_BLE_CPS:
        case BLE_IRT_ADMIN_ACTION_SET_PARAM_PAUSE:
        case BLE_IRT_ADMIN_ACTION_SET_PARAM_RAW_STREAM:
        case BLE_IRT_ADMIN_ACTION_SET_PARAM_ANT_ERG_DIAG:
            if (p_ops != NULL && p_ops->on_set_parameter != NULL)
            {
                p_ops->on_set_parameter(page_copy);
            }
            (void)notify_echo(p_admin, BLE_IRT_ADMIN_STATUS_ACK_OK, page_copy, BLE_IRT_ADMIN_CMD_LEN);
            break;

        case BLE_IRT_ADMIN_ACTION_IRT_SETTINGS:
            if (p_ops != NULL && p_ops->on_apply_irt_settings != NULL)
            {
                p_ops->on_apply_irt_settings(page_copy);
            }
            (void)notify_echo(p_admin, BLE_IRT_ADMIN_STATUS_ACK_OK, page_copy, BLE_IRT_ADMIN_CMD_LEN);
            break;

        case BLE_IRT_ADMIN_ACTION_POWER_ADJUST:
            if (p_ops != NULL && p_ops->on_apply_power_adjust != NULL)
            {
                p_ops->on_apply_power_adjust(page_copy);
            }
            (void)notify_echo(p_admin, BLE_IRT_ADMIN_STATUS_ACK_OK, page_copy, BLE_IRT_ADMIN_CMD_LEN);
            break;

        default:
            (void)notify_echo(p_admin, BLE_IRT_ADMIN_STATUS_ERR_UNSUPPORTED, page_copy, BLE_IRT_ADMIN_CMD_LEN);
            break;
    }
}

uint32_t ble_irt_admin_init(ble_irt_admin_t * p_admin, const ble_irt_admin_ops_t * p_ops)
{
    uint32_t            err_code;
    ble_uuid_t          ble_uuid;
    const ble_uuid128_t base_uuid = { BLE_IRT_ADMIN_BASE_UUID_INIT };

    if (p_admin == NULL || p_ops == NULL)
    {
        return NRF_ERROR_NULL;
    }

    memset(p_admin, 0, sizeof(*p_admin));
    p_admin->p_ops       = p_ops;
    p_admin->conn_handle = BLE_CONN_HANDLE_INVALID;
    reset_session_state(p_admin, false);

    err_code = sd_ble_uuid_vs_add(&base_uuid, &p_admin->uuid_type);
    if (err_code != NRF_SUCCESS)
    {
        return err_code;
    }

    ble_uuid.type = p_admin->uuid_type;
    ble_uuid.uuid = BLE_UUID_IRT_ADMIN_SERVICE;

    err_code = sd_ble_gatts_service_add(BLE_GATTS_SRVC_TYPE_PRIMARY,
                                        &ble_uuid,
                                        &p_admin->service_handle);
    if (err_code != NRF_SUCCESS)
    {
        return err_code;
    }

    err_code = cmd_char_add(p_admin);
    if (err_code != NRF_SUCCESS)
    {
        return err_code;
    }

    return evt_char_add(p_admin);
}

void ble_irt_admin_on_ble_evt(ble_irt_admin_t * p_admin, ble_evt_t * p_ble_evt)
{
    if (p_admin == NULL || p_ble_evt == NULL)
    {
        return;
    }

    switch (p_ble_evt->header.evt_id)
    {
        case BLE_GAP_EVT_CONNECTED:
            p_admin->conn_handle = p_ble_evt->evt.gap_evt.conn_handle;
            reset_session_state(p_admin, false);
            break;

        case BLE_GAP_EVT_DISCONNECTED:
            p_admin->conn_handle = BLE_CONN_HANDLE_INVALID;
            reset_session_state(p_admin, true);
            break;

        case BLE_GATTS_EVT_WRITE:
            on_write(p_admin, p_ble_evt);
            break;

        default:
            break;
    }
}

bool ble_irt_admin_is_notify_enabled(const ble_irt_admin_t * p_admin)
{
    return (p_admin != NULL) &&
           (p_admin->conn_handle != BLE_CONN_HANDLE_INVALID) &&
           p_admin->evt_notify_enabled;
}

uint32_t ble_irt_admin_notify_data_page(ble_irt_admin_t * p_admin,
                                        const uint8_t     page[BLE_IRT_ADMIN_CMD_LEN])
{
    if (p_admin == NULL || page == NULL)
    {
        return NRF_ERROR_NULL;
    }
    if (p_admin->conn_handle == BLE_CONN_HANDLE_INVALID || !p_admin->evt_notify_enabled)
    {
        return NRF_SUCCESS;
    }

    uint8_t evt_buf[BLE_IRT_ADMIN_EVT_LEN];
    (void)ble_irt_admin_encode_evt(BLE_IRT_ADMIN_STATUS_DATA_PAGE, p_admin->tx_seq++, page, evt_buf);
    return send_evt_buf(p_admin, evt_buf);
}

uint32_t ble_irt_admin_notify_raw(ble_irt_admin_t * p_admin,
                                  const uint8_t *   p_data,
                                  uint16_t          len)
{
    if (p_admin == NULL || p_data == NULL ||
        len == 0u || len > BLE_IRT_ADMIN_STREAM_MAX_LEN)
    {
        return NRF_ERROR_INVALID_PARAM;
    }
    if (p_admin->conn_handle == BLE_CONN_HANDLE_INVALID || !p_admin->evt_notify_enabled)
    {
        return NRF_ERROR_INVALID_STATE;
    }

    uint8_t                tx_buf[BLE_IRT_ADMIN_STREAM_MAX_LEN];
    uint16_t               hvx_len = len;
    ble_gatts_hvx_params_t hvx_params;
    uint32_t               err_code;

    memcpy(tx_buf, p_data, len);
    memset(&hvx_params, 0, sizeof(hvx_params));
    hvx_params.handle = p_admin->evt_handles.value_handle;
    hvx_params.type   = BLE_GATT_HVX_NOTIFICATION;
    hvx_params.offset = 0;
    hvx_params.p_len  = &hvx_len;
    hvx_params.p_data = tx_buf;

    err_code = sd_ble_gatts_hvx(p_admin->conn_handle, &hvx_params);
    if (err_code == BLE_ERROR_GATTS_SYS_ATTR_MISSING)
    {
        (void)sd_ble_gatts_sys_attr_set(p_admin->conn_handle, NULL, 0);
    }
    else if ((err_code == NRF_SUCCESS) && (hvx_len != len))
    {
        err_code = NRF_ERROR_DATA_SIZE;
    }
    else if (err_code != NRF_SUCCESS)
    {
        ADMIN_LOG("[ADMIN]:raw notify err: 0x%08lx\r\n", (unsigned long)err_code);
    }

    return err_code;
}
