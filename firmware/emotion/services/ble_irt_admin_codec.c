/* Copyright (c) 2013-2026 Inside Ride Technologies, LLC. All Rights Reserved.
 */

#include "ble_irt_admin_codec.h"
#include <string.h>

bool ble_irt_admin_page46_is_allowed(uint8_t page_id)
{
    switch (page_id)
    {
        case 0x37u:
        case 0x52u:
        case 0xF1u:
        case 0xF2u:
        case 0xF3u:
        case 0xF4u:
        case 0xF5u:
        case 0xF6u:
        case 0xF7u:
        case BLE_IRT_ADMIN_PAGE_BOOT_DIAG_EXT:
            return true;

        default:
            return false;
    }
}

void ble_irt_admin_decode_cmd(const uint8_t *           p_data,
                              uint16_t                  len,
                              bool                      cal_active,
                              ble_irt_admin_decoded_t * p_out)
{
    if (p_out == NULL)
    {
        return;
    }

    p_out->action      = BLE_IRT_ADMIN_ACTION_NONE;
    p_out->status      = BLE_IRT_ADMIN_STATUS_ERR_UNSUPPORTED;
    p_out->req_page_id = 0u;

    if (p_data == NULL || len != BLE_IRT_ADMIN_CMD_LEN)
    {
        p_out->status = BLE_IRT_ADMIN_STATUS_ERR_INVALID_PARAM;
        return;
    }

    switch (p_data[0])
    {
        case BLE_IRT_ADMIN_PAGE_CAL_REQUEST:
            if (cal_active)
            {
                p_out->status = BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL;
            }
            else
            {
                p_out->action = BLE_IRT_ADMIN_ACTION_CAL_PAGE1;
                p_out->status = BLE_IRT_ADMIN_STATUS_ACK_OK;
            }
            break;

        case BLE_IRT_ADMIN_PAGE_USER_CONFIG:
            if (cal_active)
            {
                p_out->status = BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL;
            }
            else
            {
                p_out->action = BLE_IRT_ADMIN_ACTION_USER_CONFIG;
                p_out->status = BLE_IRT_ADMIN_STATUS_ACK_OK;
            }
            break;

        case BLE_IRT_ADMIN_PAGE_REQUEST_DATA:
            if (p_data[7] != BLE_IRT_ADMIN_REQ_CMD_DATA_PAGE)
            {
                p_out->status = BLE_IRT_ADMIN_STATUS_ERR_INVALID_PARAM;
            }
            else if (!ble_irt_admin_page46_is_allowed(p_data[6]))
            {
                p_out->status = BLE_IRT_ADMIN_STATUS_ERR_UNSUPPORTED;
            }
            else
            {
                p_out->action      = BLE_IRT_ADMIN_ACTION_PAGE_REQ;
                p_out->status      = BLE_IRT_ADMIN_STATUS_DATA_PAGE;
                p_out->req_page_id = p_data[6];
            }
            break;

        case BLE_IRT_ADMIN_PAGE_VENDOR_CMD:
            switch (p_data[1])
            {
                case BLE_IRT_ADMIN_CMD_MOVE_SERVO:
                    if (cal_active)
                    {
                        p_out->status = BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL;
                    }
                    else
                    {
                        p_out->action = BLE_IRT_ADMIN_ACTION_MOVE_SERVO;
                        p_out->status = BLE_IRT_ADMIN_STATUS_ACK_OK;
                    }
                    break;

                case BLE_IRT_ADMIN_CMD_ENTER_DFU:
                    p_out->action = BLE_IRT_ADMIN_ACTION_ENTER_DFU;
                    p_out->status = BLE_IRT_ADMIN_STATUS_ACK_OK;
                    break;

                case BLE_IRT_ADMIN_CMD_TOGGLE_BG_SCAN:
                    p_out->action = BLE_IRT_ADMIN_ACTION_TOGGLE_BG_SCAN;
                    p_out->status = BLE_IRT_ADMIN_STATUS_ACK_OK;
                    break;

                case BLE_IRT_ADMIN_CMD_BLINK_LED:
                    p_out->action = BLE_IRT_ADMIN_ACTION_BLINK_LED;
                    p_out->status = BLE_IRT_ADMIN_STATUS_ACK_OK;
                    break;

                case BLE_IRT_ADMIN_CMD_SET_PARAMETER:
                    switch (p_data[2])
                    {
                        case BLE_IRT_ADMIN_SUBPAGE_CHARGER:
                            p_out->action = BLE_IRT_ADMIN_ACTION_SET_PARAM_CHARGER;
                            p_out->status = BLE_IRT_ADMIN_STATUS_ACK_OK;
                            break;

                        case BLE_IRT_ADMIN_SUBPAGE_SLEEP:
                            p_out->action = BLE_IRT_ADMIN_ACTION_SET_PARAM_SLEEP;
                            p_out->status = BLE_IRT_ADMIN_STATUS_ACK_OK;
                            break;

                        case BLE_IRT_ADMIN_SUBPAGE_GAP_OFFSET:
                            if (cal_active)
                            {
                                p_out->status = BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL;
                            }
                            else
                            {
                                p_out->action = BLE_IRT_ADMIN_ACTION_SET_PARAM_GAP_OFFSET;
                                p_out->status = BLE_IRT_ADMIN_STATUS_ACK_OK;
                            }
                            break;

                        case BLE_IRT_ADMIN_SUBPAGE_MAGNET_TYPE:
                            if (cal_active)
                            {
                                p_out->status = BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL;
                            }
                            else if (p_data[3] > 1u)
                            {
                                p_out->status = BLE_IRT_ADMIN_STATUS_ERR_INVALID_PARAM;
                            }
                            else
                            {
                                p_out->action = BLE_IRT_ADMIN_ACTION_SET_PARAM_MAGNET_TYPE;
                                p_out->status = BLE_IRT_ADMIN_STATUS_ACK_OK;
                            }
                            break;

                        case BLE_IRT_ADMIN_SUBPAGE_ANT_CHANNELS:
                            if (cal_active)
                            {
                                p_out->status = BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL;
                            }
                            else if ((p_data[3] & (uint8_t)~0x03u) != 0u)
                            {
                                p_out->status = BLE_IRT_ADMIN_STATUS_ERR_INVALID_PARAM;
                            }
                            else
                            {
                                p_out->action = BLE_IRT_ADMIN_ACTION_SET_PARAM_ANT_CHANNELS;
                                p_out->status = BLE_IRT_ADMIN_STATUS_ACK_OK;
                            }
                            break;

                        case BLE_IRT_ADMIN_SUBPAGE_BLE_CPS:
                            if (cal_active)
                            {
                                p_out->status = BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL;
                            }
                            else if (p_data[3] > 1u)
                            {
                                p_out->status = BLE_IRT_ADMIN_STATUS_ERR_INVALID_PARAM;
                            }
                            else
                            {
                                p_out->action = BLE_IRT_ADMIN_ACTION_SET_PARAM_BLE_CPS;
                                p_out->status = BLE_IRT_ADMIN_STATUS_ACK_OK;
                            }
                            break;

                        case BLE_IRT_ADMIN_SUBPAGE_PAUSE:
                            if (cal_active)
                            {
                                p_out->status = BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL;
                            }
                            else if (p_data[3] > 1u)
                            {
                                p_out->status = BLE_IRT_ADMIN_STATUS_ERR_INVALID_PARAM;
                            }
                            else
                            {
                                p_out->action = BLE_IRT_ADMIN_ACTION_SET_PARAM_PAUSE;
                                p_out->status = BLE_IRT_ADMIN_STATUS_ACK_OK;
                            }
                            break;

                        case BLE_IRT_ADMIN_SUBPAGE_RAW_STREAM:
                            if (cal_active)
                            {
                                p_out->status = BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL;
                            }
                            else if ((p_data[3] & (uint8_t)~0x03u) != 0u)
                            {
                                p_out->status = BLE_IRT_ADMIN_STATUS_ERR_INVALID_PARAM;
                            }
                            else
                            {
                                p_out->action = BLE_IRT_ADMIN_ACTION_SET_PARAM_RAW_STREAM;
                                p_out->status = BLE_IRT_ADMIN_STATUS_ACK_OK;
                            }
                            break;

                        case BLE_IRT_ADMIN_SUBPAGE_ANT_ERG_DIAG:
                            if (cal_active)
                            {
                                p_out->status = BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL;
                            }
                            else if (p_data[3] > 1u)
                            {
                                p_out->status = BLE_IRT_ADMIN_STATUS_ERR_INVALID_PARAM;
                            }
                            else
                            {
                                p_out->action = BLE_IRT_ADMIN_ACTION_SET_PARAM_ANT_ERG_DIAG;
                                p_out->status = BLE_IRT_ADMIN_STATUS_ACK_OK;
                            }
                            break;

                        default:
                            p_out->status = BLE_IRT_ADMIN_STATUS_ERR_UNSUPPORTED;
                            break;
                    }
                    break;

                case BLE_IRT_ADMIN_CMD_CALIBRATION:
                    if (cal_active && (p_data[2] == 0x01u || p_data[2] == 0x02u))
                    {
                        p_out->status = BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL;
                    }
                    else
                    {
                        p_out->action = BLE_IRT_ADMIN_ACTION_CAL_IRT;
                        p_out->status = BLE_IRT_ADMIN_STATUS_ACK_OK;
                    }
                    break;

                default:
                    p_out->status = BLE_IRT_ADMIN_STATUS_ERR_UNSUPPORTED;
                    break;
            }
            break;

        case BLE_IRT_ADMIN_PAGE_SETTINGS:
            if (cal_active)
            {
                p_out->status = BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL;
            }
            else
            {
                p_out->action = BLE_IRT_ADMIN_ACTION_IRT_SETTINGS;
                p_out->status = BLE_IRT_ADMIN_STATUS_ACK_OK;
            }
            break;

        case BLE_IRT_ADMIN_PAGE_POWER_ADJUST:
            if (cal_active)
            {
                p_out->status = BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL;
            }
            else
            {
                p_out->action = BLE_IRT_ADMIN_ACTION_POWER_ADJUST;
                p_out->status = BLE_IRT_ADMIN_STATUS_ACK_OK;
            }
            break;

        default:
            p_out->status = BLE_IRT_ADMIN_STATUS_ERR_UNSUPPORTED;
            break;
    }
}

uint8_t ble_irt_admin_encode_evt(uint8_t       status,
                                 uint8_t       seq,
                                 const uint8_t page[BLE_IRT_ADMIN_CMD_LEN],
                                 uint8_t       out[BLE_IRT_ADMIN_EVT_LEN])
{
    out[0] = status;
    out[1] = seq;
    if (page != NULL)
    {
        memcpy(&out[2], page, BLE_IRT_ADMIN_CMD_LEN);
    }
    else
    {
        memset(&out[2], 0, BLE_IRT_ADMIN_CMD_LEN);
    }
    return BLE_IRT_ADMIN_EVT_LEN;
}

uint8_t ble_irt_admin_encode_echo_evt(uint8_t         status,
                                      uint8_t         seq,
                                      const uint8_t * p_rx,
                                      uint16_t        rx_len,
                                      uint8_t         out[BLE_IRT_ADMIN_EVT_LEN])
{
    out[0] = status;
    out[1] = seq;
    memset(&out[2], 0, BLE_IRT_ADMIN_CMD_LEN);
    if (p_rx != NULL && rx_len > 0u)
    {
        uint16_t copy_len = (rx_len > BLE_IRT_ADMIN_CMD_LEN) ? BLE_IRT_ADMIN_CMD_LEN : rx_len;
        memcpy(&out[2], p_rx, copy_len);
    }
    return BLE_IRT_ADMIN_EVT_LEN;
}
