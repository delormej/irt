/* Copyright (c) 2013-2026 Inside Ride Technologies, LLC. All Rights Reserved.
 */

#include "ble_ftms.h"
#include <string.h>
#include "nrf_error.h"
#include "debug.h"

#ifdef ENABLE_DEBUG_LOG
#define FTMS_LOG debug_log
#else
#define FTMS_LOG(...)
#endif

static void reset_session_state(ble_ftms_t * p_ftms)
{
    p_ftms->has_control              = false;
    p_ftms->ibd_notify_enabled       = false;
    p_ftms->ctrl_pt_indicate_enabled = false;
    p_ftms->status_notify_enabled    = false;
    ble_ftms_ind_queue_reset(&p_ftms->ind_queue);
}

static void init_cccd_md(ble_gatts_attr_md_t * p_cccd_md)
{
    memset(p_cccd_md, 0, sizeof(*p_cccd_md));
    BLE_GAP_CONN_SEC_MODE_SET_OPEN(&p_cccd_md->read_perm);
    BLE_GAP_CONN_SEC_MODE_SET_OPEN(&p_cccd_md->write_perm);
    p_cccd_md->vloc = BLE_GATTS_VLOC_STACK;
}

static uint32_t add_read_only_char(uint16_t                   service_handle,
                                   uint16_t                   uuid,
                                   uint8_t *                  p_value,
                                   uint16_t                   len,
                                   ble_gatts_char_handles_t * p_handles)
{
    ble_gatts_char_md_t char_md;
    ble_gatts_attr_md_t attr_md;
    ble_gatts_attr_t    attr_char_value;
    ble_uuid_t          ble_uuid;

    memset(&char_md, 0, sizeof(char_md));
    char_md.char_props.read = 1;
    char_md.p_cccd_md       = NULL;
    char_md.p_sccd_md       = NULL;

    BLE_UUID_BLE_ASSIGN(ble_uuid, uuid);

    memset(&attr_md, 0, sizeof(attr_md));
    BLE_GAP_CONN_SEC_MODE_SET_OPEN(&attr_md.read_perm);
    BLE_GAP_CONN_SEC_MODE_SET_NO_ACCESS(&attr_md.write_perm);
    attr_md.vloc    = BLE_GATTS_VLOC_STACK;
    attr_md.rd_auth = 0;
    attr_md.wr_auth = 0;
    attr_md.vlen    = 0;

    memset(&attr_char_value, 0, sizeof(attr_char_value));
    attr_char_value.p_uuid    = &ble_uuid;
    attr_char_value.p_attr_md = &attr_md;
    attr_char_value.init_len  = len;
    attr_char_value.init_offs = 0;
    attr_char_value.max_len   = len;
    attr_char_value.p_value   = p_value;

    return sd_ble_gatts_characteristic_add(service_handle,
                                           &char_md,
                                           &attr_char_value,
                                           p_handles);
}

static uint32_t indoor_bike_data_char_add(ble_ftms_t * p_ftms)
{
    ble_gatts_char_md_t char_md;
    ble_gatts_attr_md_t cccd_md;
    ble_gatts_attr_md_t attr_md;
    ble_gatts_attr_t    attr_char_value;
    ble_uuid_t          ble_uuid;
    uint8_t             init_ibd[BLE_FTMS_INDOOR_BIKE_DATA_LEN];
    uint8_t             init_len;

    init_cccd_md(&cccd_md);

    memset(&char_md, 0, sizeof(char_md));
    char_md.char_props.notify = 1;
    char_md.p_cccd_md         = &cccd_md;
    char_md.p_sccd_md         = NULL;

    BLE_UUID_BLE_ASSIGN(ble_uuid, BLE_UUID_FTMS_INDOOR_BIKE_DATA_CHAR);

    memset(&attr_md, 0, sizeof(attr_md));
    BLE_GAP_CONN_SEC_MODE_SET_NO_ACCESS(&attr_md.read_perm);
    BLE_GAP_CONN_SEC_MODE_SET_NO_ACCESS(&attr_md.write_perm);
    attr_md.vloc    = BLE_GATTS_VLOC_STACK;
    attr_md.rd_auth = 0;
    attr_md.wr_auth = 0;
    attr_md.vlen    = 0;

    init_len = ble_ftms_encode_indoor_bike_data(0.0f, 0u, 0, init_ibd);

    memset(&attr_char_value, 0, sizeof(attr_char_value));
    attr_char_value.p_uuid    = &ble_uuid;
    attr_char_value.p_attr_md = &attr_md;
    attr_char_value.init_len  = init_len;
    attr_char_value.init_offs = 0;
    attr_char_value.max_len   = BLE_FTMS_INDOOR_BIKE_DATA_LEN;
    attr_char_value.p_value   = init_ibd;

    return sd_ble_gatts_characteristic_add(p_ftms->service_handle,
                                           &char_md,
                                           &attr_char_value,
                                           &p_ftms->ibd_handles);
}

static uint32_t control_point_char_add(ble_ftms_t * p_ftms)
{
    ble_gatts_char_md_t char_md;
    ble_gatts_attr_md_t cccd_md;
    ble_gatts_attr_md_t attr_md;
    ble_gatts_attr_t    attr_char_value;
    ble_uuid_t          ble_uuid;

    init_cccd_md(&cccd_md);

    memset(&char_md, 0, sizeof(char_md));
    char_md.char_props.write    = 1;
    char_md.char_props.indicate = 1;
    char_md.p_cccd_md           = &cccd_md;
    char_md.p_sccd_md           = NULL;

    BLE_UUID_BLE_ASSIGN(ble_uuid, BLE_UUID_FTMS_CONTROL_POINT_CHAR);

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
    attr_char_value.max_len   = BLE_FTMS_CTRL_PT_MAX_LEN;
    attr_char_value.p_value   = NULL;

    return sd_ble_gatts_characteristic_add(p_ftms->service_handle,
                                           &char_md,
                                           &attr_char_value,
                                           &p_ftms->ctrl_pt_handles);
}

static uint32_t status_char_add(ble_ftms_t * p_ftms)
{
    ble_gatts_char_md_t char_md;
    ble_gatts_attr_md_t cccd_md;
    ble_gatts_attr_md_t attr_md;
    ble_gatts_attr_t    attr_char_value;
    ble_uuid_t          ble_uuid;

    init_cccd_md(&cccd_md);

    memset(&char_md, 0, sizeof(char_md));
    char_md.char_props.notify = 1;
    char_md.p_cccd_md         = &cccd_md;
    char_md.p_sccd_md         = NULL;

    BLE_UUID_BLE_ASSIGN(ble_uuid, BLE_UUID_FTMS_STATUS_CHAR);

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
    attr_char_value.max_len   = BLE_FTMS_STATUS_MAX_LEN;
    attr_char_value.p_value   = NULL;

    return sd_ble_gatts_characteristic_add(p_ftms->service_handle,
                                           &char_md,
                                           &attr_char_value,
                                           &p_ftms->status_handles);
}

static void send_ctrl_pt_indication(ble_ftms_t *    p_ftms,
                                    const uint8_t * p_rsp,
                                    uint8_t         rsp_len)
{
    if (p_ftms->conn_handle == BLE_CONN_HANDLE_INVALID ||
        !p_ftms->ctrl_pt_indicate_enabled ||
        p_rsp == NULL ||
        rsp_len == 0u ||
        rsp_len > BLE_FTMS_CTRL_RSP_MAX_LEN)
    {
        return;
    }

    uint8_t                buf[BLE_FTMS_CTRL_RSP_MAX_LEN];
    uint16_t               hvx_len = rsp_len;
    ble_gatts_hvx_params_t hvx_params;
    uint32_t               err_code;

    memcpy(buf, p_rsp, rsp_len);
    memset(&hvx_params, 0, sizeof(hvx_params));
    hvx_params.handle = p_ftms->ctrl_pt_handles.value_handle;
    hvx_params.type   = BLE_GATT_HVX_INDICATION;
    hvx_params.offset = 0;
    hvx_params.p_len  = &hvx_len;
    hvx_params.p_data = buf;

    err_code = sd_ble_gatts_hvx(p_ftms->conn_handle, &hvx_params);
    if (err_code == BLE_ERROR_GATTS_SYS_ATTR_MISSING)
    {
        (void)sd_ble_gatts_sys_attr_set(p_ftms->conn_handle, NULL, 0);
        hvx_len = rsp_len;
        err_code = sd_ble_gatts_hvx(p_ftms->conn_handle, &hvx_params);
    }

    if (err_code == NRF_SUCCESS)
    {
        ble_ftms_ind_queue_mark_sent(&p_ftms->ind_queue);
    }
    else if (err_code == NRF_ERROR_BUSY)
    {
        ble_ftms_ind_queue_stash(&p_ftms->ind_queue, buf, rsp_len);
    }
    else
    {
        FTMS_LOG("[FTMS]:ctrl_pt indicate err: 0x%08lx\r\n", (unsigned long)err_code);
    }
}

static void on_write(ble_ftms_t * p_ftms, ble_evt_t * p_ble_evt)
{
    ble_gatts_evt_write_t * p_evt_write = &p_ble_evt->evt.gatts_evt.params.write;

    if (p_evt_write->handle == p_ftms->ibd_handles.cccd_handle)
    {
        if (p_evt_write->len == BLE_CCCD_VALUE_LEN)
        {
            p_ftms->ibd_notify_enabled = ble_srv_is_notification_enabled(p_evt_write->data);
        }
    }
    else if (p_evt_write->handle == p_ftms->ctrl_pt_handles.cccd_handle)
    {
        if (p_evt_write->len == BLE_CCCD_VALUE_LEN)
        {
            p_ftms->ctrl_pt_indicate_enabled = ble_srv_is_indication_enabled(p_evt_write->data);
        }
    }
    else if (p_evt_write->handle == p_ftms->status_handles.cccd_handle)
    {
        if (p_evt_write->len == BLE_CCCD_VALUE_LEN)
        {
            bool was_enabled = p_ftms->status_notify_enabled;
            p_ftms->status_notify_enabled = ble_srv_is_notification_enabled(p_evt_write->data);
            if (!was_enabled &&
                p_ftms->status_notify_enabled &&
                (p_ftms->is_paused != NULL) &&
                p_ftms->is_paused())
            {
                uint8_t status_buf[BLE_FTMS_STATUS_MAX_LEN];
                uint8_t status_len = ble_ftms_encode_status_stop_pause(
                    BLE_FTMS_STOP_PAUSE_PAUSE, status_buf);
                (void)ble_ftms_status_send(p_ftms, status_buf, status_len);
            }
        }
    }
    else if (p_evt_write->handle == p_ftms->ctrl_pt_handles.value_handle)
    {
        ble_ftms_cmd_t cmd;
        uint8_t        req_op = 0u;
        uint8_t        result = BLE_FTMS_RSP_OP_CODE_NOT_SUPPORTED;
        bool           cal_active = (p_ftms->is_calibration_active != NULL) &&
                                    p_ftms->is_calibration_active();

        if (!ble_ftms_decode_ctrl_pt(p_evt_write->data,
                                     p_evt_write->len,
                                     p_ftms->has_control,
                                     cal_active,
                                     &cmd,
                                     &req_op,
                                     &result))
        {
            return;
        }

        bool paused_drop = false;

        if (result == BLE_FTMS_RSP_SUCCESS)
        {
            if (req_op == BLE_FTMS_OP_REQUEST_CONTROL)
            {
                p_ftms->has_control = true;
            }
            else
            {
                bool is_res_cmd = (req_op == BLE_FTMS_OP_SET_TARGET_RESISTANCE) ||
                                  (req_op == BLE_FTMS_OP_SET_TARGET_POWER) ||
                                  (req_op == BLE_FTMS_OP_SET_INDOOR_BIKE_SIM);
                bool paused = (p_ftms->is_paused != NULL) && p_ftms->is_paused();

                if (is_res_cmd && paused)
                {
                    paused_drop = true;
                }
                else
                {
                    if (req_op == BLE_FTMS_OP_RESET)
                    {
                        p_ftms->has_control = false;
                    }
                    if (p_ftms->evt_handler != NULL)
                    {
                        p_ftms->evt_handler(&cmd);
                    }
                }
            }
        }

        if (p_ftms->ctrl_pt_indicate_enabled)
        {
            uint8_t raw_rsp[BLE_FTMS_CTRL_RSP_MAX_LEN];
            uint8_t raw_len = ble_ftms_encode_ctrl_rsp_for_cmd(req_op, result, &cmd, raw_rsp);
            uint8_t rsp[BLE_FTMS_CTRL_RSP_MAX_LEN];
            uint8_t rsp_len = 0u;
            if (ble_ftms_ind_queue_prepare(&p_ftms->ind_queue, raw_rsp, raw_len, rsp, &rsp_len))
            {
                send_ctrl_pt_indication(p_ftms, rsp, rsp_len);
            }
        }

        if ((result == BLE_FTMS_RSP_SUCCESS) &&
            (req_op != BLE_FTMS_OP_REQUEST_CONTROL) &&
            !paused_drop)
        {
            uint8_t status_buf[BLE_FTMS_STATUS_MAX_LEN];
            uint8_t status_len = ble_ftms_encode_status_for_cmd(&cmd, status_buf);
            if (status_len > 0u)
            {
                (void)ble_ftms_status_send(p_ftms, status_buf, status_len);
            }
        }
    }
}

uint32_t ble_ftms_init(ble_ftms_t * p_ftms, const ble_ftms_init_t * p_ftms_init)
{
    uint32_t                 err_code;
    ble_uuid_t               ble_uuid;
    ble_gatts_char_handles_t ro_handles;
    uint8_t                  feat_buf[BLE_FTMS_FEATURE_LEN];
    uint8_t                  res_range_buf[BLE_FTMS_RES_RANGE_LEN];
    uint8_t                  pwr_range_buf[BLE_FTMS_PWR_RANGE_LEN];

    if (p_ftms == NULL || p_ftms_init == NULL)
    {
        return NRF_ERROR_NULL;
    }

    memset(p_ftms, 0, sizeof(*p_ftms));
    p_ftms->evt_handler           = p_ftms_init->evt_handler;
    p_ftms->is_calibration_active = p_ftms_init->is_calibration_active;
    p_ftms->is_paused             = p_ftms_init->is_paused;
    p_ftms->conn_handle           = BLE_CONN_HANDLE_INVALID;
    reset_session_state(p_ftms);

    BLE_UUID_BLE_ASSIGN(ble_uuid, BLE_UUID_FTMS_SERVICE);
    err_code = sd_ble_gatts_service_add(BLE_GATTS_SRVC_TYPE_PRIMARY,
                                        &ble_uuid,
                                        &p_ftms->service_handle);
    if (err_code != NRF_SUCCESS)
    {
        return err_code;
    }

    (void)ble_ftms_encode_features(feat_buf);
    err_code = add_read_only_char(p_ftms->service_handle,
                                  BLE_UUID_FTMS_FEATURE_CHAR,
                                  feat_buf,
                                  sizeof(feat_buf),
                                  &ro_handles);
    if (err_code != NRF_SUCCESS)
    {
        return err_code;
    }

    err_code = indoor_bike_data_char_add(p_ftms);
    if (err_code != NRF_SUCCESS)
    {
        return err_code;
    }

    (void)ble_ftms_encode_resistance_range(res_range_buf);
    err_code = add_read_only_char(p_ftms->service_handle,
                                  BLE_UUID_FTMS_SUPP_RES_LEVEL_RANGE_CHAR,
                                  res_range_buf,
                                  sizeof(res_range_buf),
                                  &ro_handles);
    if (err_code != NRF_SUCCESS)
    {
        return err_code;
    }

    (void)ble_ftms_encode_power_range(pwr_range_buf);
    err_code = add_read_only_char(p_ftms->service_handle,
                                  BLE_UUID_FTMS_SUPP_POWER_RANGE_CHAR,
                                  pwr_range_buf,
                                  sizeof(pwr_range_buf),
                                  &ro_handles);
    if (err_code != NRF_SUCCESS)
    {
        return err_code;
    }

    err_code = control_point_char_add(p_ftms);
    if (err_code != NRF_SUCCESS)
    {
        return err_code;
    }

    err_code = status_char_add(p_ftms);
    if (err_code != NRF_SUCCESS)
    {
        return err_code;
    }

    return NRF_SUCCESS;
}

void ble_ftms_on_ble_evt(ble_ftms_t * p_ftms, ble_evt_t * p_ble_evt)
{
    if (p_ftms == NULL || p_ble_evt == NULL)
    {
        return;
    }

    switch (p_ble_evt->header.evt_id)
    {
        case BLE_GAP_EVT_CONNECTED:
            p_ftms->conn_handle = p_ble_evt->evt.gap_evt.conn_handle;
            reset_session_state(p_ftms);
            break;

        case BLE_GAP_EVT_DISCONNECTED:
            p_ftms->conn_handle = BLE_CONN_HANDLE_INVALID;
            reset_session_state(p_ftms);
            break;

        case BLE_GATTS_EVT_WRITE:
            on_write(p_ftms, p_ble_evt);
            break;

        case BLE_GATTS_EVT_HVC:
            if (p_ble_evt->evt.gatts_evt.params.hvc.handle == p_ftms->ctrl_pt_handles.value_handle)
            {
                uint8_t rsp[BLE_FTMS_CTRL_RSP_MAX_LEN];
                uint8_t rsp_len = 0u;
                if (ble_ftms_ind_queue_on_hvc(&p_ftms->ind_queue, rsp, &rsp_len))
                {
                    send_ctrl_pt_indication(p_ftms, rsp, rsp_len);
                }
            }
            break;

        default:
            break;
    }
}

uint32_t ble_ftms_indoor_bike_data_send(ble_ftms_t *          p_ftms,
                                        const irt_context_t * p_ctx,
                                        uint8_t               resistance_pct_half)
{
    if (p_ftms == NULL || p_ctx == NULL)
    {
        return NRF_ERROR_NULL;
    }
    if (p_ftms->conn_handle == BLE_CONN_HANDLE_INVALID || !p_ftms->ibd_notify_enabled)
    {
        return NRF_SUCCESS;
    }

    uint8_t                encoded[BLE_FTMS_INDOOR_BIKE_DATA_LEN];
    uint16_t               len;
    uint16_t               hvx_len;
    ble_gatts_hvx_params_t hvx_params;
    uint32_t               err_code;

    len     = ble_ftms_encode_indoor_bike_data(p_ctx->instant_speed_mps,
                                               resistance_pct_half,
                                               p_ctx->instant_power,
                                               encoded);
    hvx_len = len;

    memset(&hvx_params, 0, sizeof(hvx_params));
    hvx_params.handle = p_ftms->ibd_handles.value_handle;
    hvx_params.type   = BLE_GATT_HVX_NOTIFICATION;
    hvx_params.offset = 0;
    hvx_params.p_len  = &hvx_len;
    hvx_params.p_data = encoded;

    err_code = sd_ble_gatts_hvx(p_ftms->conn_handle, &hvx_params);
    if (err_code == BLE_ERROR_GATTS_SYS_ATTR_MISSING)
    {
        (void)sd_ble_gatts_sys_attr_set(p_ftms->conn_handle, NULL, 0);
    }
    else if ((err_code == NRF_SUCCESS) && (hvx_len != len))
    {
        err_code = NRF_ERROR_DATA_SIZE;
    }
    else if (err_code != NRF_SUCCESS)
    {
        FTMS_LOG("[FTMS]:ibd notify err: 0x%08lx\r\n", (unsigned long)err_code);
    }

    return err_code;
}

uint32_t ble_ftms_status_send(ble_ftms_t *    p_ftms,
                              const uint8_t * p_data,
                              uint8_t         len)
{
    if (p_ftms == NULL || p_data == NULL)
    {
        return NRF_ERROR_NULL;
    }
    if (len == 0u || len > BLE_FTMS_STATUS_MAX_LEN)
    {
        return NRF_ERROR_INVALID_PARAM;
    }
    if (p_ftms->conn_handle == BLE_CONN_HANDLE_INVALID || !p_ftms->status_notify_enabled)
    {
        return NRF_SUCCESS;
    }

    uint8_t                buf[BLE_FTMS_STATUS_MAX_LEN];
    uint16_t               hvx_len = len;
    ble_gatts_hvx_params_t hvx_params;
    uint32_t               err_code;

    memcpy(buf, p_data, len);
    memset(&hvx_params, 0, sizeof(hvx_params));
    hvx_params.handle = p_ftms->status_handles.value_handle;
    hvx_params.type   = BLE_GATT_HVX_NOTIFICATION;
    hvx_params.offset = 0;
    hvx_params.p_len  = &hvx_len;
    hvx_params.p_data = buf;

    err_code = sd_ble_gatts_hvx(p_ftms->conn_handle, &hvx_params);
    if (err_code == BLE_ERROR_GATTS_SYS_ATTR_MISSING)
    {
        (void)sd_ble_gatts_sys_attr_set(p_ftms->conn_handle, NULL, 0);
    }
    else if ((err_code == NRF_SUCCESS) && (hvx_len != len))
    {
        err_code = NRF_ERROR_DATA_SIZE;
    }
    else if (err_code != NRF_SUCCESS)
    {
        FTMS_LOG("[FTMS]:status notify err: 0x%08lx\r\n", (unsigned long)err_code);
    }

    return err_code;
}
