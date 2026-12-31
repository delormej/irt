#include <stdint.h>
#include <stdbool.h>
#include <string.h>
#include "cutest/CuTest.h"
#include "ble_irt_admin_codec.h"

static void assert_bytes_eq(CuTest * tc,
                            const uint8_t * expected,
                            const uint8_t * actual,
                            size_t len)
{
    for (size_t i = 0; i < len; i++)
    {
        CuAssertIntEquals(tc, (int)expected[i], (int)actual[i]);
    }
}

static void test_admin_uuid_constants(CuTest * tc)
{
    const uint8_t base[16] = BLE_IRT_ADMIN_BASE_UUID_INIT;
    const uint8_t expected[16] = {
        0xC4, 0x44, 0xC8, 0xBB, 0x4B, 0xE5, 0x8C, 0x40,
        0xBF, 0x41, 0xD1, 0xEF, 0x00, 0x00, 0x99, 0xE8
    };
    assert_bytes_eq(tc, expected, base, 16u);
    CuAssertIntEquals(tc, 0x0001, (int)BLE_UUID_IRT_ADMIN_SERVICE);
    CuAssertIntEquals(tc, 0x0002, (int)BLE_UUID_IRT_ADMIN_CMD_CHAR);
    CuAssertIntEquals(tc, 0x0003, (int)BLE_UUID_IRT_ADMIN_EVT_CHAR);
}

static void test_admin_envelope_and_seq_wrap(CuTest * tc)
{
    uint8_t page[8] = { 0xF4, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07 };
    uint8_t out[BLE_IRT_ADMIN_EVT_LEN];

    uint8_t seq = 254u;
    CuAssertIntEquals(tc, 10, (int)ble_irt_admin_encode_evt(BLE_IRT_ADMIN_STATUS_DATA_PAGE, seq++, page, out));
    const uint8_t exp_254[10] = { 0x00, 254, 0xF4, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07 };
    assert_bytes_eq(tc, exp_254, out, 10u);

    CuAssertIntEquals(tc, 10, (int)ble_irt_admin_encode_evt(BLE_IRT_ADMIN_STATUS_ACK_OK, seq++, page, out));
    CuAssertIntEquals(tc, 0x01, (int)out[0]);
    CuAssertIntEquals(tc, 255, (int)out[1]);

    CuAssertIntEquals(tc, 10, (int)ble_irt_admin_encode_evt(BLE_IRT_ADMIN_STATUS_ACK_OK, seq++, NULL, out));
    const uint8_t exp_zero[10] = { 0x01, 0, 0, 0, 0, 0, 0, 0, 0, 0 };
    assert_bytes_eq(tc, exp_zero, out, 10u);
    CuAssertIntEquals(tc, 1, (int)seq);

    /* Short RX echo is zero-padded */
    const uint8_t short_rx[3] = { 0xF0, 0x66, 0xAA };
    CuAssertIntEquals(tc, 10, (int)ble_irt_admin_encode_echo_evt(
        BLE_IRT_ADMIN_STATUS_ERR_INVALID_PARAM, 42u, short_rx, sizeof(short_rx), out));
    const uint8_t exp_short[10] = { 0x03, 42, 0xF0, 0x66, 0xAA, 0, 0, 0, 0, 0 };
    assert_bytes_eq(tc, exp_short, out, 10u);

    /* Overlong RX echo truncates to 8 payload bytes */
    const uint8_t long_rx[10] = { 1, 2, 3, 4, 5, 6, 7, 8, 9, 10 };
    CuAssertIntEquals(tc, 10, (int)ble_irt_admin_encode_echo_evt(
        BLE_IRT_ADMIN_STATUS_ERR_INVALID_PARAM, 43u, long_rx, sizeof(long_rx), out));
    const uint8_t exp_long[10] = { 0x03, 43, 1, 2, 3, 4, 5, 6, 7, 8 };
    assert_bytes_eq(tc, exp_long, out, 10u);
}

static void test_admin_bad_lengths(CuTest * tc)
{
    ble_irt_admin_decoded_t dec;
    uint8_t buf[10] = { 0xF0, 0x66, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x00, 0x00 };
    const uint16_t bad_lens[] = { 0u, 1u, 7u, 9u, 10u };

    ble_irt_admin_decode_cmd(NULL, 8u, false, &dec);
    CuAssertIntEquals(tc, BLE_IRT_ADMIN_ACTION_NONE, (int)dec.action);
    CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ERR_INVALID_PARAM, (int)dec.status);

    for (size_t i = 0; i < sizeof(bad_lens) / sizeof(bad_lens[0]); i++)
    {
        ble_irt_admin_decode_cmd(buf, bad_lens[i], false, &dec);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_ACTION_NONE, (int)dec.action);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ERR_INVALID_PARAM, (int)dec.status);
    }
}

static void test_admin_page46_allowlist(CuTest * tc)
{
    ble_irt_admin_decoded_t dec;
    CuAssertIntEquals(tc, 0xFA, (int)BLE_IRT_ADMIN_PAGE_BOOT_DIAG_EXT);
    const uint8_t allowed[] = { 0x37u, 0x52u, 0xF1u, 0xF2u, 0xF3u, 0xF4u, 0xF5u, 0xF6u, 0xF7u, 0xFAu };
    const uint8_t denied[]  = { 0x01u, 0x02u, 0x10u, 0x36u, 0x47u, 0x50u, 0x51u, 0xF0u, 0xF8u, 0xF9u, 0xFBu, 0xFFu };

    for (size_t i = 0; i < sizeof(allowed); i++)
    {
        uint8_t req[8] = { 0x46, 0xFF, 0xFF, 0xFF, 0xFF, 0x81, allowed[i], 0x01 };
        CuAssertTrue(tc, ble_irt_admin_page46_is_allowed(allowed[i]));
        ble_irt_admin_decode_cmd(req, 8u, true, &dec);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_ACTION_PAGE_REQ, (int)dec.action);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_DATA_PAGE, (int)dec.status);
        CuAssertIntEquals(tc, (int)allowed[i], (int)dec.req_page_id);
    }

    for (size_t i = 0; i < sizeof(denied); i++)
    {
        uint8_t req[8] = { 0x46, 0xFF, 0xFF, 0xFF, 0xFF, 0x81, denied[i], 0x01 };
        CuAssertTrue(tc, !ble_irt_admin_page46_is_allowed(denied[i]));
        ble_irt_admin_decode_cmd(req, 8u, false, &dec);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_ACTION_NONE, (int)dec.action);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ERR_UNSUPPORTED, (int)dec.status);
    }

    /* Invalid command_type (!= 0x01) -> ERR_INVALID_PARAM (0x03) */
    uint8_t bad_cmd0[8] = { 0x46, 0xFF, 0xFF, 0xFF, 0xFF, 0x81, 0xF2, 0x00 };
    uint8_t bad_cmd2[8] = { 0x46, 0xFF, 0xFF, 0xFF, 0xFF, 0x81, 0xF2, 0x02 };
    ble_irt_admin_decode_cmd(bad_cmd0, 8u, false, &dec);
    CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ERR_INVALID_PARAM, (int)dec.status);
    ble_irt_admin_decode_cmd(bad_cmd2, 8u, false, &dec);
    CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ERR_INVALID_PARAM, (int)dec.status);
}

static void test_admin_cal_active_guards_and_vendor_cmds(CuTest * tc)
{
    ble_irt_admin_decoded_t dec;

    /* Blocked during cal_active: 0x01, 0x37, 0xF0:0x61, 0xF0:0x67:0x20/0x21, 0xF0:0x68:0x01/0x02, 0xF2, 0xF3 */
    const uint8_t blocked[][8] = {
        { 0x01, 0x80, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF },
        { 0x01, 0x00, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF },
        { 0x37, 0, 0, 0, 0, 0, 0, 0 },
        { 0xF0, 0x61, 0xFF, 0x00, 0x05, 0xFF, 0xFF, 0xFF },
        { 0xF0, 0x67, 0x20, 0x00, 0x00, 0xFF, 0xFF, 0xFF },
        { 0xF0, 0x67, 0x21, 0x00, 0xFF, 0xFF, 0xFF, 0xFF },
        { 0xF0, 0x67, 0x21, 0x01, 0xFF, 0xFF, 0xFF, 0xFF },
        { 0xF0, 0x68, 0x01, 0x00, 0xFF, 0xFF, 0xFF, 0xFF },
        { 0xF0, 0x68, 0x02, 0x01, 0xFF, 0xFF, 0xFF, 0xFF },
        { 0xF2, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x00 },
        { 0xF3, 0xFF, 0xFF, 0xFF, 0xFF, 0x02, 0x04, 0x01 }
    };
    const ble_irt_admin_action_e blocked_actions[] = {
        BLE_IRT_ADMIN_ACTION_CAL_PAGE1,
        BLE_IRT_ADMIN_ACTION_CAL_PAGE1,
        BLE_IRT_ADMIN_ACTION_USER_CONFIG,
        BLE_IRT_ADMIN_ACTION_MOVE_SERVO,
        BLE_IRT_ADMIN_ACTION_SET_PARAM_GAP_OFFSET,
        BLE_IRT_ADMIN_ACTION_SET_PARAM_MAGNET_TYPE,
        BLE_IRT_ADMIN_ACTION_SET_PARAM_MAGNET_TYPE,
        BLE_IRT_ADMIN_ACTION_CAL_IRT,
        BLE_IRT_ADMIN_ACTION_CAL_IRT,
        BLE_IRT_ADMIN_ACTION_IRT_SETTINGS,
        BLE_IRT_ADMIN_ACTION_POWER_ADJUST
    };

    for (size_t i = 0; i < sizeof(blocked) / sizeof(blocked[0]); i++)
    {
        ble_irt_admin_decode_cmd(blocked[i], 8u, false, &dec);
        CuAssertIntEquals(tc, (int)blocked_actions[i], (int)dec.action);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ACK_OK, (int)dec.status);

        ble_irt_admin_decode_cmd(blocked[i], 8u, true, &dec);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_ACTION_NONE, (int)dec.action);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL, (int)dec.status);
    }

    /* Allowed even during cal_active: 0xF0:0x64/65/66/67:15/67:1B/68:00 (abort) */
    const uint8_t always_ok[][8] = {
        { 0xF0, 0x64, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF },
        { 0xF0, 0x65, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF },
        { 0xF0, 0x66, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF },
        { 0xF0, 0x67, 0x15, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF },
        { 0xF0, 0x67, 0x1B, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF },
        { 0xF0, 0x68, 0x00, 0x00, 0xFF, 0xFF, 0xFF, 0xFF }
    };
    const ble_irt_admin_action_e always_actions[] = {
        BLE_IRT_ADMIN_ACTION_ENTER_DFU,
        BLE_IRT_ADMIN_ACTION_TOGGLE_BG_SCAN,
        BLE_IRT_ADMIN_ACTION_BLINK_LED,
        BLE_IRT_ADMIN_ACTION_SET_PARAM_CHARGER,
        BLE_IRT_ADMIN_ACTION_SET_PARAM_SLEEP,
        BLE_IRT_ADMIN_ACTION_CAL_IRT
    };

    for (size_t i = 0; i < sizeof(always_ok) / sizeof(always_ok[0]); i++)
    {
        ble_irt_admin_decode_cmd(always_ok[i], 8u, true, &dec);
        CuAssertIntEquals(tc, (int)always_actions[i], (int)dec.action);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ACK_OK, (int)dec.status);
    }

    /* Invalid 0xF0:0x68 sub-action passes through codec even during cal_active so adapter returns 0x03 */
    const uint8_t bad_cal_irt[8] = { 0xF0, 0x68, 0x03, 0x00, 0xFF, 0xFF, 0xFF, 0xFF };
    ble_irt_admin_decode_cmd(bad_cal_irt, 8u, true, &dec);
    CuAssertIntEquals(tc, BLE_IRT_ADMIN_ACTION_CAL_IRT, (int)dec.action);
    CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ACK_OK, (int)dec.status);

    /* Invalid 0xF0:0x67:0x21 magnet_type values -> ERR_INVALID_PARAM (0x03) when idle, ERR_BUSY_CAL when active */
    const uint8_t bad_mag_vals[] = { 0x02u, 0xFFu };
    for (size_t i = 0; i < sizeof(bad_mag_vals); i++)
    {
        uint8_t bad_mag_cmd[8] = { 0xF0, 0x67, 0x21, bad_mag_vals[i], 0xFF, 0xFF, 0xFF, 0xFF };
        ble_irt_admin_decode_cmd(bad_mag_cmd, 8u, false, &dec);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_ACTION_NONE, (int)dec.action);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ERR_INVALID_PARAM, (int)dec.status);

        ble_irt_admin_decode_cmd(bad_mag_cmd, 8u, true, &dec);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_ACTION_NONE, (int)dec.action);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL, (int)dec.status);
    }

    /* Unsupported pages, 0xF0 sub-commands, and 0xF0:0x67 subpages -> ERR_UNSUPPORTED (0x02) */
    const uint8_t unsupported[][8] = {
        { 0x30, 0, 0, 0, 0, 0, 0, 0 },
        { 0x31, 0, 0, 0, 0, 0, 0, 0 },
        { 0xF4, 0, 0, 0, 0, 0, 0, 0 },
        { 0xF5, 0, 0, 0, 0, 0, 0, 0 },
        { 0xF0, 0x60, 0, 0, 0, 0, 0, 0 },
        { 0xF0, 0x62, 0, 0, 0, 0, 0, 0 },
        { 0xF0, 0x69, 0, 0, 0, 0, 0, 0 },
        { 0xF0, 0x67, 0x00, 0, 0, 0, 0, 0 },
        { 0xF0, 0x67, 0x14, 0, 0, 0, 0, 0 },
        { 0xF0, 0x67, 0x27, 0, 0, 0, 0, 0 }
    };
    for (size_t i = 0; i < sizeof(unsupported) / sizeof(unsupported[0]); i++)
    {
        ble_irt_admin_decode_cmd(unsupported[i], 8u, false, &dec);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_ACTION_NONE, (int)dec.action);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ERR_UNSUPPORTED, (int)dec.status);
    }
}

static void test_admin_ant_channels_cmd(CuTest * tc)
{
    ble_irt_admin_decoded_t dec;

    CuAssertIntEquals(tc, 0x22, (int)BLE_IRT_ADMIN_SUBPAGE_ANT_CHANNELS);

    /* Valid masks 0x00..0x03 -> SET_PARAM_ANT_CHANNELS when idle, ERR_BUSY_CAL when calibrating */
    for (uint8_t mask = 0x00u; mask <= 0x03u; mask++)
    {
        uint8_t cmd[8] = { 0xF0, 0x67, 0x22, mask, 0xFF, 0xFF, 0xFF, 0xFF };
        ble_irt_admin_decode_cmd(cmd, 8u, false, &dec);
        CuAssertIntEquals(tc, (int)BLE_IRT_ADMIN_ACTION_SET_PARAM_ANT_CHANNELS, (int)dec.action);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ACK_OK, (int)dec.status);

        ble_irt_admin_decode_cmd(cmd, 8u, true, &dec);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_ACTION_NONE, (int)dec.action);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL, (int)dec.status);
    }

    /* Reserved bits set -> ERR_INVALID_PARAM when idle, ERR_BUSY_CAL checked first when calibrating */
    const uint8_t bad_masks[] = { 0x04u, 0x80u, 0xFFu };
    for (size_t i = 0; i < sizeof(bad_masks); i++)
    {
        uint8_t cmd[8] = { 0xF0, 0x67, 0x22, bad_masks[i], 0xFF, 0xFF, 0xFF, 0xFF };
        ble_irt_admin_decode_cmd(cmd, 8u, false, &dec);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_ACTION_NONE, (int)dec.action);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ERR_INVALID_PARAM, (int)dec.status);

        ble_irt_admin_decode_cmd(cmd, 8u, true, &dec);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_ACTION_NONE, (int)dec.action);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL, (int)dec.status);
    }

    /* Bad length -> ERR_INVALID_PARAM */
    uint8_t short_cmd[4] = { 0xF0, 0x67, 0x22, 0x03 };
    ble_irt_admin_decode_cmd(short_cmd, sizeof(short_cmd), false, &dec);
    CuAssertIntEquals(tc, BLE_IRT_ADMIN_ACTION_NONE, (int)dec.action);
    CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ERR_INVALID_PARAM, (int)dec.status);
}

static void test_admin_ble_cps_cmd(CuTest * tc)
{
    ble_irt_admin_decoded_t dec;

    CuAssertIntEquals(tc, 0x23, (int)BLE_IRT_ADMIN_SUBPAGE_BLE_CPS);

    /* Valid values 0/1 -> SET_PARAM_BLE_CPS when idle, ERR_BUSY_CAL when calibrating */
    for (uint8_t val = 0u; val <= 1u; val++)
    {
        uint8_t cmd[8] = { 0xF0, 0x67, 0x23, val, 0xFF, 0xFF, 0xFF, 0xFF };
        ble_irt_admin_decode_cmd(cmd, 8u, false, &dec);
        CuAssertIntEquals(tc, (int)BLE_IRT_ADMIN_ACTION_SET_PARAM_BLE_CPS, (int)dec.action);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ACK_OK, (int)dec.status);

        ble_irt_admin_decode_cmd(cmd, 8u, true, &dec);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_ACTION_NONE, (int)dec.action);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL, (int)dec.status);
    }

    /* Invalid values -> ERR_INVALID_PARAM when idle, ERR_BUSY_CAL checked first when calibrating */
    const uint8_t bad_vals[] = { 0x02u, 0x80u, 0xFFu };
    for (size_t i = 0; i < sizeof(bad_vals); i++)
    {
        uint8_t cmd[8] = { 0xF0, 0x67, 0x23, bad_vals[i], 0xFF, 0xFF, 0xFF, 0xFF };
        ble_irt_admin_decode_cmd(cmd, 8u, false, &dec);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_ACTION_NONE, (int)dec.action);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ERR_INVALID_PARAM, (int)dec.status);

        ble_irt_admin_decode_cmd(cmd, 8u, true, &dec);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_ACTION_NONE, (int)dec.action);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL, (int)dec.status);
    }

    /* Bad length -> ERR_INVALID_PARAM */
    uint8_t short_cmd[4] = { 0xF0, 0x67, 0x23, 0x01 };
    ble_irt_admin_decode_cmd(short_cmd, sizeof(short_cmd), false, &dec);
    CuAssertIntEquals(tc, BLE_IRT_ADMIN_ACTION_NONE, (int)dec.action);
    CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ERR_INVALID_PARAM, (int)dec.status);
}

static void test_admin_pause_cmd(CuTest * tc)
{
    ble_irt_admin_decoded_t dec;

    CuAssertIntEquals(tc, 0x24, (int)BLE_IRT_ADMIN_SUBPAGE_PAUSE);

    /* Valid values 0 (resume) / 1 (pause) -> SET_PARAM_PAUSE when idle, ERR_BUSY_CAL when calibrating */
    for (uint8_t val = 0u; val <= 1u; val++)
    {
        uint8_t cmd[8] = { 0xF0, 0x67, 0x24, val, 0xFF, 0xFF, 0xFF, 0xFF };
        ble_irt_admin_decode_cmd(cmd, 8u, false, &dec);
        CuAssertIntEquals(tc, (int)BLE_IRT_ADMIN_ACTION_SET_PARAM_PAUSE, (int)dec.action);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ACK_OK, (int)dec.status);

        ble_irt_admin_decode_cmd(cmd, 8u, true, &dec);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_ACTION_NONE, (int)dec.action);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL, (int)dec.status);
    }

    /* Invalid values -> ERR_INVALID_PARAM when idle, ERR_BUSY_CAL checked first when calibrating */
    const uint8_t bad_vals[] = { 0x02u, 0x80u, 0xFFu };
    for (size_t i = 0; i < sizeof(bad_vals); i++)
    {
        uint8_t cmd[8] = { 0xF0, 0x67, 0x24, bad_vals[i], 0xFF, 0xFF, 0xFF, 0xFF };
        ble_irt_admin_decode_cmd(cmd, 8u, false, &dec);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_ACTION_NONE, (int)dec.action);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ERR_INVALID_PARAM, (int)dec.status);

        ble_irt_admin_decode_cmd(cmd, 8u, true, &dec);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_ACTION_NONE, (int)dec.action);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL, (int)dec.status);
    }

    /* Bad length -> ERR_INVALID_PARAM */
    uint8_t short_cmd[4] = { 0xF0, 0x67, 0x24, 0x01 };
    ble_irt_admin_decode_cmd(short_cmd, sizeof(short_cmd), false, &dec);
    CuAssertIntEquals(tc, BLE_IRT_ADMIN_ACTION_NONE, (int)dec.action);
    CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ERR_INVALID_PARAM, (int)dec.status);
}

static void test_admin_raw_stream_cmd(CuTest * tc)
{
    ble_irt_admin_decoded_t dec;

    CuAssertIntEquals(tc, 20, (int)BLE_IRT_ADMIN_STREAM_MAX_LEN);
    CuAssertIntEquals(tc, 0x25, (int)BLE_IRT_ADMIN_SUBPAGE_RAW_STREAM);

    /* Valid masks 0x00..0x03 -> SET_PARAM_RAW_STREAM when idle, ERR_BUSY_CAL when calibrating */
    for (uint8_t flags = 0x00u; flags <= 0x03u; flags++)
    {
        uint8_t cmd[8] = { 0xF0, 0x67, 0x25, flags, 0xFF, 0xFF, 0xFF, 0xFF };
        ble_irt_admin_decode_cmd(cmd, 8u, false, &dec);
        CuAssertIntEquals(tc, (int)BLE_IRT_ADMIN_ACTION_SET_PARAM_RAW_STREAM, (int)dec.action);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ACK_OK, (int)dec.status);

        ble_irt_admin_decode_cmd(cmd, 8u, true, &dec);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_ACTION_NONE, (int)dec.action);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL, (int)dec.status);
    }

    /* Invalid flags (> 0x03) -> ERR_INVALID_PARAM when idle, ERR_BUSY_CAL when calibrating */
    const uint8_t bad_flags[] = { 0x04u, 0x80u, 0xFFu };
    for (size_t i = 0; i < sizeof(bad_flags); i++)
    {
        uint8_t cmd[8] = { 0xF0, 0x67, 0x25, bad_flags[i], 0xFF, 0xFF, 0xFF, 0xFF };
        ble_irt_admin_decode_cmd(cmd, 8u, false, &dec);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_ACTION_NONE, (int)dec.action);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ERR_INVALID_PARAM, (int)dec.status);

        ble_irt_admin_decode_cmd(cmd, 8u, true, &dec);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_ACTION_NONE, (int)dec.action);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL, (int)dec.status);
    }

    /* Bad length -> ERR_INVALID_PARAM */
    uint8_t short_cmd[4] = { 0xF0, 0x67, 0x25, 0x03 };
    ble_irt_admin_decode_cmd(short_cmd, sizeof(short_cmd), false, &dec);
    CuAssertIntEquals(tc, BLE_IRT_ADMIN_ACTION_NONE, (int)dec.action);
    CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ERR_INVALID_PARAM, (int)dec.status);
}

static void test_admin_ant_erg_diag_cmd(CuTest * tc)
{
    ble_irt_admin_decoded_t dec;

    CuAssertIntEquals(tc, 0x26, (int)BLE_IRT_ADMIN_SUBPAGE_ANT_ERG_DIAG);

    /* Valid values 0 (OFF) / 1 (ON) -> SET_PARAM_ANT_ERG_DIAG when idle, ERR_BUSY_CAL when calibrating */
    for (uint8_t val = 0u; val <= 1u; val++)
    {
        uint8_t cmd[8] = { 0xF0, 0x67, 0x26, val, 0xFF, 0xFF, 0xFF, 0xFF };
        ble_irt_admin_decode_cmd(cmd, 8u, false, &dec);
        CuAssertIntEquals(tc, (int)BLE_IRT_ADMIN_ACTION_SET_PARAM_ANT_ERG_DIAG, (int)dec.action);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ACK_OK, (int)dec.status);

        ble_irt_admin_decode_cmd(cmd, 8u, true, &dec);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_ACTION_NONE, (int)dec.action);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL, (int)dec.status);
    }

    /* Invalid values -> ERR_INVALID_PARAM when idle, ERR_BUSY_CAL checked first when calibrating */
    const uint8_t bad_vals[] = { 0x02u, 0x80u, 0xFFu };
    for (size_t i = 0; i < sizeof(bad_vals); i++)
    {
        uint8_t cmd[8] = { 0xF0, 0x67, 0x26, bad_vals[i], 0xFF, 0xFF, 0xFF, 0xFF };
        ble_irt_admin_decode_cmd(cmd, 8u, false, &dec);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_ACTION_NONE, (int)dec.action);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ERR_INVALID_PARAM, (int)dec.status);

        ble_irt_admin_decode_cmd(cmd, 8u, true, &dec);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_ACTION_NONE, (int)dec.action);
        CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL, (int)dec.status);
    }

    /* Bad length -> ERR_INVALID_PARAM */
    uint8_t short_cmd[4] = { 0xF0, 0x67, 0x26, 0x01 };
    ble_irt_admin_decode_cmd(short_cmd, sizeof(short_cmd), false, &dec);
    CuAssertIntEquals(tc, BLE_IRT_ADMIN_ACTION_NONE, (int)dec.action);
    CuAssertIntEquals(tc, BLE_IRT_ADMIN_STATUS_ERR_INVALID_PARAM, (int)dec.status);
}

CuSuite * cu_getsuite_ble_irt_admin(void)
{
    CuSuite * suite = CuSuiteNew();
    SUITE_ADD_TEST(suite, test_admin_uuid_constants);
    SUITE_ADD_TEST(suite, test_admin_envelope_and_seq_wrap);
    SUITE_ADD_TEST(suite, test_admin_bad_lengths);
    SUITE_ADD_TEST(suite, test_admin_page46_allowlist);
    SUITE_ADD_TEST(suite, test_admin_cal_active_guards_and_vendor_cmds);
    SUITE_ADD_TEST(suite, test_admin_ant_channels_cmd);
    SUITE_ADD_TEST(suite, test_admin_ble_cps_cmd);
    SUITE_ADD_TEST(suite, test_admin_pause_cmd);
    SUITE_ADD_TEST(suite, test_admin_raw_stream_cmd);
    SUITE_ADD_TEST(suite, test_admin_ant_erg_diag_cmd);
    return suite;
}
