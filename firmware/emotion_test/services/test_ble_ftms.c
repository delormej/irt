#include <math.h>
#include <stdint.h>
#include <stdbool.h>
#include <string.h>
#include "cutest/CuTest.h"
#include "ble_ftms_codec.h"
#include "ble_ftms.h"

static void assert_bytes_equal(CuTest * tc,
                               const uint8_t * expected,
                               const uint8_t * actual,
                               size_t len)
{
    for (size_t i = 0; i < len; i++)
    {
        CuAssertIntEquals(tc, (int)expected[i], (int)actual[i]);
    }
}

/* GV-1, GV-2, GV-3: 0x2ACC Features, 0x2AD6 Resistance Range, 0x2AD8 Power Range */
static void test_encode_features_and_ranges(CuTest * tc)
{
    uint8_t feat[BLE_FTMS_FEATURE_LEN];
    const uint8_t exp_feat[8] = { 0x80, 0x40, 0x00, 0x00, 0x0C, 0xE0, 0x00, 0x00 };
    CuAssertIntEquals(tc, 8, (int)ble_ftms_encode_features(feat));
    assert_bytes_equal(tc, exp_feat, feat, sizeof(exp_feat));
    /* Explicitly confirm Cadence Bit 1 = 0 and Spin Down Bit 15 = 1 */
    CuAssertIntEquals(tc, 0, (int)(feat[0] & (1u << 1)));
    CuAssertTrue(tc, (feat[5] & (1u << 7)) != 0u);

    uint8_t res[BLE_FTMS_RES_RANGE_LEN];
    const uint8_t exp_res[6] = { 0x00, 0x00, 0x64, 0x00, 0x01, 0x00 };
    CuAssertIntEquals(tc, 6, (int)ble_ftms_encode_resistance_range(res));
    assert_bytes_equal(tc, exp_res, res, sizeof(exp_res));

    uint8_t pwr[BLE_FTMS_PWR_RANGE_LEN];
    const uint8_t exp_pwr[6] = { 0x00, 0x00, 0xD0, 0x07, 0x01, 0x00 };
    CuAssertIntEquals(tc, 6, (int)ble_ftms_encode_power_range(pwr));
    assert_bytes_equal(tc, exp_pwr, pwr, sizeof(exp_pwr));
}

/* GV-4, GV-5, GV-6a/b/c: 0x2AD2 Indoor Bike Data */
static void test_encode_indoor_bike_data(CuTest * tc)
{
    uint8_t out[BLE_FTMS_INDOOR_BIKE_DATA_LEN];

    /* GV-4: Idle */
    const uint8_t exp_idle[8] = { 0x60, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00 };
    CuAssertIntEquals(tc, 8, (int)ble_ftms_encode_indoor_bike_data(0.0f, 0u, 0, out));
    assert_bytes_equal(tc, exp_idle, out, sizeof(exp_idle));

    /* GV-5: Riding (10.0 m/s = 36.00 km/h, pct_half=100 -> 50%, 250 W) */
    const uint8_t exp_ride[8] = { 0x60, 0x00, 0x10, 0x0E, 0x32, 0x00, 0xFA, 0x00 };
    CuAssertIntEquals(tc, 8, (int)ble_ftms_encode_indoor_bike_data(10.0f, 100u, 250, out));
    assert_bytes_equal(tc, exp_ride, out, sizeof(exp_ride));

    /* GV-6a: Clamps & signed negative power (200.0 m/s -> 0xFFFF, 255 -> 100, -5 W) */
    const uint8_t exp_clamp[8] = { 0x60, 0x00, 0xFF, 0xFF, 0x64, 0x00, 0xFB, 0xFF };
    CuAssertIntEquals(tc, 8, (int)ble_ftms_encode_indoor_bike_data(200.0f, 255u, -5, out));
    assert_bytes_equal(tc, exp_clamp, out, sizeof(exp_clamp));

    /* GV-6b: Negative speed -> 0 */
    CuAssertIntEquals(tc, 8, (int)ble_ftms_encode_indoor_bike_data(-1.0f, 0u, 0, out));
    assert_bytes_equal(tc, exp_idle, out, sizeof(exp_idle));

    /* GV-6c: NaN speed -> 0 */
    CuAssertIntEquals(tc, 8, (int)ble_ftms_encode_indoor_bike_data(NAN, 0u, 0, out));
    assert_bytes_equal(tc, exp_idle, out, sizeof(exp_idle));

    /* +Inf speed -> 0xFFFF */
    const uint8_t exp_inf[8] = { 0x60, 0x00, 0xFF, 0xFF, 0x00, 0x00, 0x00, 0x00 };
    CuAssertIntEquals(tc, 8, (int)ble_ftms_encode_indoor_bike_data(INFINITY, 0u, 0, out));
    assert_bytes_equal(tc, exp_inf, out, sizeof(exp_inf));
}

/* GV-7, GV-8a/b, GV-14: Control permission gating, Request Control, Reset */
static void test_ctrl_pt_control_gating_and_reset(CuTest * tc)
{
    ble_ftms_cmd_t cmd;
    uint8_t req_op = 0u;
    uint8_t result = 0u;
    uint8_t rsp[BLE_FTMS_CTRL_RSP_LEN];
    uint8_t status[BLE_FTMS_STATUS_MAX_LEN];

    /* GV-7: Unauthorized write without control */
    const uint8_t pwr_200[] = { 0x05, 0xC8, 0x00 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(pwr_200, sizeof(pwr_200), false, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_OP_SET_TARGET_POWER, (int)req_op);
    CuAssertIntEquals(tc, BLE_FTMS_RSP_CONTROL_NOT_PERMITTED, (int)result);
    ble_ftms_encode_ctrl_rsp(req_op, result, rsp);
    const uint8_t exp_gv7[3] = { 0x80, 0x05, 0x05 };
    assert_bytes_equal(tc, exp_gv7, rsp, 3);

    /* GV-8a: Request Control (idempotent whether has_control is false or true) */
    const uint8_t req_ctrl[] = { 0x00 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(req_ctrl, sizeof(req_ctrl), false, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_SUCCESS, (int)result);
    ble_ftms_encode_ctrl_rsp(req_op, result, rsp);
    const uint8_t exp_gv8a[3] = { 0x80, 0x00, 0x01 };
    assert_bytes_equal(tc, exp_gv8a, rsp, 3);

    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(req_ctrl, sizeof(req_ctrl), true, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_SUCCESS, (int)result);

    /* GV-8b: Request Control with extra byte -> Invalid Parameter (0x03) */
    const uint8_t req_ctrl_bad[] = { 0x00, 0x01 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(req_ctrl_bad, sizeof(req_ctrl_bad), false, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_INVALID_PARAMETER, (int)result);
    ble_ftms_encode_ctrl_rsp(req_op, result, rsp);
    const uint8_t exp_gv8b[3] = { 0x80, 0x00, 0x03 };
    assert_bytes_equal(tc, exp_gv8b, rsp, 3);

    /* GV-14: Op 0x01 Reset -> Success + Status [0x01] (per FTMS v1.0 §4.16.2.2, retains control) */
    const uint8_t reset_cmd[] = { 0x01 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(reset_cmd, sizeof(reset_cmd), true, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_SUCCESS, (int)result);
    ble_ftms_encode_ctrl_rsp(req_op, result, rsp);
    const uint8_t exp_gv14_rsp[3] = { 0x80, 0x01, 0x01 };
    assert_bytes_equal(tc, exp_gv14_rsp, rsp, 3);
    CuAssertIntEquals(tc, 1, (int)ble_ftms_encode_status_for_cmd(&cmd, status));
    CuAssertIntEquals(tc, 0x01, (int)status[0]);

    /* Follow-up when has_control is false (e.g., before Request Control) -> Control Not Permitted */
    const uint8_t pwr_250[] = { 0x05, 0xFA, 0x00 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(pwr_250, sizeof(pwr_250), false, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_CONTROL_NOT_PERMITTED, (int)result);
}

/* GV-9a..9f: Op 0x04 Target Resistance (1B uint8, 2B sint16, bounds, bad lengths) */
static void test_ctrl_pt_resistance_1b_and_2b(CuTest * tc)
{
    ble_ftms_cmd_t cmd;
    uint8_t req_op = 0u;
    uint8_t result = 0u;
    uint8_t status[BLE_FTMS_STATUS_MAX_LEN];

    /* GV-9a: 1B uint8 = 50 -> pct = 0.50f, Status [0x07, 0x32] */
    const uint8_t gv9a[] = { 0x04, 0x32 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(gv9a, sizeof(gv9a), true, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_SUCCESS, (int)result);
    CuAssertIntEquals(tc, 50, (int)cmd.params.resistance_level);
    CuAssertDblEquals(tc, 0.50, (double)((float)cmd.params.resistance_level / 100.0f), 1e-6);
    CuAssertIntEquals(tc, 2, (int)ble_ftms_encode_status_for_cmd(&cmd, status));
    const uint8_t exp_st9a[2] = { 0x07, 0x32 };
    assert_bytes_equal(tc, exp_st9a, status, 2);

    /* GV-9b: 2B sint16 = 100 -> pct = 1.00f, Status [0x07, 0x64] */
    const uint8_t gv9b[] = { 0x04, 0x64, 0x00 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(gv9b, sizeof(gv9b), true, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_SUCCESS, (int)result);
    CuAssertIntEquals(tc, 100, (int)cmd.params.resistance_level);
    CuAssertIntEquals(tc, 2, (int)ble_ftms_encode_status_for_cmd(&cmd, status));
    const uint8_t exp_st9b[2] = { 0x07, 0x64 };
    assert_bytes_equal(tc, exp_st9b, status, 2);

    /* GV-9c: 1B = 101 -> Invalid Parameter */
    const uint8_t gv9c[] = { 0x04, 0x65 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(gv9c, sizeof(gv9c), true, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_INVALID_PARAMETER, (int)result);

    /* GV-9d: 2B = -1 -> Invalid Parameter */
    const uint8_t gv9d[] = { 0x04, 0xFF, 0xFF };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(gv9d, sizeof(gv9d), true, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_INVALID_PARAMETER, (int)result);

    /* GV-9e: len = 1 -> Invalid Parameter */
    const uint8_t gv9e[] = { 0x04 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(gv9e, sizeof(gv9e), true, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_INVALID_PARAMETER, (int)result);

    /* GV-9f: len = 4 -> Invalid Parameter */
    const uint8_t gv9f[] = { 0x04, 0x32, 0x00, 0x00 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(gv9f, sizeof(gv9f), true, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_INVALID_PARAMETER, (int)result);
}

/* GV-10a..10e: Op 0x05 Target Power */
static void test_ctrl_pt_target_power_bounds(CuTest * tc)
{
    ble_ftms_cmd_t cmd;
    uint8_t req_op = 0u;
    uint8_t result = 0u;
    uint8_t status[BLE_FTMS_STATUS_MAX_LEN];

    /* GV-10a: 250 W */
    const uint8_t gv10a[] = { 0x05, 0xFA, 0x00 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(gv10a, sizeof(gv10a), true, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_SUCCESS, (int)result);
    CuAssertIntEquals(tc, 250, (int)cmd.params.target_power_watts);
    CuAssertIntEquals(tc, 3, (int)ble_ftms_encode_status_for_cmd(&cmd, status));
    const uint8_t exp_10a[3] = { 0x08, 0xFA, 0x00 };
    assert_bytes_equal(tc, exp_10a, status, 3);

    /* GV-10b: 0 W */
    const uint8_t gv10b[] = { 0x05, 0x00, 0x00 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(gv10b, sizeof(gv10b), true, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_SUCCESS, (int)result);
    CuAssertIntEquals(tc, 0, (int)cmd.params.target_power_watts);
    CuAssertIntEquals(tc, 3, (int)ble_ftms_encode_status_for_cmd(&cmd, status));
    const uint8_t exp_10b[3] = { 0x08, 0x00, 0x00 };
    assert_bytes_equal(tc, exp_10b, status, 3);

    /* GV-10c: 2000 W */
    const uint8_t gv10c[] = { 0x05, 0xD0, 0x07 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(gv10c, sizeof(gv10c), true, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_SUCCESS, (int)result);
    CuAssertIntEquals(tc, 2000, (int)cmd.params.target_power_watts);
    CuAssertIntEquals(tc, 3, (int)ble_ftms_encode_status_for_cmd(&cmd, status));
    const uint8_t exp_10c[3] = { 0x08, 0xD0, 0x07 };
    assert_bytes_equal(tc, exp_10c, status, 3);

    /* GV-10d: 2001 W -> Invalid Parameter */
    const uint8_t gv10d[] = { 0x05, 0xD1, 0x07 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(gv10d, sizeof(gv10d), true, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_INVALID_PARAMETER, (int)result);

    /* GV-10e: -1 W -> Invalid Parameter */
    const uint8_t gv10e[] = { 0x05, 0xFF, 0xFF };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(gv10e, sizeof(gv10e), true, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_INVALID_PARAMETER, (int)result);
}

/* GV-11a..11d: Op 0x08 Stop/Pause and Op 0x07 Start/Resume */
static void test_ctrl_pt_start_stop_pause(CuTest * tc)
{
    ble_ftms_cmd_t cmd;
    uint8_t req_op = 0u;
    uint8_t result = 0u;
    uint8_t status[BLE_FTMS_STATUS_MAX_LEN];

    /* GV-11a: Stop (0x08 0x01) */
    const uint8_t gv11a[] = { 0x08, 0x01 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(gv11a, sizeof(gv11a), true, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_SUCCESS, (int)result);
    CuAssertIntEquals(tc, BLE_FTMS_STOP_PAUSE_STOP, (int)cmd.params.stop_pause_param);
    CuAssertIntEquals(tc, 2, (int)ble_ftms_encode_status_for_cmd(&cmd, status));
    const uint8_t exp_11a[2] = { 0x02, 0x01 };
    assert_bytes_equal(tc, exp_11a, status, 2);

    /* GV-11b: Pause (0x08 0x02) */
    const uint8_t gv11b[] = { 0x08, 0x02 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(gv11b, sizeof(gv11b), true, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_SUCCESS, (int)result);
    CuAssertIntEquals(tc, BLE_FTMS_STOP_PAUSE_PAUSE, (int)cmd.params.stop_pause_param);
    CuAssertIntEquals(tc, 2, (int)ble_ftms_encode_status_for_cmd(&cmd, status));
    const uint8_t exp_11b[2] = { 0x02, 0x02 };
    assert_bytes_equal(tc, exp_11b, status, 2);

    /* GV-11c: Invalid Stop/Pause param (0x08 0x03) */
    const uint8_t gv11c[] = { 0x08, 0x03 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(gv11c, sizeof(gv11c), true, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_INVALID_PARAMETER, (int)result);

    /* GV-11d: Start/Resume (0x07) */
    const uint8_t gv11d[] = { 0x07 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(gv11d, sizeof(gv11d), true, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_SUCCESS, (int)result);
    CuAssertIntEquals(tc, 1, (int)ble_ftms_encode_status_for_cmd(&cmd, status));
    CuAssertIntEquals(tc, 0x04, (int)status[0]);

    /* Extra byte on Op 0x07 -> Invalid Parameter */
    const uint8_t bad_resume[] = { 0x07, 0x00 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(bad_resume, sizeof(bad_resume), true, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_INVALID_PARAMETER, (int)result);
}

/* GV-12a..12d: Op 0x11 Indoor Bike Simulation Parameters */
static void test_ctrl_pt_simulation_params(CuTest * tc)
{
    ble_ftms_cmd_t cmd;
    uint8_t req_op = 0u;
    uint8_t result = 0u;
    uint8_t status[BLE_FTMS_STATUS_MAX_LEN];

    /* GV-12a: +1.5 m/s, +5.50%, 0.004, 0.51 */
    const uint8_t gv12a[] = { 0x11, 0xDC, 0x05, 0x26, 0x02, 0x28, 0x33 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(gv12a, sizeof(gv12a), true, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_SUCCESS, (int)result);
    CuAssertDblEquals(tc, 1.5, cmd.params.sim.wind_speed_mps, 1e-5);
    CuAssertDblEquals(tc, 0.055, cmd.params.sim.grade, 1e-5);
    CuAssertDblEquals(tc, 0.004, cmd.params.sim.crr, 1e-6);
    CuAssertDblEquals(tc, 0.51, cmd.params.sim.cw, 1e-5);
    CuAssertIntEquals(tc, 7, (int)ble_ftms_encode_status_for_cmd(&cmd, status));
    const uint8_t exp_12a[7] = { 0x12, 0xDC, 0x05, 0x26, 0x02, 0x28, 0x33 };
    assert_bytes_equal(tc, exp_12a, status, 7);

    /* GV-12b: -2.0 m/s, -3.50%, 0.0035, 0.45 */
    const uint8_t gv12b[] = { 0x11, 0x30, 0xF8, 0xA2, 0xFE, 0x23, 0x2D };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(gv12b, sizeof(gv12b), true, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_SUCCESS, (int)result);
    CuAssertDblEquals(tc, -2.0, cmd.params.sim.wind_speed_mps, 1e-5);
    CuAssertDblEquals(tc, -0.035, cmd.params.sim.grade, 1e-5);
    CuAssertDblEquals(tc, 0.0035, cmd.params.sim.crr, 1e-6);
    CuAssertDblEquals(tc, 0.45, cmd.params.sim.cw, 1e-5);
    CuAssertIntEquals(tc, 7, (int)ble_ftms_encode_status_for_cmd(&cmd, status));
    const uint8_t exp_12b[7] = { 0x12, 0x30, 0xF8, 0xA2, 0xFE, 0x23, 0x2D };
    assert_bytes_equal(tc, exp_12b, status, 7);

    /* GV-12c: +200.01% (20001 = 0x4E21) -> Invalid Parameter */
    const uint8_t gv12c[] = { 0x11, 0x00, 0x00, 0x21, 0x4E, 0x28, 0x33 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(gv12c, sizeof(gv12c), true, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_INVALID_PARAMETER, (int)result);

    /* -200.01% (-20001 = 0xB1DF) -> Invalid Parameter */
    const uint8_t gv12_neg[] = { 0x11, 0x00, 0x00, 0xDF, 0xB1, 0x28, 0x33 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(gv12_neg, sizeof(gv12_neg), true, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_INVALID_PARAMETER, (int)result);

    /* GV-12d: Truncated 6-byte payload -> Invalid Parameter */
    const uint8_t gv12d[] = { 0x11, 0x00, 0x00, 0x00, 0x00, 0x28 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(gv12d, sizeof(gv12d), true, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_INVALID_PARAMETER, (int)result);
}

/* GV-13a..13e: Op 0x12 Wheel Circumference */
static void test_ctrl_pt_wheel_circumference(CuTest * tc)
{
    ble_ftms_cmd_t cmd;
    uint8_t req_op = 0u;
    uint8_t result = 0u;
    uint8_t status[BLE_FTMS_STATUS_MAX_LEN];

    /* GV-13a: 20960 -> 2096 mm */
    const uint8_t gv13a[] = { 0x12, 0xE0, 0x51 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(gv13a, sizeof(gv13a), true, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_SUCCESS, (int)result);
    CuAssertIntEquals(tc, 2096, (int)cmd.params.wheel.circumference_mm);
    CuAssertIntEquals(tc, 3, (int)ble_ftms_encode_status_for_cmd(&cmd, status));
    const uint8_t exp_13a[3] = { 0x13, 0xE0, 0x51 };
    assert_bytes_equal(tc, exp_13a, status, 3);

    /* GV-13b: 18009 -> 1800 mm (< 1801) -> Invalid Parameter */
    const uint8_t gv13b[] = { 0x12, 0x59, 0x46 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(gv13b, sizeof(gv13b), true, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_INVALID_PARAMETER, (int)result);

    /* GV-13c: 18010 -> 1801 mm (min valid) */
    const uint8_t gv13c[] = { 0x12, 0x5A, 0x46 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(gv13c, sizeof(gv13c), true, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_SUCCESS, (int)result);
    CuAssertIntEquals(tc, 1801, (int)cmd.params.wheel.circumference_mm);
    CuAssertIntEquals(tc, 3, (int)ble_ftms_encode_status_for_cmd(&cmd, status));
    const uint8_t exp_13c[3] = { 0x13, 0x5A, 0x46 };
    assert_bytes_equal(tc, exp_13c, status, 3);

    /* GV-13d: 25400 -> 2540 mm (max valid) */
    const uint8_t gv13d[] = { 0x12, 0x38, 0x63 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(gv13d, sizeof(gv13d), true, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_SUCCESS, (int)result);
    CuAssertIntEquals(tc, 2540, (int)cmd.params.wheel.circumference_mm);
    CuAssertIntEquals(tc, 3, (int)ble_ftms_encode_status_for_cmd(&cmd, status));
    const uint8_t exp_13d[3] = { 0x13, 0x38, 0x63 };
    assert_bytes_equal(tc, exp_13d, status, 3);

    /* GV-13e: 25410 -> 2541 mm (> 2540) -> Invalid Parameter */
    const uint8_t gv13e[] = { 0x12, 0x42, 0x63 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(gv13e, sizeof(gv13e), true, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_INVALID_PARAMETER, (int)result);
}

/* GV-15a/b: Unsupported opcodes (e.g. 0x99) & len==0 silent ignore */
static void test_ctrl_pt_unsupported_and_empty(CuTest * tc)
{
    ble_ftms_cmd_t cmd;
    uint8_t req_op = 0u;
    uint8_t result = 0u;
    uint8_t rsp[BLE_FTMS_CTRL_RSP_LEN];

    /* GV-15a: Unknown op 0x99 rejected with 0x02 regardless of has_control */
    const uint8_t unknown[]   = { 0x99 };

    for (int ctrl = 0; ctrl <= 1; ctrl++)
    {
        CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(unknown, sizeof(unknown), ctrl != 0, false, &cmd, &req_op, &result));
        CuAssertIntEquals(tc, BLE_FTMS_RSP_OP_CODE_NOT_SUPPORTED, (int)result);
        ble_ftms_encode_ctrl_rsp(req_op, result, rsp);
        const uint8_t exp_99[3] = { 0x80, 0x99, 0x02 };
        assert_bytes_equal(tc, exp_99, rsp, 3);
    }

    /* GV-15b: len == 0 returns false (silent ignore) */
    CuAssertTrue(tc, !ble_ftms_decode_ctrl_pt(unknown, 0u, true, false, &cmd, &req_op, &result));
    CuAssertTrue(tc, !ble_ftms_decode_ctrl_pt(NULL, 1u, true, false, &cmd, &req_op, &result));
}

/* Phase 10C: Op 0x13 Spin Down Control (Start 7B response, Ignore during cal, errors) */
static void test_ctrl_pt_spin_down(CuTest * tc)
{
    ble_ftms_cmd_t cmd;
    uint8_t req_op = 0u;
    uint8_t result = 0u;
    uint8_t rsp[BLE_FTMS_CTRL_RSP_MAX_LEN];
    uint8_t status[BLE_FTMS_STATUS_MAX_LEN];

    /* Verify integer target speed window derived from 11180 +/- 500 mm/s */
    CuAssertIntEquals(tc, 3845, (int)BLE_FTMS_SPIN_DOWN_SPEED_LOW_001KMH);
    CuAssertIntEquals(tc, 4205, (int)BLE_FTMS_SPIN_DOWN_SPEED_HIGH_001KMH);

    /* Start (0x13 0x01) when idle & controlled -> 7 B indication with 3845..4205 */
    const uint8_t start_cmd[] = { 0x13, 0x01 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(start_cmd, sizeof(start_cmd), true, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_OP_SPIN_DOWN_CONTROL, (int)req_op);
    CuAssertIntEquals(tc, BLE_FTMS_RSP_SUCCESS, (int)result);
    CuAssertIntEquals(tc, BLE_FTMS_SPIN_DOWN_START, (int)cmd.params.spin_down_param);
    CuAssertIntEquals(tc, 7, (int)ble_ftms_encode_ctrl_rsp_for_cmd(req_op, result, &cmd, rsp));
    const uint8_t exp_start[7] = { 0x80, 0x13, 0x01, 0x05, 0x0F, 0x6D, 0x10 };
    assert_bytes_equal(tc, exp_start, rsp, 7);
    /* Status is edge-triggered from calibration state, NOT immediate via status_for_cmd */
    CuAssertIntEquals(tc, 0, (int)ble_ftms_encode_status_for_cmd(&cmd, status));

    /* Start without control -> 0x05 (3 B) */
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(start_cmd, sizeof(start_cmd), false, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_CONTROL_NOT_PERMITTED, (int)result);
    CuAssertIntEquals(tc, 3, (int)ble_ftms_encode_ctrl_rsp_for_cmd(req_op, result, &cmd, rsp));
    const uint8_t exp_unauth[3] = { 0x80, 0x13, 0x05 };
    assert_bytes_equal(tc, exp_unauth, rsp, 3);

    /* Start while already calibrating -> 0x04 (3 B) */
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(start_cmd, sizeof(start_cmd), true, true, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_OPERATION_FAILED, (int)result);
    CuAssertIntEquals(tc, 3, (int)ble_ftms_encode_ctrl_rsp_for_cmd(req_op, result, &cmd, rsp));
    const uint8_t exp_busy[3] = { 0x80, 0x13, 0x04 };
    assert_bytes_equal(tc, exp_busy, rsp, 3);

    /* Ignore (0x13 0x02) allowed while calibrating (incl. ANT+-initiated) -> 0x01 (3 B) */
    const uint8_t ignore_cmd[] = { 0x13, 0x02 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(ignore_cmd, sizeof(ignore_cmd), true, true, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_SUCCESS, (int)result);
    CuAssertIntEquals(tc, BLE_FTMS_SPIN_DOWN_IGNORE, (int)cmd.params.spin_down_param);
    CuAssertIntEquals(tc, 3, (int)ble_ftms_encode_ctrl_rsp_for_cmd(req_op, result, &cmd, rsp));
    const uint8_t exp_ignore[3] = { 0x80, 0x13, 0x01 };
    assert_bytes_equal(tc, exp_ignore, rsp, 3);

    /* Ignore idle & controlled -> 0x01 (3 B); without control -> 0x05 */
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(ignore_cmd, sizeof(ignore_cmd), true, false, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_SUCCESS, (int)result);
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(ignore_cmd, sizeof(ignore_cmd), false, true, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_CONTROL_NOT_PERMITTED, (int)result);

    /* Invalid lengths & params -> 0x03 (precedes cal_active guard) */
    const uint8_t bad_short[] = { 0x13 };
    const uint8_t bad_long[]  = { 0x13, 0x01, 0x00 };
    const uint8_t bad_zero[]  = { 0x13, 0x00 };
    const uint8_t bad_three[] = { 0x13, 0x03 };
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(bad_short, sizeof(bad_short), true, true, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_INVALID_PARAMETER, (int)result);
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(bad_long, sizeof(bad_long), true, true, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_INVALID_PARAMETER, (int)result);
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(bad_zero, sizeof(bad_zero), true, true, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_INVALID_PARAMETER, (int)result);
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(bad_three, sizeof(bad_three), true, true, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_INVALID_PARAMETER, (int)result);
}

/* Phase 10C: Op 0x14 Spin Down Status encoding and edge-triggered transition tracking */
static void test_spindown_status_and_transitions(CuTest * tc)
{
    uint8_t out[BLE_FTMS_STATUS_MAX_LEN];
    const uint8_t exp_req[2]  = { 0x14, 0x01 };
    const uint8_t exp_ok[2]   = { 0x14, 0x02 };
    const uint8_t exp_err[2]  = { 0x14, 0x03 };
    const uint8_t exp_stop[2] = { 0x14, 0x04 };

    CuAssertIntEquals(tc, 2, (int)ble_ftms_encode_status_spindown(BLE_FTMS_SPIN_DOWN_STATUS_REQUESTED, out));
    assert_bytes_equal(tc, exp_req, out, 2);
    CuAssertIntEquals(tc, 2, (int)ble_ftms_encode_status_spindown(BLE_FTMS_SPIN_DOWN_STATUS_SUCCESS, out));
    assert_bytes_equal(tc, exp_ok, out, 2);
    CuAssertIntEquals(tc, 2, (int)ble_ftms_encode_status_spindown(BLE_FTMS_SPIN_DOWN_STATUS_ERROR, out));
    assert_bytes_equal(tc, exp_err, out, 2);
    CuAssertIntEquals(tc, 2, (int)ble_ftms_encode_status_spindown(BLE_FTMS_SPIN_DOWN_STATUS_STOP_PEDALING, out));
    assert_bytes_equal(tc, exp_stop, out, 2);

    uint8_t prev = BLE_FTMS_CAL_STAGE_IDLE;
    bool term_sent = false;

    /* Normal full cycle: IDLE -> REQUESTED -> REQUESTED (no dup) -> STOP_PEDALING -> RESPONDING(ok) -> IDLE */
    CuAssertIntEquals(tc, 0, (int)ble_ftms_spindown_transition(&prev, &term_sent, BLE_FTMS_CAL_STAGE_IDLE, false));
    CuAssertIntEquals(tc, BLE_FTMS_SPIN_DOWN_STATUS_REQUESTED,
                      (int)ble_ftms_spindown_transition(&prev, &term_sent, BLE_FTMS_CAL_STAGE_REQUESTED, false));
    CuAssertIntEquals(tc, 0,
                      (int)ble_ftms_spindown_transition(&prev, &term_sent, BLE_FTMS_CAL_STAGE_REQUESTED, false));
    CuAssertIntEquals(tc, BLE_FTMS_SPIN_DOWN_STATUS_STOP_PEDALING,
                      (int)ble_ftms_spindown_transition(&prev, &term_sent, BLE_FTMS_CAL_STAGE_STOP_PEDALING, false));
    CuAssertIntEquals(tc, 0,
                      (int)ble_ftms_spindown_transition(&prev, &term_sent, BLE_FTMS_CAL_STAGE_STOP_PEDALING, false));
    CuAssertIntEquals(tc, BLE_FTMS_SPIN_DOWN_STATUS_SUCCESS,
                      (int)ble_ftms_spindown_transition(&prev, &term_sent, BLE_FTMS_CAL_STAGE_RESPONDING, true));
    /* Repeated responding ticks must NOT duplicate 0x02 */
    CuAssertIntEquals(tc, 0,
                      (int)ble_ftms_spindown_transition(&prev, &term_sent, BLE_FTMS_CAL_STAGE_RESPONDING, true));
    CuAssertIntEquals(tc, 0,
                      (int)ble_ftms_spindown_transition(&prev, &term_sent, BLE_FTMS_CAL_STAGE_IDLE, false));

    /* Abort/failure path: REQUESTED -> RESPONDING(fail) -> IDLE */
    CuAssertIntEquals(tc, BLE_FTMS_SPIN_DOWN_STATUS_REQUESTED,
                      (int)ble_ftms_spindown_transition(&prev, &term_sent, BLE_FTMS_CAL_STAGE_REQUESTED, false));
    CuAssertIntEquals(tc, BLE_FTMS_SPIN_DOWN_STATUS_ERROR,
                      (int)ble_ftms_spindown_transition(&prev, &term_sent, BLE_FTMS_CAL_STAGE_RESPONDING, false));
    CuAssertIntEquals(tc, 0,
                      (int)ble_ftms_spindown_transition(&prev, &term_sent, BLE_FTMS_CAL_STAGE_RESPONDING, false));
    CuAssertIntEquals(tc, 0,
                      (int)ble_ftms_spindown_transition(&prev, &term_sent, BLE_FTMS_CAL_STAGE_IDLE, false));

    /* Direct IDLE -> RESPONDING(fail) (zero-offset reject) */
    CuAssertIntEquals(tc, BLE_FTMS_SPIN_DOWN_STATUS_ERROR,
                      (int)ble_ftms_spindown_transition(&prev, &term_sent, BLE_FTMS_CAL_STAGE_RESPONDING, false));
    CuAssertIntEquals(tc, 0,
                      (int)ble_ftms_spindown_transition(&prev, &term_sent, BLE_FTMS_CAL_STAGE_IDLE, false));

    /* Direct active -> IDLE without RESPONDING must emit ERROR (0x03) */
    CuAssertIntEquals(tc, BLE_FTMS_SPIN_DOWN_STATUS_REQUESTED,
                      (int)ble_ftms_spindown_transition(&prev, &term_sent, BLE_FTMS_CAL_STAGE_REQUESTED, false));
    CuAssertIntEquals(tc, BLE_FTMS_SPIN_DOWN_STATUS_ERROR,
                      (int)ble_ftms_spindown_transition(&prev, &term_sent, BLE_FTMS_CAL_STAGE_IDLE, false));
    CuAssertIntEquals(tc, 0,
                      (int)ble_ftms_spindown_transition(&prev, &term_sent, BLE_FTMS_CAL_STAGE_IDLE, false));
}

/* GV-16: Calibration-active guard precedence */
static void test_ctrl_pt_calibration_guard(CuTest * tc)
{
    ble_ftms_cmd_t cmd;
    uint8_t req_op = 0u;
    uint8_t result = 0u;

    const uint8_t pwr_ok[]  = { 0x05, 0xFA, 0x00 };
    const uint8_t res_ok[]  = { 0x04, 0x32 };
    const uint8_t rst_ok[]  = { 0x01 };
    const uint8_t pwr_bad[] = { 0x05, 0xFF, 0xFF };
    const uint8_t req_ctl[] = { 0x00 };

    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(pwr_ok, sizeof(pwr_ok), true, true, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_OPERATION_FAILED, (int)result);

    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(res_ok, sizeof(res_ok), true, true, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_OPERATION_FAILED, (int)result);

    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(rst_ok, sizeof(rst_ok), true, true, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_OPERATION_FAILED, (int)result);

    /* Param check precedes calibration guard */
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(pwr_bad, sizeof(pwr_bad), true, true, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_INVALID_PARAMETER, (int)result);

    /* Request Control (0x00) still allowed during calibration */
    CuAssertTrue(tc, ble_ftms_decode_ctrl_pt(req_ctl, sizeof(req_ctl), true, true, &cmd, &req_op, &result));
    CuAssertIntEquals(tc, BLE_FTMS_RSP_SUCCESS, (int)result);
}

/* GV-17: 1-deep variable-length (3 B / 7 B) indication queue pacing, coalescing, stash, and reset */
static void test_ind_queue_pacing_and_reset(CuTest * tc)
{
    ble_ftms_ind_queue_t q;
    uint8_t rsp[BLE_FTMS_CTRL_RSP_MAX_LEN];
    uint8_t rsp_len = 0u;
    const uint8_t in_1[3] = { 0x80, 0x00, 0x01 };
    const uint8_t in_2[3] = { 0x80, 0x05, 0x01 };
    const uint8_t in_3[7] = { 0x80, 0x13, 0x01, 0x05, 0x0F, 0x6D, 0x10 };

    CuAssertIntEquals(tc, 10, (int)sizeof(ble_ftms_ind_queue_t));

    ble_ftms_ind_queue_reset(&q);
    CuAssertTrue(tc, !q.ind_pending);
    CuAssertTrue(tc, !q.has_queued);
    CuAssertIntEquals(tc, 0, (int)q.queued_len);

    /* Push 80 00 01 (3 B) when idle -> TX immediately */
    CuAssertTrue(tc, ble_ftms_ind_queue_prepare(&q, in_1, sizeof(in_1), rsp, &rsp_len));
    CuAssertIntEquals(tc, 3, (int)rsp_len);
    assert_bytes_equal(tc, in_1, rsp, 3);
    ble_ftms_ind_queue_mark_sent(&q);
    CuAssertTrue(tc, q.ind_pending);

    /* Push 80 05 01 (3 B) when busy -> queued */
    CuAssertTrue(tc, !ble_ftms_ind_queue_prepare(&q, in_2, sizeof(in_2), rsp, &rsp_len));
    CuAssertTrue(tc, q.has_queued);
    CuAssertIntEquals(tc, 3, (int)q.queued_len);

    /* Push 7 B spin-down response when busy -> coalesced into 1-deep slot */
    CuAssertTrue(tc, !ble_ftms_ind_queue_prepare(&q, in_3, sizeof(in_3), rsp, &rsp_len));
    CuAssertTrue(tc, q.has_queued);
    CuAssertIntEquals(tc, 7, (int)q.queued_len);

    /* HVC #1 -> pops coalesced 7 B spin-down response */
    CuAssertTrue(tc, ble_ftms_ind_queue_on_hvc(&q, rsp, &rsp_len));
    CuAssertIntEquals(tc, 7, (int)rsp_len);
    assert_bytes_equal(tc, in_3, rsp, 7);
    CuAssertTrue(tc, !q.ind_pending);
    CuAssertTrue(tc, !q.has_queued);
    CuAssertIntEquals(tc, 0, (int)q.queued_len);
    ble_ftms_ind_queue_mark_sent(&q);

    /* HVC #2 -> idle */
    CuAssertTrue(tc, !ble_ftms_ind_queue_on_hvc(&q, rsp, &rsp_len));
    CuAssertTrue(tc, !q.ind_pending);
    CuAssertTrue(tc, !q.has_queued);

    /* Stash path on NRF_ERROR_BUSY (7 B) -> flushed on next HVC */
    ble_ftms_ind_queue_stash(&q, in_3, sizeof(in_3));
    CuAssertTrue(tc, q.ind_pending);
    CuAssertTrue(tc, q.has_queued);
    CuAssertIntEquals(tc, 7, (int)q.queued_len);
    CuAssertTrue(tc, ble_ftms_ind_queue_on_hvc(&q, rsp, &rsp_len));
    CuAssertIntEquals(tc, 7, (int)rsp_len);
    assert_bytes_equal(tc, in_3, rsp, 7);

    /* Stash 3 B over previous slot -> length shrinks back to 3 B */
    ble_ftms_ind_queue_stash(&q, in_2, sizeof(in_2));
    CuAssertTrue(tc, ble_ftms_ind_queue_on_hvc(&q, rsp, &rsp_len));
    CuAssertIntEquals(tc, 3, (int)rsp_len);
    assert_bytes_equal(tc, in_2, rsp, 3);

    /* Invalid lengths (0, >7) rejected cleanly */
    CuAssertTrue(tc, !ble_ftms_ind_queue_prepare(&q, in_3, 0u, rsp, &rsp_len));
    CuAssertTrue(tc, !ble_ftms_ind_queue_prepare(&q, in_3, 8u, rsp, &rsp_len));

    /* reset() clears all state */
    ble_ftms_ind_queue_stash(&q, in_3, sizeof(in_3));
    ble_ftms_ind_queue_reset(&q);
    CuAssertTrue(tc, !q.ind_pending);
    CuAssertTrue(tc, !q.has_queued);
    CuAssertIntEquals(tc, 0, (int)q.queued_len);
}

/* GV-18: Verify exact advdata (30/31 B) and scanrsp (8 B release / 26 B NUS) wire layout */
static void test_adv_and_scanrsp_byte_budget(CuTest * tc)
{
    const char * name = "E-Motion";
    const size_t name_len = strlen(name);
    CuAssertIntEquals(tc, 8, (int)name_len);
    CuAssertTrue(tc, name_len <= 9u);

    /* Exact advdata byte sequence per SDK 7.2 adv_data_encode() order */
    const uint8_t adv_bytes[] = {
        /* Complete Local Name (10 B) */
        0x09, 0x09, 'E', '-', 'M', 'o', 't', 'i', 'o', 'n',
        /* Appearance 0x0484 (4 B) */
        0x03, 0x19, 0x84, 0x04,
        /* Flags (3 B) */
        0x02, 0x01, 0x06,
        /* Incomplete 16-bit UUIDs: CPS 0x1818, FTMS 0x1826 (6 B) */
        0x05, 0x02, 0x18, 0x18, 0x26, 0x18,
        /* Service Data 0x16: FTMS 0x1826, Avail=0x01, Indoor Bike=0x0020 (7 B) */
        0x06, 0x16, 0x26, 0x18,
        BLE_FTMS_ADV_FLAG_AVAILABLE,
        BLE_FTMS_ADV_TYPE_INDOOR_BIKE_LSB,
        BLE_FTMS_ADV_TYPE_INDOOR_BIKE_MSB
    };
    CuAssertIntEquals(tc, 30, (int)sizeof(adv_bytes));
    CuAssertTrue(tc, sizeof(adv_bytes) <= 31u);

    /* Release scanrsp: Complete 16-bit UUIDs (0x1818, 0x1826, 0x180A) = 8 B */
    const uint8_t scanrsp_release[] = {
        0x07, 0x03, 0x18, 0x18, 0x26, 0x18, 0x0A, 0x18
    };
    CuAssertIntEquals(tc, 8, (int)sizeof(scanrsp_release));
    /* With 128-bit NUS UUID (+18 B) = 26 B <= 31 B */
    CuAssertTrue(tc, (sizeof(scanrsp_release) + 18u) <= 31u);
}

/* GV-19a/b/c & status encoders: symmetric negative rounding, clamping, NaN, simple status */
static void test_encode_status_payloads(CuTest * tc)
{
    uint8_t out[BLE_FTMS_STATUS_MAX_LEN];

    /* GV-19a: (-2.0f, -0.035f, 0.0035f, 0.45f) */
    const uint8_t exp_19a[7] = { 0x12, 0x30, 0xF8, 0xA2, 0xFE, 0x23, 0x2D };
    CuAssertIntEquals(tc, 7, (int)ble_ftms_encode_status_sim(-2.0f, -0.035f, 0.0035f, 0.45f, out));
    assert_bytes_equal(tc, exp_19a, out, 7);

    /* GV-19b: Clamps (50.0f, -5.0f, 1.0f, -0.5f) */
    const uint8_t exp_19b[7] = { 0x12, 0xFF, 0x7F, 0x00, 0x80, 0xFF, 0x00 };
    CuAssertIntEquals(tc, 7, (int)ble_ftms_encode_status_sim(50.0f, -5.0f, 1.0f, -0.5f, out));
    assert_bytes_equal(tc, exp_19b, out, 7);

    /* GV-19c: NaN -> all zeroes */
    const uint8_t exp_19c[7] = { 0x12, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00 };
    CuAssertIntEquals(tc, 7, (int)ble_ftms_encode_status_sim(NAN, NAN, NAN, NAN, out));
    assert_bytes_equal(tc, exp_19c, out, 7);

    /* Resistance status clamp > 100 -> 100 */
    const uint8_t exp_res_clamp[2] = { 0x07, 0x64 };
    CuAssertIntEquals(tc, 2, (int)ble_ftms_encode_status_resistance(150u, out));
    assert_bytes_equal(tc, exp_res_clamp, out, 2);

    /* Control Permission Lost (0xFF) simple status */
    CuAssertIntEquals(tc, 1, (int)ble_ftms_encode_status_simple(BLE_FTMS_STATUS_CONTROL_LOST, out));
    CuAssertIntEquals(tc, 0xFF, (int)out[0]);
}

/* ------------------------------------------------------------------------- */
/* Host stubs & unit tests for ble_ftms.c GATTS service logic (Phase 18)     */
/* ------------------------------------------------------------------------- */

static uint16_t s_next_handle = 10u;

typedef struct
{
    uint16_t handle;
    uint8_t  type;
    uint8_t  len;
    uint8_t  data[16];
} ftms_hvx_record_t;

static ftms_hvx_record_t s_hvx_log[16];
static uint32_t          s_hvx_count = 0u;
static ble_ftms_cmd_t    s_last_cmd;
static uint32_t          s_cmd_count = 0u;
static bool              s_cal_active = false;
static bool              s_paused = false;

uint32_t sd_ble_gatts_service_add(uint8_t type, ble_uuid_t const * const p_uuid, uint16_t * const p_handle)
{
    (void)type;
    (void)p_uuid;
    *p_handle = s_next_handle++;
    return NRF_SUCCESS;
}

uint32_t sd_ble_gatts_characteristic_add(uint16_t service_handle,
                                         ble_gatts_char_md_t const * const p_char_md,
                                         ble_gatts_attr_t const * const p_attr_char_value,
                                         ble_gatts_char_handles_t * const p_handles)
{
    (void)service_handle;
    (void)p_char_md;
    (void)p_attr_char_value;
    memset(p_handles, 0, sizeof(*p_handles));
    p_handles->value_handle = s_next_handle++;
    p_handles->cccd_handle  = s_next_handle++;
    return NRF_SUCCESS;
}

uint32_t sd_ble_gatts_hvx(uint16_t conn_handle, ble_gatts_hvx_params_t const * const p_hvx_params)
{
    (void)conn_handle;
    if (s_hvx_count < (sizeof(s_hvx_log) / sizeof(s_hvx_log[0])))
    {
        ftms_hvx_record_t * r = &s_hvx_log[s_hvx_count];
        r->handle = p_hvx_params->handle;
        r->type   = p_hvx_params->type;
        r->len    = (p_hvx_params->p_len != NULL) ? (uint8_t)(*p_hvx_params->p_len) : 0u;
        if (r->len > sizeof(r->data))
        {
            r->len = (uint8_t)sizeof(r->data);
        }
        if (p_hvx_params->p_data != NULL && r->len > 0u)
        {
            memcpy(r->data, p_hvx_params->p_data, r->len);
        }
    }
    s_hvx_count++;
    return NRF_SUCCESS;
}

uint32_t sd_ble_gatts_sys_attr_set(uint16_t conn_handle, uint8_t const * const p_sys_attr_data, uint16_t len)
{
    (void)conn_handle;
    (void)p_sys_attr_data;
    (void)len;
    return NRF_SUCCESS;
}

static void stub_ftms_evt_handler(const ble_ftms_cmd_t * p_cmd)
{
    s_last_cmd = *p_cmd;
    s_cmd_count++;
}

static bool stub_ftms_cal_active(void)
{
    return s_cal_active;
}

static bool stub_ftms_is_paused(void)
{
    return s_paused;
}

static void ftms_send_write(ble_ftms_t * p_ftms, uint16_t handle, const uint8_t * data, uint16_t len)
{
    uint8_t buf[sizeof(ble_evt_t) + 32];
    memset(buf, 0, sizeof(buf));
    ble_evt_t * p_evt = (ble_evt_t *)buf;
    p_evt->header.evt_id = BLE_GATTS_EVT_WRITE;
    p_evt->evt.gatts_evt.params.write.handle = handle;
    p_evt->evt.gatts_evt.params.write.len    = len;
    if (len > 0u)
    {
        memcpy(p_evt->evt.gatts_evt.params.write.data, data, len);
    }
    ble_ftms_on_ble_evt(p_ftms, p_evt);
}

static void ftms_send_hvc(ble_ftms_t * p_ftms)
{
    ble_evt_t evt;
    memset(&evt, 0, sizeof(evt));
    evt.header.evt_id = BLE_GATTS_EVT_HVC;
    evt.evt.gatts_evt.params.hvc.handle = p_ftms->ctrl_pt_handles.value_handle;
    ble_ftms_on_ble_evt(p_ftms, &evt);
}

static void ftms_setup_connected(ble_ftms_t * p_ftms)
{
    s_next_handle = 10u;
    s_hvx_count   = 0u;
    s_cmd_count   = 0u;
    s_cal_active  = false;
    s_paused      = false;
    memset(s_hvx_log, 0, sizeof(s_hvx_log));
    memset(&s_last_cmd, 0, sizeof(s_last_cmd));

    ble_ftms_init_t init;
    memset(&init, 0, sizeof(init));
    init.evt_handler           = stub_ftms_evt_handler;
    init.is_calibration_active = stub_ftms_cal_active;
    init.is_paused             = stub_ftms_is_paused;
    (void)ble_ftms_init(p_ftms, &init);

    ble_evt_t conn_evt;
    memset(&conn_evt, 0, sizeof(conn_evt));
    conn_evt.header.evt_id = BLE_GAP_EVT_CONNECTED;
    conn_evt.evt.gap_evt.conn_handle = 1u;
    ble_ftms_on_ble_evt(p_ftms, &conn_evt);

    /* Enable Control Point indications and Status notifications */
    const uint8_t cccd_ind[2] = { 0x02, 0x00 };
    const uint8_t cccd_ntf[2] = { 0x01, 0x00 };
    ftms_send_write(p_ftms, p_ftms->ctrl_pt_handles.cccd_handle, cccd_ind, 2u);
    ftms_send_write(p_ftms, p_ftms->status_handles.cccd_handle, cccd_ntf, 2u);

    /* Request Control (0x00) and confirm HVC */
    const uint8_t req_ctrl[1] = { BLE_FTMS_OP_REQUEST_CONTROL };
    ftms_send_write(p_ftms, p_ftms->ctrl_pt_handles.value_handle, req_ctrl, 1u);
    ftms_send_hvc(p_ftms);

    /* Reset capture counters after setup */
    s_hvx_count = 0u;
    s_cmd_count = 0u;
}

/* Phase 18: Paused lockout drops 0x04/0x05/0x11 with RSP_SUCCESS & NO 0x2ADA,
 * while still allowing 0x07, 0x08, 0x01, 0x13 and unpaused operation. */
static void test_ftms_service_paused_lockout_and_allowed_ops(CuTest * tc)
{
    ble_ftms_t ftms;
    ftms_setup_connected(&ftms);
    s_paused = true;

    /* 1. Op 0x04 Set Target Resistance while paused -> RSP_SUCCESS, NO evt_handler, NO 0x2ADA */
    const uint8_t cmd_res[] = { BLE_FTMS_OP_SET_TARGET_RESISTANCE, 50u };
    ftms_send_write(&ftms, ftms.ctrl_pt_handles.value_handle, cmd_res, sizeof(cmd_res));
    CuAssertIntEquals(tc, 0, (int)s_cmd_count);
    CuAssertIntEquals(tc, 1, (int)s_hvx_count);
    CuAssertIntEquals(tc, (int)ftms.ctrl_pt_handles.value_handle, (int)s_hvx_log[0].handle);
    CuAssertIntEquals(tc, BLE_GATT_HVX_INDICATION, (int)s_hvx_log[0].type);
    const uint8_t exp_res_ind[3] = { 0x80, 0x04, BLE_FTMS_RSP_SUCCESS };
    assert_bytes_equal(tc, exp_res_ind, s_hvx_log[0].data, 3u);
    ftms_send_hvc(&ftms);

    /* 2. Op 0x05 Set Target Power while paused -> RSP_SUCCESS, NO evt_handler, NO 0x2ADA */
    s_hvx_count = 0u;
    const uint8_t cmd_pwr[] = { BLE_FTMS_OP_SET_TARGET_POWER, 0xFA, 0x00 };
    ftms_send_write(&ftms, ftms.ctrl_pt_handles.value_handle, cmd_pwr, sizeof(cmd_pwr));
    CuAssertIntEquals(tc, 0, (int)s_cmd_count);
    CuAssertIntEquals(tc, 1, (int)s_hvx_count);
    CuAssertIntEquals(tc, (int)ftms.ctrl_pt_handles.value_handle, (int)s_hvx_log[0].handle);
    const uint8_t exp_pwr_ind[3] = { 0x80, 0x05, BLE_FTMS_RSP_SUCCESS };
    assert_bytes_equal(tc, exp_pwr_ind, s_hvx_log[0].data, 3u);
    ftms_send_hvc(&ftms);

    /* 3. Op 0x11 Indoor Bike Sim while paused -> RSP_SUCCESS, NO evt_handler, NO 0x2ADA */
    s_hvx_count = 0u;
    const uint8_t cmd_sim[] = { BLE_FTMS_OP_SET_INDOOR_BIKE_SIM, 0x00, 0x00, 0xF4, 0x01, 0x28, 0x33 };
    ftms_send_write(&ftms, ftms.ctrl_pt_handles.value_handle, cmd_sim, sizeof(cmd_sim));
    CuAssertIntEquals(tc, 0, (int)s_cmd_count);
    CuAssertIntEquals(tc, 1, (int)s_hvx_count);
    CuAssertIntEquals(tc, (int)ftms.ctrl_pt_handles.value_handle, (int)s_hvx_log[0].handle);
    const uint8_t exp_sim_ind[3] = { 0x80, 0x11, BLE_FTMS_RSP_SUCCESS };
    assert_bytes_equal(tc, exp_sim_ind, s_hvx_log[0].data, 3u);
    ftms_send_hvc(&ftms);

    /* 4. Op 0x07 Start/Resume while paused -> ALLOWED (evt_handler + indication + 0x2ADA [0x04]) */
    s_hvx_count = 0u;
    const uint8_t cmd_resume[] = { BLE_FTMS_OP_START_OR_RESUME };
    ftms_send_write(&ftms, ftms.ctrl_pt_handles.value_handle, cmd_resume, sizeof(cmd_resume));
    CuAssertIntEquals(tc, 1, (int)s_cmd_count);
    CuAssertIntEquals(tc, BLE_FTMS_OP_START_OR_RESUME, (int)s_last_cmd.op_code);
    CuAssertIntEquals(tc, 2, (int)s_hvx_count);
    CuAssertIntEquals(tc, (int)ftms.status_handles.value_handle, (int)s_hvx_log[1].handle);
    CuAssertIntEquals(tc, BLE_FTMS_STATUS_STARTED_OR_RESUMED, (int)s_hvx_log[1].data[0]);
    ftms_send_hvc(&ftms);

    /* 5. Op 0x08 Stop/Pause while paused -> ALLOWED (evt_handler + indication + 0x2ADA [0x02, 0x01]) */
    s_hvx_count = 0u;
    s_cmd_count = 0u;
    const uint8_t cmd_stop[] = { BLE_FTMS_OP_STOP_OR_PAUSE, BLE_FTMS_STOP_PAUSE_STOP };
    ftms_send_write(&ftms, ftms.ctrl_pt_handles.value_handle, cmd_stop, sizeof(cmd_stop));
    CuAssertIntEquals(tc, 1, (int)s_cmd_count);
    CuAssertIntEquals(tc, BLE_FTMS_OP_STOP_OR_PAUSE, (int)s_last_cmd.op_code);
    CuAssertIntEquals(tc, 2, (int)s_hvx_count);
    CuAssertIntEquals(tc, BLE_FTMS_STATUS_STOPPED_OR_PAUSED, (int)s_hvx_log[1].data[0]);
    CuAssertIntEquals(tc, BLE_FTMS_STOP_PAUSE_STOP, (int)s_hvx_log[1].data[1]);
    ftms_send_hvc(&ftms);

    /* 6. Op 0x13 Spin Down Start while paused -> ALLOWED (evt_handler + 7B indication) */
    s_hvx_count = 0u;
    s_cmd_count = 0u;
    const uint8_t cmd_cal[] = { BLE_FTMS_OP_SPIN_DOWN_CONTROL, BLE_FTMS_SPIN_DOWN_START };
    ftms_send_write(&ftms, ftms.ctrl_pt_handles.value_handle, cmd_cal, sizeof(cmd_cal));
    CuAssertIntEquals(tc, 1, (int)s_cmd_count);
    CuAssertIntEquals(tc, BLE_FTMS_OP_SPIN_DOWN_CONTROL, (int)s_last_cmd.op_code);
    CuAssertIntEquals(tc, 1, (int)s_hvx_count);
    CuAssertIntEquals(tc, 7, (int)s_hvx_log[0].len);
    ftms_send_hvc(&ftms);

    /* 7. Op 0x01 Reset while paused -> ALLOWED and clears has_control */
    s_hvx_count = 0u;
    s_cmd_count = 0u;
    const uint8_t cmd_reset[] = { BLE_FTMS_OP_RESET };
    ftms_send_write(&ftms, ftms.ctrl_pt_handles.value_handle, cmd_reset, sizeof(cmd_reset));
    CuAssertIntEquals(tc, 1, (int)s_cmd_count);
    CuAssertIntEquals(tc, BLE_FTMS_OP_RESET, (int)s_last_cmd.op_code);
    CuAssertTrue(tc, !ftms.has_control);
    CuAssertIntEquals(tc, 2, (int)s_hvx_count);
    CuAssertIntEquals(tc, BLE_FTMS_STATUS_RESET, (int)s_hvx_log[1].data[0]);
    ftms_send_hvc(&ftms);

    /* 8. After Reset, subsequent command without Request Control -> CONTROL_NOT_PERMITTED (0x05) */
    s_hvx_count = 0u;
    s_cmd_count = 0u;
    s_paused = false;
    ftms_send_write(&ftms, ftms.ctrl_pt_handles.value_handle, cmd_pwr, sizeof(cmd_pwr));
    CuAssertIntEquals(tc, 0, (int)s_cmd_count);
    CuAssertIntEquals(tc, 1, (int)s_hvx_count);
    const uint8_t exp_no_ctrl[3] = { 0x80, 0x05, BLE_FTMS_RSP_CONTROL_NOT_PERMITTED };
    assert_bytes_equal(tc, exp_no_ctrl, s_hvx_log[0].data, 3u);
    ftms_send_hvc(&ftms);

    /* 9. Re-acquiring control while unpaused -> 0x05 delivers evt_handler + 0x2ADA normally */
    const uint8_t req_ctrl[1] = { BLE_FTMS_OP_REQUEST_CONTROL };
    ftms_send_write(&ftms, ftms.ctrl_pt_handles.value_handle, req_ctrl, 1u);
    ftms_send_hvc(&ftms);
    CuAssertTrue(tc, ftms.has_control);

    s_hvx_count = 0u;
    s_cmd_count = 0u;
    ftms_send_write(&ftms, ftms.ctrl_pt_handles.value_handle, cmd_pwr, sizeof(cmd_pwr));
    CuAssertIntEquals(tc, 1, (int)s_cmd_count);
    CuAssertIntEquals(tc, 250, (int)s_last_cmd.params.target_power_watts);
    CuAssertIntEquals(tc, 2, (int)s_hvx_count);
    CuAssertIntEquals(tc, BLE_FTMS_STATUS_TARGET_POWER, (int)s_hvx_log[1].data[0]);
}

/* Phase 18: Subscribing to 0x2ADA while already paused immediately pushes
 * BLE_FTMS_STATUS_STOPPED_OR_PAUSED (0x02, 0x02); unpaused or duplicate writes stay quiet. */
static void test_ftms_status_subscribe_pushes_paused_state(CuTest * tc)
{
    ble_ftms_t ftms;
    const uint8_t cccd_on[2]  = { 0x01, 0x00 };
    const uint8_t cccd_off[2] = { 0x00, 0x00 };

    /* Case 1: Subscribe while NOT paused -> 0 notifications */
    s_next_handle = 10u;
    s_hvx_count   = 0u;
    s_cmd_count   = 0u;
    s_cal_active  = false;
    s_paused      = false;
    memset(s_hvx_log, 0, sizeof(s_hvx_log));

    ble_ftms_init_t init;
    memset(&init, 0, sizeof(init));
    init.evt_handler           = stub_ftms_evt_handler;
    init.is_calibration_active = stub_ftms_cal_active;
    init.is_paused             = stub_ftms_is_paused;
    (void)ble_ftms_init(&ftms, &init);

    ble_evt_t conn_evt;
    memset(&conn_evt, 0, sizeof(conn_evt));
    conn_evt.header.evt_id = BLE_GAP_EVT_CONNECTED;
    conn_evt.evt.gap_evt.conn_handle = 1u;
    ble_ftms_on_ble_evt(&ftms, &conn_evt);

    ftms_send_write(&ftms, ftms.status_handles.cccd_handle, cccd_on, 2u);
    CuAssertIntEquals(tc, 0, (int)s_hvx_count);

    /* Disable notifications */
    ftms_send_write(&ftms, ftms.status_handles.cccd_handle, cccd_off, 2u);
    CuAssertIntEquals(tc, 0, (int)s_hvx_count);

    /* Case 2: Roller is paused before subscribe -> enabling 0x2ADA pushes [0x02, 0x02] */
    s_paused = true;
    ftms_send_write(&ftms, ftms.status_handles.cccd_handle, cccd_on, 2u);
    CuAssertIntEquals(tc, 1, (int)s_hvx_count);
    CuAssertIntEquals(tc, (int)ftms.status_handles.value_handle, (int)s_hvx_log[0].handle);
    CuAssertIntEquals(tc, BLE_GATT_HVX_NOTIFICATION, (int)s_hvx_log[0].type);
    CuAssertIntEquals(tc, 2, (int)s_hvx_log[0].len);
    const uint8_t exp_paused[2] = { BLE_FTMS_STATUS_STOPPED_OR_PAUSED, BLE_FTMS_STOP_PAUSE_PAUSE };
    assert_bytes_equal(tc, exp_paused, s_hvx_log[0].data, 2u);

    /* Case 3: Duplicate enable write -> no spurious re-emit */
    s_hvx_count = 0u;
    ftms_send_write(&ftms, ftms.status_handles.cccd_handle, cccd_on, 2u);
    CuAssertIntEquals(tc, 0, (int)s_hvx_count);

    /* Case 4: Disable while paused -> no emit */
    ftms_send_write(&ftms, ftms.status_handles.cccd_handle, cccd_off, 2u);
    CuAssertIntEquals(tc, 0, (int)s_hvx_count);
}

CuSuite * cu_getsuite_ble_ftms(void)
{
    CuSuite * suite = CuSuiteNew();
    SUITE_ADD_TEST(suite, test_encode_features_and_ranges);
    SUITE_ADD_TEST(suite, test_encode_indoor_bike_data);
    SUITE_ADD_TEST(suite, test_ctrl_pt_control_gating_and_reset);
    SUITE_ADD_TEST(suite, test_ctrl_pt_resistance_1b_and_2b);
    SUITE_ADD_TEST(suite, test_ctrl_pt_target_power_bounds);
    SUITE_ADD_TEST(suite, test_ctrl_pt_start_stop_pause);
    SUITE_ADD_TEST(suite, test_ctrl_pt_simulation_params);
    SUITE_ADD_TEST(suite, test_ctrl_pt_wheel_circumference);
    SUITE_ADD_TEST(suite, test_ctrl_pt_unsupported_and_empty);
    SUITE_ADD_TEST(suite, test_ctrl_pt_spin_down);
    SUITE_ADD_TEST(suite, test_spindown_status_and_transitions);
    SUITE_ADD_TEST(suite, test_ctrl_pt_calibration_guard);
    SUITE_ADD_TEST(suite, test_ind_queue_pacing_and_reset);
    SUITE_ADD_TEST(suite, test_adv_and_scanrsp_byte_budget);
    SUITE_ADD_TEST(suite, test_encode_status_payloads);
    SUITE_ADD_TEST(suite, test_ftms_service_paused_lockout_and_allowed_ops);
    SUITE_ADD_TEST(suite, test_ftms_status_subscribe_pushes_paused_state);
    return suite;
}
