#include <math.h>
#include <stddef.h>
#include <stdlib.h>
#include "irt_common.h"
#include "cutest/CuTest.h"
#include "magnet.h"

static mag_calibration_factors_t default_factors;

static void reset_default_magnet(void)
{
    default_factors = magnet_get_default_factors();
    magnet_init(&default_factors);
    magnet_set_drum_delta_t(0.0f);
}

static void test_get_default_factors(CuTest* tc)
{
    reset_default_magnet();

    CuAssertIntEquals(tc, 40, (int)sizeof(mag_calibration_factors_t));
    CuAssertIntEquals(tc, 31, (int)sizeof(default_factors.reserved));
    CuAssertIntEquals(tc, MAG_CAL_VERSION, default_factors.version);
    CuAssertIntEquals(tc, 0, default_factors.gap_offset);
    CuAssertDblEquals(tc, MAG_V_PK0_MPS, default_factors.v_pk0, 1e-5);
    CuAssertIntEquals(tc, (int)MAG_TYPE_LARGE_30MM, (int)default_factors.magnet_type);
    CuAssertIntEquals(tc, (int)MAG_TYPE_LARGE_30MM, (int)magnet_type_get());
    CuAssertIntEquals(tc, 800, (int)magnet_max_resistance_pos());
    CuAssertIntEquals(tc, 1140, (int)magnet_target_time_mag_on_ms());
    CuAssertDblEquals(tc, MAG_V_PK0_MPS, magnet_default_v_pk0(MAG_TYPE_LARGE_30MM), 1e-5);
    CuAssertDblEquals(tc, MAG_SMALL_V_PK0_MPS, magnet_default_v_pk0(MAG_TYPE_SMALL_17MM), 1e-5);

    for (size_t i = 0; i < sizeof(default_factors.reserved); i++)
    {
        CuAssertIntEquals(tc, 0, default_factors.reserved[i]);
    }
}

static void test_lut_monotonicity(CuTest* tc)
{
    reset_default_magnet();

    CuAssertDblEquals(tc, 599.7, eddy_a_of_x(MAGNET_POSITION_MAX_RESISTANCE), 1e-4);
    CuAssertDblEquals(tc, 599.7, eddy_a_of_x(700u), 1e-4);
    CuAssertDblEquals(tc, 0.0, eddy_a_of_x(MAGNET_POSITION_MIN_RESISTANCE), 1e-6);
    CuAssertDblEquals(tc, 0.0, eddy_a_of_x(MAGNET_POSITION_OFF), 1e-6);

    float prev = eddy_a_of_x(MAGNET_POSITION_MAX_RESISTANCE);
    for (uint16_t pos = MAGNET_POSITION_MAX_RESISTANCE + 1u;
         pos <= MAGNET_POSITION_MIN_RESISTANCE; pos++)
    {
        float curr = eddy_a_of_x(pos);
        CuAssertTrue(tc, curr >= 0.0f);
        CuAssertTrue(tc, curr <= prev);
        prev = curr;
    }
}

static void test_magnet_watts_no_min_speed_cliff(CuTest* tc)
{
    reset_default_magnet();

    // Positive, continuous, monotonically increasing watts below old 7.1 mph (~3.13 m/s) cliff.
    float w1 = magnet_watts(1.0f, 1100u);
    float w2 = magnet_watts(2.0f, 1100u);
    float w3 = magnet_watts(3.0f, 1100u);

    CuAssertTrue(tc, w1 > 0.0f);
    CuAssertTrue(tc, w2 > w1);
    CuAssertTrue(tc, w3 > w2);

    // Zero / negative / NaN speeds -> 0.0f.
    CuAssertDblEquals(tc, 0.0, magnet_watts(0.0f, 1100u), 1e-6);
    CuAssertDblEquals(tc, 0.0, magnet_watts(-5.0f, 1100u), 1e-6);
    CuAssertDblEquals(tc, 0.0, magnet_watts(NAN, 1100u), 1e-6);
    CuAssertDblEquals(tc, 0.0, eddy_speed_factor(0.0f, 0.0f), 1e-6);
    CuAssertDblEquals(tc, 0.0, eddy_speed_factor(-2.0f, 0.0f), 1e-6);
    CuAssertDblEquals(tc, 0.0, eddy_speed_factor(NAN, 0.0f), 1e-6);

    // Min/off positions -> 0.0f.
    CuAssertDblEquals(tc, 0.0, magnet_watts(9.0f, MAGNET_POSITION_MIN_RESISTANCE), 1e-6);
    CuAssertDblEquals(tc, 0.0, magnet_watts(9.0f, MAGNET_POSITION_OFF), 1e-6);
}

static void test_magnet_roundtrip_full_range(CuTest* tc)
{
    reset_default_magnet();

    const float speeds[] = { 2.0f, 4.1f, 6.705f, 9.0f, 11.176f, 15.0f };
    const float powers[] = { 0.0f, 2.0f, 5.0f, 10.0f, 25.0f, 50.0f, 100.0f, 200.0f, 400.0f, 600.0f, 800.0f };

    for (size_t s = 0; s < sizeof(speeds) / sizeof(speeds[0]); s++)
    {
        float v = speeds[s];

        // Power -> position -> power round-trip within <= 1.5 W when TARGET_AT_POWER.
        for (size_t p = 0; p < sizeof(powers) / sizeof(powers[0]); p++)
        {
            target_power_e target = TARGET_UNDETERMINED;
            uint16_t pos = magnet_position(v, powers[p], &target);
            if (target == TARGET_AT_POWER)
            {
                float w = magnet_watts(v, pos);
                CuAssertTrue(tc, fabsf(w - powers[p]) <= 1.5f);
            }
        }

        // Position -> power -> position round-trip within <= 1 tick across 800..1600.
        for (uint16_t x = MAGNET_POSITION_MAX_RESISTANCE;
             x <= MAGNET_POSITION_MIN_RESISTANCE; x++)
        {
            float w = magnet_watts(v, x);
            target_power_e target = TARGET_UNDETERMINED;
            uint16_t pos = magnet_position(v, w, &target);
            CuAssertIntEquals(tc, TARGET_AT_POWER, target);
            CuAssertTrue(tc, abs((int)pos - (int)x) <= 1);
        }
    }
}

static void test_magnet_saturation_flags(CuTest* tc)
{
    reset_default_magnet();

    target_power_e target = TARGET_UNDETERMINED;
    uint16_t pos;

    // mag_watts < 0 -> 1600 + TARGET_SPEED_TOO_HIGH.
    pos = magnet_position(9.0f, -10.0f, &target);
    CuAssertIntEquals(tc, MAGNET_POSITION_MIN_RESISTANCE, pos);
    CuAssertIntEquals(tc, TARGET_SPEED_TOO_HIGH, target);

    // mag_watts == 0 -> 1600 + TARGET_AT_POWER.
    pos = magnet_position(9.0f, 0.0f, &target);
    CuAssertIntEquals(tc, MAGNET_POSITION_MIN_RESISTANCE, pos);
    CuAssertIntEquals(tc, TARGET_AT_POWER, target);

    // mag_watts > max(v) -> 800 + TARGET_SPEED_TOO_LOW.
    float max_w = magnet_watts(7.0f, MAGNET_POSITION_MAX_RESISTANCE);
    pos = magnet_position(7.0f, max_w + 50.0f, &target);
    CuAssertIntEquals(tc, MAGNET_POSITION_MAX_RESISTANCE, pos);
    CuAssertIntEquals(tc, TARGET_SPEED_TOO_LOW, target);

    // v <= 0 or NaN with positive mag_watts -> 800 + TARGET_SPEED_TOO_LOW.
    pos = magnet_position(0.0f, 50.0f, &target);
    CuAssertIntEquals(tc, MAGNET_POSITION_MAX_RESISTANCE, pos);
    CuAssertIntEquals(tc, TARGET_SPEED_TOO_LOW, target);

    pos = magnet_position(-3.0f, 50.0f, &target);
    CuAssertIntEquals(tc, MAGNET_POSITION_MAX_RESISTANCE, pos);
    CuAssertIntEquals(tc, TARGET_SPEED_TOO_LOW, target);

    pos = magnet_position(NAN, 50.0f, &target);
    CuAssertIntEquals(tc, MAGNET_POSITION_MAX_RESISTANCE, pos);
    CuAssertIntEquals(tc, TARGET_SPEED_TOO_LOW, target);
}

static void test_magnet_k_gap_multiplicative_and_sentinels(CuTest* tc)
{
    reset_default_magnet();

    // Baseline gap_offset = 0 -> k_gap = 1.0f.
    CuAssertDblEquals(tc, 1.0, magnet_k_gap(), 1e-6);
    float w_base = magnet_watts(9.0f, 1100u);
    CuAssertTrue(tc, w_base > 50.0f);

    // Erased flash sentinel gap_offset = -1 -> k_gap = 1.0f.
    mag_calibration_factors_t f = magnet_get_default_factors();
    f.gap_offset = MAG_GAP_OFFSET_UNINIT;
    magnet_init(&f);
    CuAssertDblEquals(tc, 1.0, magnet_k_gap(), 1e-6);
    CuAssertDblEquals(tc, w_base, magnet_watts(9.0f, 1100u), 1e-5);

    // +200 -> 1.20x watts & round-trip inversion.
    f.gap_offset = 200;
    magnet_init(&f);
    CuAssertDblEquals(tc, 1.20, magnet_k_gap(), 1e-5);
    CuAssertDblEquals(tc, w_base * 1.20f, magnet_watts(9.0f, 1100u), 1e-3);
    target_power_e target = TARGET_UNDETERMINED;
    uint16_t pos = magnet_position(9.0f, 150.0f, &target);
    CuAssertIntEquals(tc, TARGET_AT_POWER, target);
    CuAssertDblEquals(tc, 150.0, magnet_watts(9.0f, pos), 1.5);

    // -200 -> 0.80x watts & round-trip inversion.
    f.gap_offset = -200;
    magnet_init(&f);
    CuAssertDblEquals(tc, 0.80, magnet_k_gap(), 1e-5);
    CuAssertDblEquals(tc, w_base * 0.80f, magnet_watts(9.0f, 1100u), 1e-3);
    pos = magnet_position(9.0f, 150.0f, &target);
    CuAssertIntEquals(tc, TARGET_AT_POWER, target);
    CuAssertDblEquals(tc, 150.0, magnet_watts(9.0f, pos), 1.5);

    // Extreme clamping to [0.25f, 2.50f].
    f.gap_offset = -2000;
    magnet_init(&f);
    CuAssertDblEquals(tc, MAG_K_GAP_MIN, magnet_k_gap(), 1e-5);

    f.gap_offset = 5000;
    magnet_init(&f);
    CuAssertDblEquals(tc, MAG_K_GAP_MAX, magnet_k_gap(), 1e-5);

    // NULL calibration pointer defaults safely to 1.0f.
    magnet_init(NULL);
    CuAssertDblEquals(tc, 1.0, magnet_k_gap(), 1e-6);
    CuAssertDblEquals(tc, w_base, magnet_watts(9.0f, 1100u), 1e-5);

    reset_default_magnet();
}

static void test_magnet_thermal_v_pk_shift(CuTest* tc)
{
    reset_default_magnet();

    const float v = 6.8f;
    const uint16_t pos = 1150u;
    const float delta_t = 25.0f;

    float w_cold = magnet_watts_thermal(v, pos, 0.0f);
    float w_hot  = magnet_watts_thermal(v, pos, delta_t);

    float v_pk_hot = MAG_V_PK0_MPS * (1.0f + 0.0040f * delta_t);
    float expected_hot = eddy_a_of_x(pos) * (v * v) / (v_pk_hot * v_pk_hot + v * v);

    CuAssertTrue(tc, w_hot < w_cold);
    CuAssertDblEquals(tc, expected_hot, w_hot, 1e-3);

    // magnet_position_thermal inverts within <= 1 tick.
    target_power_e target = TARGET_UNDETERMINED;
    uint16_t pos_inv = magnet_position_thermal(v, w_hot, delta_t, &target);
    CuAssertIntEquals(tc, TARGET_AT_POWER, target);
    CuAssertTrue(tc, abs((int)pos_inv - (int)pos) <= 1);

    // Global drum delta_t setter/getter wires into magnet_watts().
    magnet_set_drum_delta_t(delta_t);
    CuAssertDblEquals(tc, delta_t, magnet_get_drum_delta_t(), 1e-5);
    CuAssertDblEquals(tc, w_hot, magnet_watts(v, pos), 1e-4);

    // Negative/NaN delta_t behaves as 0.0f.
    CuAssertDblEquals(tc, w_cold, magnet_watts_thermal(v, pos, -10.0f), 1e-4);
    CuAssertDblEquals(tc, w_cold, magnet_watts_thermal(v, pos, NAN), 1e-4);

    // Non-finite v_pk0 (+Inf / NaN) falls back safely to MAG_V_PK0_MPS.
    mag_calibration_factors_t bad_vpk = magnet_get_default_factors();
    bad_vpk.v_pk0 = INFINITY;
    magnet_init(&bad_vpk);
    CuAssertDblEquals(tc, w_cold, magnet_watts_thermal(v, pos, 0.0f), 1e-4);
    bad_vpk.v_pk0 = NAN;
    CuAssertDblEquals(tc, w_cold, magnet_watts_thermal(v, pos, 0.0f), 1e-4);

    reset_default_magnet();
}

static void test_magnet_position_adjust_convergence_and_deadband(CuTest* tc)
{
    reset_default_magnet();

    const float v = 9.0f;
    target_power_e target = TARGET_UNDETERMINED;

    // 1. Deadband holds current_x within +/-2.0 W.
    uint16_t x = 1150u;
    uint16_t x_hold = magnet_position_adjust(201.5f, 200.0f, v, x, 0.0f, 0.0f, &target);
    CuAssertIntEquals(tc, x, x_hold);
    CuAssertIntEquals(tc, TARGET_AT_POWER, target);

    x_hold = magnet_position_adjust(198.5f, 200.0f, v, x, 0.0f, 0.0f, &target);
    CuAssertIntEquals(tc, x, x_hold);
    CuAssertIntEquals(tc, TARGET_AT_POWER, target);

    // 2. Strips 11.2 * v * a inertial term so accelerating PM reading holds x.
    float accel = 0.5f;
    float pm_with_inertia = 200.0f + (ROLLER_INERTIA_KG * v * accel);
    x_hold = magnet_position_adjust(pm_with_inertia, 200.0f, v, x, 0.0f, accel, &target);
    CuAssertIntEquals(tc, x, x_hold);
    CuAssertIntEquals(tc, TARGET_AT_POWER, target);

    // 3. Clamps out-of-range current_x inside deadband and sets boundary flags properly.
    uint16_t x_lo = magnet_position_adjust(199.0f, 200.0f, v, 700u, 0.0f, 0.0f, &target);
    CuAssertIntEquals(tc, MAGNET_POSITION_MAX_RESISTANCE, x_lo);
    CuAssertIntEquals(tc, TARGET_SPEED_TOO_LOW, target);

    uint16_t x_hi = magnet_position_adjust(201.0f, 200.0f, v, MAGNET_POSITION_OFF, 0.0f, 0.0f, &target);
    CuAssertIntEquals(tc, MAGNET_POSITION_MIN_RESISTANCE, x_hi);
    CuAssertIntEquals(tc, TARGET_SPEED_TOO_HIGH, target);

    // 4. Monotonic convergence under plant mismatch (1.4x magnet + 120 W base).
    float target_w = 260.0f;
    uint16_t cur_x = 1350u;
    float prev_abs_err = fabsf((120.0f + 1.4f * magnet_watts(v, cur_x)) - target_w);
    for (int i = 0; i < 12; i++)
    {
        float pm_w = 120.0f + 1.4f * magnet_watts(v, cur_x);
        cur_x = magnet_position_adjust(pm_w, target_w, v, cur_x, 0.0f, 0.0f, &target);
        float abs_err = fabsf((120.0f + 1.4f * magnet_watts(v, cur_x)) - target_w);
        CuAssertTrue(tc, abs_err <= prev_abs_err + 0.5f);
        prev_abs_err = abs_err;
    }
    CuAssertTrue(tc, prev_abs_err <= 2.5f);

    // 5. Speed <= 0 returns MAX_RESISTANCE + TARGET_SPEED_TOO_LOW.
    uint16_t x_zero = magnet_position_adjust(100.0f, 200.0f, 0.0f, 1200u, 0.0f, 0.0f, &target);
    CuAssertIntEquals(tc, MAGNET_POSITION_MAX_RESISTANCE, x_zero);
    CuAssertIntEquals(tc, TARGET_SPEED_TOO_LOW, target);
}

static void assert_page_bytes(CuTest* tc, const uint8_t actual[8], const uint8_t expected[8])
{
    for (int i = 0; i < 8; i++)
    {
        CuAssertIntEquals(tc, (int)expected[i], (int)actual[i]);
    }
}

static void test_magnet_encode_page_f5(CuTest* tc)
{
    uint8_t page[8];
    mag_calibration_factors_t f;

    // NULL out_page is a safe no-op.
    f = magnet_get_default_factors();
    magnet_encode_page_f5(&f, 0.0f, NULL);

    // NULL p_factors fills page[0] = 0xF5 and page[1..7] = 0xFF.
    static const uint8_t expected_null[8] = { 0xF5u, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0xFFu };
    magnet_encode_page_f5(NULL, 15.0f, page);
    assert_page_bytes(tc, page, expected_null);

    // GV-1: Default nominal (gap_offset=0, version=2, v_pk0=7.195, drum_delta_t=0.0, magnet_type=0).
    static const uint8_t gv1[8] = { 0xF5u, 0x00u, 0x00u, 0x02u, 0x1Bu, 0x1Cu, 0x00u, 0x00u };
    f = magnet_get_default_factors();
    magnet_encode_page_f5(&f, 0.0f, page);
    assert_page_bytes(tc, page, gv1);

    // GV-2: Positive + warm drum (gap_offset=+120, version=2, v_pk0=7.195, drum_delta_t=15.0, magnet_type=0).
    static const uint8_t gv2[8] = { 0xF5u, 0x78u, 0x00u, 0x02u, 0x1Bu, 0x1Cu, 0x1Eu, 0x00u };
    f = magnet_get_default_factors();
    f.gap_offset = 120;
    magnet_encode_page_f5(&f, 15.0f, page);
    assert_page_bytes(tc, page, gv2);

    // GV-3: Negative calibrated (gap_offset=-50, version=2, v_pk0=7.195, drum_delta_t=0.0, magnet_type=0).
    static const uint8_t gv3[8] = { 0xF5u, 0xCEu, 0xFFu, 0x02u, 0x1Bu, 0x1Cu, 0x00u, 0x00u };
    f = magnet_get_default_factors();
    f.gap_offset = -50;
    magnet_encode_page_f5(&f, 0.0f, page);
    assert_page_bytes(tc, page, gv3);

    // GV-4: Uninitialized / invalid (gap_offset=-1, version=0xFFFF, v_pk0=NaN, drum_delta_t=NaN, magnet_type=0xFF).
    static const uint8_t gv4[8] = { 0xF5u, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0xFFu };
    f = magnet_get_default_factors();
    f.gap_offset = MAG_GAP_OFFSET_UNINIT;
    f.version = 0xFFFFu;
    f.v_pk0 = NAN;
    f.magnet_type = 0xFFu;
    magnet_encode_page_f5(&f, NAN, page);
    assert_page_bytes(tc, page, gv4);

    // GV-5: Small 17x10 mm magnet (gap_offset=0, version=2, v_pk0=9.790 -> 0x263E, drum_delta_t=0.0, magnet_type=1).
    static const uint8_t gv5[8] = { 0xF5u, 0x00u, 0x00u, 0x02u, 0x3Eu, 0x26u, 0x00u, 0x01u };
    f = magnet_get_default_factors();
    f.magnet_type = (uint8_t)MAG_TYPE_SMALL_17MM;
    f.v_pk0 = MAG_SMALL_V_PK0_MPS;
    magnet_encode_page_f5(&f, 0.0f, page);
    assert_page_bytes(tc, page, gv5);

    // Unknown magnet_type values > MAG_TYPE_SMALL_17MM encode as 0xFF.
    f = magnet_get_default_factors();
    f.magnet_type = 0x02u;
    magnet_encode_page_f5(&f, 0.0f, page);
    CuAssertIntEquals(tc, 0xFF, (int)page[7]);
    f.magnet_type = 0xFEu;
    magnet_encode_page_f5(&f, 0.0f, page);
    CuAssertIntEquals(tc, 0xFF, (int)page[7]);

    // version boundary: 0xFE -> 0xFE, 0xFF -> 0xFF, 0x0100 -> 0xFF.
    f = magnet_get_default_factors();
    f.version = 0xFEu;
    magnet_encode_page_f5(&f, 0.0f, page);
    CuAssertIntEquals(tc, 0xFE, (int)page[3]);
    f.version = 0xFFu;
    magnet_encode_page_f5(&f, 0.0f, page);
    CuAssertIntEquals(tc, 0xFF, (int)page[3]);
    f.version = 0x0100u;
    magnet_encode_page_f5(&f, 0.0f, page);
    CuAssertIntEquals(tc, 0xFF, (int)page[3]);

    // drum_delta_t edge cases: negative -> 0, clamping >= 127.0f -> 254, rounding 126.75f -> 254, non-finite -> 0xFF.
    f = magnet_get_default_factors();
    magnet_encode_page_f5(&f, -5.0f, page);
    CuAssertIntEquals(tc, 0, (int)page[6]);

    magnet_encode_page_f5(&f, 130.0f, page);
    CuAssertIntEquals(tc, 254, (int)page[6]);

    magnet_encode_page_f5(&f, 127.0f, page);
    CuAssertIntEquals(tc, 254, (int)page[6]);

    magnet_encode_page_f5(&f, 126.75f, page);
    CuAssertIntEquals(tc, 254, (int)page[6]);

    magnet_encode_page_f5(&f, NAN, page);
    CuAssertIntEquals(tc, 0xFF, (int)page[6]);

    magnet_encode_page_f5(&f, INFINITY, page);
    CuAssertIntEquals(tc, 0xFF, (int)page[6]);

    magnet_encode_page_f5(&f, -INFINITY, page);
    CuAssertIntEquals(tc, 0xFF, (int)page[6]);

    // v_pk0 edge cases: <= 0, >= 65.535, rounded >= 65535, huge, non-finite -> 0xFFFF.
    const float bad_vpk[] = { 0.0f, -1.0f, 0.0001f, 65.5346f, 65.535f, 1e20f, NAN, INFINITY, -INFINITY };
    for (size_t i = 0; i < sizeof(bad_vpk) / sizeof(bad_vpk[0]); i++)
    {
        f = magnet_get_default_factors();
        f.v_pk0 = bad_vpk[i];
        magnet_encode_page_f5(&f, 0.0f, page);
        CuAssertIntEquals(tc, 0xFF, (int)page[4]);
        CuAssertIntEquals(tc, 0xFF, (int)page[5]);
    }

    // Valid high v_pk0 boundary: 65.534f -> 65534 (0xFE, 0xFF).
    f = magnet_get_default_factors();
    f.v_pk0 = 65.534f;
    magnet_encode_page_f5(&f, 0.0f, page);
    CuAssertIntEquals(tc, 0xFE, (int)page[4]);
    CuAssertIntEquals(tc, 0xFF, (int)page[5]);

    // magnet_fill_page_f5() integration with module state (GV-2).
    f = magnet_get_default_factors();
    f.gap_offset = 120;
    magnet_init(&f);
    magnet_set_drum_delta_t(15.0f);
    magnet_fill_page_f5(page);
    assert_page_bytes(tc, page, gv2);

    // magnet_fill_page_f5() with NULL calibration pointer.
    magnet_init(NULL);
    magnet_fill_page_f5(page);
    assert_page_bytes(tc, page, expected_null);

    reset_default_magnet();
}

static void test_small_magnet_spec_and_lut(CuTest* tc)
{
    mag_calibration_factors_t f;

    // 0x00, 0xFF, unknown (0x02), and NULL all select MAG_SPEC_LARGE.
    magnet_init(NULL);
    CuAssertIntEquals(tc, (int)MAG_TYPE_LARGE_30MM, (int)magnet_type_get());
    CuAssertIntEquals(tc, 800, (int)magnet_max_resistance_pos());
    CuAssertIntEquals(tc, 1140, (int)magnet_target_time_mag_on_ms());
    CuAssertDblEquals(tc, 599.7, eddy_a_of_x(800u), 1e-4);

    const uint8_t large_fallbacks[] = { 0x00u, 0xFFu, 0x02u };
    for (size_t i = 0; i < sizeof(large_fallbacks); i++)
    {
        f = magnet_get_default_factors();
        f.magnet_type = large_fallbacks[i];
        f.v_pk0 = NAN;
        magnet_init(&f);
        CuAssertIntEquals(tc, (int)MAG_TYPE_LARGE_30MM, (int)magnet_type_get());
        CuAssertIntEquals(tc, 800, (int)magnet_max_resistance_pos());
        CuAssertIntEquals(tc, 1140, (int)magnet_target_time_mag_on_ms());
        float expected_sf = (7.0f * 7.0f) / (MAG_V_PK0_MPS * MAG_V_PK0_MPS + 7.0f * 7.0f);
        CuAssertDblEquals(tc, expected_sf, eddy_speed_factor(7.0f, 0.0f), 1e-5);
    }

    // Stale flash v_pk0 (e.g. 8.458f from an older build) is ignored by eddy_speed_factor() for large magnet.
    {
        f = magnet_get_default_factors();
        f.magnet_type = (uint8_t)MAG_TYPE_LARGE_30MM;
        f.v_pk0 = 8.458f;
        magnet_init(&f);
        float expected_large_sf = (7.0f * 7.0f) / (MAG_V_PK0_MPS * MAG_V_PK0_MPS + 7.0f * 7.0f);
        CuAssertDblEquals(tc, expected_large_sf, eddy_speed_factor(7.0f, 0.0f), 1e-5);
    }

    // MAG_TYPE_SMALL_17MM selects MAG_SPEC_SMALL.
    f = magnet_get_default_factors();
    f.magnet_type = (uint8_t)MAG_TYPE_SMALL_17MM;
    f.v_pk0 = MAG_SMALL_V_PK0_MPS;
    magnet_init(&f);
    magnet_set_drum_delta_t(0.0f);

    CuAssertIntEquals(tc, (int)MAG_TYPE_SMALL_17MM, (int)magnet_type_get());
    CuAssertIntEquals(tc, 800, (int)magnet_max_resistance_pos());
    CuAssertIntEquals(tc, 1670, (int)magnet_target_time_mag_on_ms());

    // Flat saturation below 800 at 524.5 W; exact LUT anchors; 0.0 W >= 1600.
    for (uint16_t pos = 700u; pos <= MAG_SMALL_MAX_RES_POS; pos++)
    {
        CuAssertDblEquals(tc, 524.5, eddy_a_of_x(pos), 1e-4);
    }
    CuAssertDblEquals(tc, 252.6, eddy_a_of_x(1100u), 1e-4);
    CuAssertDblEquals(tc, 1.0, eddy_a_of_x(1575u), 1e-4);
    CuAssertDblEquals(tc, 0.0, eddy_a_of_x(MAGNET_POSITION_MIN_RESISTANCE), 1e-6);
    CuAssertDblEquals(tc, 0.0, eddy_a_of_x(MAGNET_POSITION_OFF), 1e-6);

    float prev = eddy_a_of_x(MAG_SMALL_MAX_RES_POS);
    for (uint16_t pos = MAG_SMALL_MAX_RES_POS + 1u; pos <= MAGNET_POSITION_MIN_RESISTANCE; pos++)
    {
        float curr = eddy_a_of_x(pos);
        CuAssertTrue(tc, curr >= 0.0f);
        CuAssertTrue(tc, curr <= prev);
        prev = curr;
    }

    // eddy_speed_factor() always uses compiled MAG_SMALL_V_PK0_MPS (9.790), ignoring NaN/<=1.0f/Inf/stale flash v_pk0.
    const float bad_vpk[] = { NAN, 0.0f, 1.0f, INFINITY, 8.458f };
    const float expected_small_sf = (8.0f * 8.0f) / (MAG_SMALL_V_PK0_MPS * MAG_SMALL_V_PK0_MPS + 8.0f * 8.0f);
    for (size_t i = 0; i < sizeof(bad_vpk) / sizeof(bad_vpk[0]); i++)
    {
        f.v_pk0 = bad_vpk[i];
        magnet_init(&f);
        CuAssertDblEquals(tc, expected_small_sf, eddy_speed_factor(8.0f, 0.0f), 1e-5);
    }

    // Restore valid v_pk0 and verify forward/inverse round-trip over 800..1600.
    f.v_pk0 = MAG_SMALL_V_PK0_MPS;
    magnet_init(&f);
    const float speeds[] = { 2.0f, 4.1f, 6.705f, 9.0f, 11.176f, 15.0f };
    for (size_t s = 0; s < sizeof(speeds) / sizeof(speeds[0]); s++)
    {
        float v = speeds[s];
        for (uint16_t x = MAG_SMALL_MAX_RES_POS; x <= MAGNET_POSITION_MIN_RESISTANCE; x++)
        {
            float w = magnet_watts(v, x);
            target_power_e target = TARGET_UNDETERMINED;
            uint16_t pos = magnet_position(v, w, &target);
            if (x == MAG_SMALL_MAX_RES_POS && target == TARGET_SPEED_TOO_LOW)
            {
                // At exact max_res_pos (5245.0), float32 (w / sf) * 10 can round up 1 ULP.
                CuAssertIntEquals(tc, MAG_SMALL_MAX_RES_POS, (int)pos);
            }
            else
            {
                CuAssertIntEquals(tc, TARGET_AT_POWER, target);
                CuAssertTrue(tc, abs((int)pos - (int)x) <= 1);
            }
        }
    }

    // k_gap scaling (+200 => 1.20x, -200 => 0.80x) and inversion.
    float w_base = magnet_watts(9.0f, 1100u);
    f.gap_offset = 200;
    magnet_init(&f);
    CuAssertDblEquals(tc, w_base * 1.20f, magnet_watts(9.0f, 1100u), 1e-3);
    target_power_e target = TARGET_UNDETERMINED;
    uint16_t pos = magnet_position(9.0f, 120.0f, &target);
    CuAssertIntEquals(tc, TARGET_AT_POWER, target);
    CuAssertDblEquals(tc, 120.0, magnet_watts(9.0f, pos), 1.5);

    f.gap_offset = -200;
    magnet_init(&f);
    CuAssertDblEquals(tc, w_base * 0.80f, magnet_watts(9.0f, 1100u), 1e-3);

    // Thermal shift at delta_t = 25 C uses small v_pk0 (9.790).
    f.gap_offset = 0;
    magnet_init(&f);
    const float v_th = 7.5f;
    const float dt_c = 25.0f;
    float w_cold = magnet_watts_thermal(v_th, 1100u, 0.0f);
    float w_hot  = magnet_watts_thermal(v_th, 1100u, dt_c);
    float v_pk_hot = MAG_SMALL_V_PK0_MPS * (1.0f + 0.0040f * dt_c);
    float expected_hot = eddy_a_of_x(1100u) * (v_th * v_th) / (v_pk_hot * v_pk_hot + v_th * v_th);
    CuAssertTrue(tc, w_hot < w_cold);
    CuAssertDblEquals(tc, expected_hot, w_hot, 1e-3);

    // TARGET_SPEED_TOO_LOW clamps to 800 in magnet_position_thermal() for both denom <= 0 and overload.
    pos = magnet_position_thermal(0.0f, 50.0f, 0.0f, &target);
    CuAssertIntEquals(tc, MAG_SMALL_MAX_RES_POS, (int)pos);
    CuAssertIntEquals(tc, TARGET_SPEED_TOO_LOW, target);

    float max_w = magnet_watts_thermal(7.0f, MAG_SMALL_MAX_RES_POS, 0.0f);
    pos = magnet_position_thermal(7.0f, max_w + 25.0f, 0.0f, &target);
    CuAssertIntEquals(tc, MAG_SMALL_MAX_RES_POS, (int)pos);
    CuAssertIntEquals(tc, TARGET_SPEED_TOO_LOW, target);

    // magnet_position_adjust() clamps to 800 inside deadband and returns 800 at zero speed.
    uint16_t adj = magnet_position_adjust(199.0f, 200.0f, 9.0f, 700u, 0.0f, 0.0f, &target);
    CuAssertIntEquals(tc, MAG_SMALL_MAX_RES_POS, (int)adj);
    CuAssertIntEquals(tc, TARGET_SPEED_TOO_LOW, target);

    adj = magnet_position_adjust(100.0f, 200.0f, 0.0f, 1200u, 0.0f, 0.0f, &target);
    CuAssertIntEquals(tc, MAG_SMALL_MAX_RES_POS, (int)adj);
    CuAssertIntEquals(tc, TARGET_SPEED_TOO_LOW, target);

    reset_default_magnet();
}

CuSuite* cu_getsuite_magnet(void)
{
    CuSuite* suite = CuSuiteNew();
    SUITE_ADD_TEST(suite, test_get_default_factors);
    SUITE_ADD_TEST(suite, test_lut_monotonicity);
    SUITE_ADD_TEST(suite, test_magnet_watts_no_min_speed_cliff);
    SUITE_ADD_TEST(suite, test_magnet_roundtrip_full_range);
    SUITE_ADD_TEST(suite, test_magnet_saturation_flags);
    SUITE_ADD_TEST(suite, test_magnet_k_gap_multiplicative_and_sentinels);
    SUITE_ADD_TEST(suite, test_magnet_thermal_v_pk_shift);
    SUITE_ADD_TEST(suite, test_magnet_position_adjust_convergence_and_deadband);
    SUITE_ADD_TEST(suite, test_magnet_encode_page_f5);
    SUITE_ADD_TEST(suite, test_small_magnet_spec_and_lut);

    return suite;
}
