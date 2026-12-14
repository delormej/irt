#include <math.h>
#include "irt_common.h"
#include "cutest/CuTest.h"
#include "magnet.h"
#define NULL '\0'

static mag_calibration_factors_t default_factors;

static void test_get_default_factors(CuTest* tc)
{
    default_factors = magnet_get_default_factors();
    magnet_init(&default_factors);
    CuAssertTrue(tc, default_factors.low_factors[3] == -645.523540742f);
}

static void test_magnet_watts(CuTest* tc)
{
    default_factors = magnet_get_default_factors();
    magnet_init(&default_factors);
    //float speed_mps, uint16_t position
    float watts = magnet_watts(7.0f, 1273);
    CuAssertTrue(tc, (watts >= 49.0f && watts <= 50.0f));
}

static void test_magnet_position(CuTest* tc)
{
    default_factors = magnet_get_default_factors();
    magnet_init(&default_factors);
    target_power_e target;
    uint16_t position = magnet_position(7.0F, 28.4F, &target);
    CuAssertTrue(tc, position == 1325);
    CuAssertIntEquals(tc, TARGET_AT_POWER, target);
}

static void test_magnet_roundtrip(CuTest* tc)
{
    default_factors = magnet_get_default_factors();
    magnet_init(&default_factors);

    const float speeds[] = { 7.0f, 9.0f, 11.0f };
    const float powers[] = { 5.0f, 20.0f, 50.0f, 100.0f, 180.0f };

    for (unsigned s = 0; s < sizeof(speeds) / sizeof(speeds[0]); s++)
    {
        for (unsigned p = 0; p < sizeof(powers) / sizeof(powers[0]); p++)
        {
            target_power_e target;
            uint16_t pos = magnet_position(speeds[s], powers[p], &target);
            if (target == TARGET_AT_POWER)
            {
                float w = magnet_watts(speeds[s], pos);
                CuAssertTrue(tc, fabsf(w - powers[p]) < 2.0f);
            }
        }
    }
}

static void test_magnet_gap_offset_inversion(CuTest* tc)
{
    const int16_t offsets[] = { 300, -300 }; // +3.0 N and -3.0 N
    for (unsigned i = 0; i < sizeof(offsets) / sizeof(offsets[0]); i++)
    {
        mag_calibration_factors_t factors = magnet_get_default_factors();
        factors.gap_offset = offsets[i];
        magnet_init(&factors);

        target_power_e target;
        float speed = 9.0f;
        float req_watts = 100.0f;
        uint16_t pos = magnet_position(speed, req_watts, &target);
        CuAssertIntEquals(tc, TARGET_AT_POWER, target);

        float actual_watts = magnet_watts(speed, pos);
        CuAssertTrue(tc, fabsf(actual_watts - req_watts) < 2.0f);
    }

    // Restore defaults.
    default_factors = magnet_get_default_factors();
    magnet_init(&default_factors);
}

static void test_magnet_gap_offset_sentinel_minus_one(CuTest* tc)
{
    mag_calibration_factors_t f_zero = magnet_get_default_factors();
    f_zero.gap_offset = 0;
    magnet_init(&f_zero);
    target_power_e t0;
    uint16_t pos0 = magnet_position(9.0f, 100.0f, &t0);
    float w0 = magnet_watts(9.0f, pos0);

    mag_calibration_factors_t f_uninit = magnet_get_default_factors();
    f_uninit.gap_offset = -1; // 0xFFFF erased flash sentinel
    magnet_init(&f_uninit);
    target_power_e t1;
    uint16_t pos1 = magnet_position(9.0f, 100.0f, &t1);
    float w1 = magnet_watts(9.0f, pos1);

    CuAssertIntEquals(tc, pos0, pos1);
    CuAssertIntEquals(tc, t0, t1);
    CuAssertDblEquals(tc, w0, w1, 1e-4);

    default_factors = magnet_get_default_factors();
    magnet_init(&default_factors);
}

static void test_magnet_negative_watts_with_negative_gap_offset(CuTest* tc)
{
    mag_calibration_factors_t factors = magnet_get_default_factors();
    factors.gap_offset = -500; // -5.0 N
    magnet_init(&factors);

    target_power_e target = TARGET_UNDETERMINED;
    // Negative mag_watts must report TARGET_SPEED_TOO_HIGH before gap_offset is subtracted.
    uint16_t pos = magnet_position(10.0f, -10.0f, &target);
    CuAssertIntEquals(tc, MAGNET_POSITION_MIN_RESISTANCE, pos);
    CuAssertIntEquals(tc, TARGET_SPEED_TOO_HIGH, target);

    // Zero mag_watts must report TARGET_AT_POWER and min resistance.
    pos = magnet_position(10.0f, 0.0f, &target);
    CuAssertIntEquals(tc, MAGNET_POSITION_MIN_RESISTANCE, pos);
    CuAssertIntEquals(tc, TARGET_AT_POWER, target);

    default_factors = magnet_get_default_factors();
    magnet_init(&default_factors);
}

static void test_magnet_over_max_speed_too_low(CuTest* tc)
{
    default_factors = magnet_get_default_factors();
    magnet_init(&default_factors);

    target_power_e target = TARGET_UNDETERMINED;
    uint16_t pos = magnet_position(7.0f, 2000.0f, &target);
    CuAssertIntEquals(tc, MAGNET_POSITION_MAX_RESISTANCE, pos);
    CuAssertIntEquals(tc, TARGET_SPEED_TOO_LOW, target);
}

static void test_magnet_monotonicity_full_speed_range(CuTest* tc)
{
    default_factors = magnet_get_default_factors();
    magnet_init(&default_factors);

    const float speeds[] = { 3.13f, 4.1f, 6.705f, 9.0f, 11.176f, 15.0f };
    for (unsigned s = 0; s < sizeof(speeds) / sizeof(speeds[0]); s++)
    {
        float v = speeds[s];

        // magnet_watts(v, pos) must be >= 0 and monotonically non-increasing as pos increases
        // (within 0.05 W tolerance at the factory cubic's local minimum right next to root_position=1454).
        float prev_w = magnet_watts(v, MAGNET_POSITION_MAX_RESISTANCE);
        CuAssertTrue(tc, prev_w > 0.0f);
        for (uint16_t pos = MAGNET_POSITION_MAX_RESISTANCE + 1; pos <= MAGNET_POSITION_MIN_RESISTANCE; pos++)
        {
            float w = magnet_watts(v, pos);
            CuAssertTrue(tc, w >= 0.0f);
            CuAssertTrue(tc, w <= prev_w + 0.05f);
            prev_w = w;
        }
        CuAssertDblEquals(tc, 0.0, magnet_watts(v, MAGNET_POSITION_MIN_RESISTANCE), 1e-6);

        // magnet_position(v, w, &target) must be monotonically non-increasing as w increases from 0 to 800 W.
        target_power_e target = TARGET_UNDETERMINED;
        uint16_t prev_pos = magnet_position(v, 0.0f, &target);
        CuAssertIntEquals(tc, MAGNET_POSITION_MIN_RESISTANCE, prev_pos);
        CuAssertIntEquals(tc, TARGET_AT_POWER, target);

        float max_w = magnet_watts(v, MAGNET_POSITION_MAX_RESISTANCE);
        for (int w = 10; w <= 800; w += 10)
        {
            uint16_t pos = magnet_position(v, (float)w, &target);
            CuAssertTrue(tc, pos <= prev_pos);
            CuAssertTrue(tc, pos >= MAGNET_POSITION_MAX_RESISTANCE);
            CuAssertTrue(tc, pos <= MAGNET_POSITION_MIN_RESISTANCE);
            if ((float)w > max_w + 0.1f)
            {
                CuAssertIntEquals(tc, TARGET_SPEED_TOO_LOW, target);
                CuAssertIntEquals(tc, MAGNET_POSITION_MAX_RESISTANCE, pos);
            }
            else if ((float)w < max_w - 0.1f)
            {
                CuAssertIntEquals(tc, TARGET_AT_POWER, target);
            }
            prev_pos = pos;
        }

        // Negative watts must report TARGET_SPEED_TOO_HIGH.
        uint16_t neg_pos = magnet_position(v, -1.0f, &target);
        CuAssertIntEquals(tc, MAGNET_POSITION_MIN_RESISTANCE, neg_pos);
        CuAssertIntEquals(tc, TARGET_SPEED_TOO_HIGH, target);
    }
}

static void test_magnet_roundtrip_full_range(CuTest* tc)
{
    default_factors = magnet_get_default_factors();
    magnet_init(&default_factors);

    const float speeds[] = { 3.13f, 4.1f, 6.705f, 9.0f, 11.176f, 15.0f };
    const float powers[] = { 0.0f, 2.0f, 5.0f, 10.0f, 25.0f, 50.0f, 100.0f, 200.0f, 400.0f, 600.0f, 800.0f };

    for (unsigned s = 0; s < sizeof(speeds) / sizeof(speeds[0]); s++)
    {
        for (unsigned p = 0; p < sizeof(powers) / sizeof(powers[0]); p++)
        {
            target_power_e target = TARGET_UNDETERMINED;
            uint16_t pos = magnet_position(speeds[s], powers[p], &target);
            if (target == TARGET_AT_POWER)
            {
                float w = magnet_watts(speeds[s], pos);
                CuAssertTrue(tc, fabsf(w - powers[p]) < 2.0f);
            }
        }
    }
}

static void test_magnet_gap_offset_cubic_and_linear_zones(CuTest* tc)
{
    const int16_t offsets[] = { -300, -1, 0, 200, 300 };
    const float speed = 10.0f;

    for (unsigned i = 0; i < sizeof(offsets) / sizeof(offsets[0]); i++)
    {
        mag_calibration_factors_t factors = magnet_get_default_factors();
        factors.gap_offset = offsets[i];
        magnet_init(&factors);

        float eff_offset_w = (offsets[i] == 0 || offsets[i] == -1)
                             ? 0.0f
                             : ((float)offsets[i] / 100.0f) * speed;

        // Cubic zone: 120 W and 220 W (both well above linear zone for all tested offsets).
        const float cubic_targets[] = { 120.0f, 220.0f };
        for (unsigned k = 0; k < 2; k++)
        {
            target_power_e target = TARGET_UNDETERMINED;
            uint16_t pos = magnet_position(speed, cubic_targets[k], &target);
            CuAssertIntEquals(tc, TARGET_AT_POWER, target);
            CuAssertTrue(tc, pos <= factors.root_position);
            CuAssertDblEquals(tc, cubic_targets[k], magnet_watts(speed, pos), 2.0);
        }

        // Linear zone: request 3.0 W above eff_offset_w (so post-offset mag_watts == 3.0 W < min_watts ~9 W).
        if (eff_offset_w + 3.0f > 0.0f)
        {
            float lin_req = eff_offset_w + 3.0f;
            target_power_e target = TARGET_UNDETERMINED;
            uint16_t pos = magnet_position(speed, lin_req, &target);
            CuAssertIntEquals(tc, TARGET_AT_POWER, target);
            CuAssertTrue(tc, pos > factors.root_position && pos < MAGNET_POSITION_MIN_RESISTANCE);
            CuAssertDblEquals(tc, lin_req, magnet_watts(speed, pos), 1.5);
        }

        // Positive gap_offset: requesting > 0 W but <= eff_offset_w parks at min resistance with TARGET_AT_POWER.
        if (eff_offset_w > 5.0f)
        {
            target_power_e target = TARGET_UNDETERMINED;
            uint16_t pos = magnet_position(speed, eff_offset_w - 5.0f, &target);
            CuAssertIntEquals(tc, TARGET_AT_POWER, target);
            CuAssertIntEquals(tc, MAGNET_POSITION_MIN_RESISTANCE, pos);
        }
    }

    default_factors = magnet_get_default_factors();
    magnet_init(&default_factors);
}

CuSuite* cu_getsuite_magnet()
{
    CuSuite* suite = CuSuiteNew();
    SUITE_ADD_TEST(suite, test_get_default_factors);
    SUITE_ADD_TEST(suite, test_magnet_watts);
    SUITE_ADD_TEST(suite, test_magnet_position);
    SUITE_ADD_TEST(suite, test_magnet_roundtrip);
    SUITE_ADD_TEST(suite, test_magnet_gap_offset_inversion);
    SUITE_ADD_TEST(suite, test_magnet_gap_offset_sentinel_minus_one);
    SUITE_ADD_TEST(suite, test_magnet_negative_watts_with_negative_gap_offset);
    SUITE_ADD_TEST(suite, test_magnet_over_max_speed_too_low);
    SUITE_ADD_TEST(suite, test_magnet_monotonicity_full_speed_range);
    SUITE_ADD_TEST(suite, test_magnet_roundtrip_full_range);
    SUITE_ADD_TEST(suite, test_magnet_gap_offset_cubic_and_linear_zones);

    return suite;
}