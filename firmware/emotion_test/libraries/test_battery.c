#include <stddef.h>
#include <stdint.h>
#include "cutest/CuTest.h"
#include "battery.h"

static void test_adc_mv_exhaustive_8bit_types(CuTest* tc)
{
    for (uint32_t adc = 0u; adc <= 255u; adc++)
    {
        uint32_t step1 = adc * 1200u;
        uint32_t t = (step1 / 255u) * 3u;
        uint32_t step2 = t * 5u;
        uint32_t expected = step2 / 2u;

        CuAssertTrue(tc, step1 <= 306000u);
        CuAssertTrue(tc, t <= 3600u);
        CuAssertTrue(tc, (t % 3u) == 0u);
        CuAssertTrue(tc, step2 <= 18000u);
        CuAssertTrue(tc, expected <= 9000u);

        uint32_t mv_u8  = ADC_RESULT_IN_MILLI_VOLTS((uint8_t)adc);
        uint32_t mv_u16 = ADC_RESULT_IN_MILLI_VOLTS((uint16_t)adc);
        uint32_t mv_int = ADC_RESULT_IN_MILLI_VOLTS((int)adc);
        uint32_t mv_u32 = ADC_RESULT_IN_MILLI_VOLTS((uint32_t)adc);

        CuAssertIntEquals(tc, (int)expected, (int)mv_u8);
        CuAssertIntEquals(tc, (int)expected, (int)mv_u16);
        CuAssertIntEquals(tc, (int)expected, (int)mv_int);
        CuAssertIntEquals(tc, (int)expected, (int)mv_u32);

        CuAssertIntEquals(tc, (int)(uint32_t)((double)t / 0.4), (int)mv_u32);
        CuAssertIntEquals(tc, (int)(uint32_t)((float)t / 0.4f), (int)mv_u32);
    }
}

static void test_adc_mv_boundary_and_rounding(CuTest* tc)
{
    CuAssertIntEquals(tc, 0, (int)ADC_RESULT_IN_MILLI_VOLTS(0u));
    CuAssertIntEquals(tc, 30, (int)ADC_RESULT_IN_MILLI_VOLTS(1u));
    CuAssertIntEquals(tc, 67, (int)ADC_RESULT_IN_MILLI_VOLTS(2u));
    CuAssertIntEquals(tc, 1935, (int)ADC_RESULT_IN_MILLI_VOLTS(55u));
    CuAssertIntEquals(tc, 8400, (int)ADC_RESULT_IN_MILLI_VOLTS(238u));
    CuAssertIntEquals(tc, 9000, (int)ADC_RESULT_IN_MILLI_VOLTS(255u));
}

static void test_adc_mv_precedence_and_single_eval(CuTest* tc)
{
    CuAssertIntEquals(tc, 134, (int)(2u * ADC_RESULT_IN_MILLI_VOLTS(2u)));
    CuAssertIntEquals(tc, 14, (int)(1000u / ADC_RESULT_IN_MILLI_VOLTS(2u)));
    CuAssertIntEquals(tc, 67, (int)ADC_RESULT_IN_MILLI_VOLTS(1 + 1));

    uint8_t x = 238u;
    uint32_t mv = ADC_RESULT_IN_MILLI_VOLTS(x++);
    CuAssertIntEquals(tc, 8400, (int)mv);
    CuAssertIntEquals(tc, 239, (int)x);
}

CuSuite* cu_getsuite_battery(void)
{
    CuSuite* suite = CuSuiteNew();
    SUITE_ADD_TEST(suite, test_adc_mv_exhaustive_8bit_types);
    SUITE_ADD_TEST(suite, test_adc_mv_boundary_and_rounding);
    SUITE_ADD_TEST(suite, test_adc_mv_precedence_and_single_eval);
    return suite;
}
