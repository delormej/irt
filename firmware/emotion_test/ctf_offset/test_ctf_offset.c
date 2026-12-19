#include <stdio.h>
#include <stdint.h>
#include <string.h>
#include "cutest/CuTest.h"
#include "ctf_offset.h"

static void push_samples(uint16_t value, int count)
{
    for (int i = 0; i < count; i++)
    {
        addCtfOffsetSample(value);
    }
}

static void test_ctf_offset_variance_and_drift(CuTest* tc)
{
    // 4x 586 + 4x 594 -> avg = 590, var = 16.0, stddev = 4.0 (accepted boundary).
    resetCtfOffsetSamples();
    push_samples(586u, 4);
    push_samples(594u, 4);
    CuAssertDblEquals(tc, 590.0, getCtfOffset(), 1e-4);

    // 4x 587 + 4x 597 -> avg = 592 (within drift <= 4.0), var = 25.0, stddev = 5.0 (rejected; retains 590).
    resetCtfOffsetSamples();
    push_samples(587u, 4);
    push_samples(597u, 4);
    CuAssertDblEquals(tc, 590.0, getCtfOffset(), 1e-4);

    // 8x 595 -> |595 - 590| = 5.0 > 4.0 (drift rejected; retains 590).
    resetCtfOffsetSamples();
    push_samples(595u, 8);
    CuAssertDblEquals(tc, 590.0, getCtfOffset(), 1e-4);

    // 8x 594 -> |594 - 590| = 4.0 <= 4.0 (drift accepted boundary; updates to 594).
    resetCtfOffsetSamples();
    push_samples(594u, 8);
    CuAssertDblEquals(tc, 594.0, getCtfOffset(), 1e-4);
}

static void test_ctf_offset_high_value_no_u16_overflow(CuTest* tc)
{
    // 8x 10000 = 80000 > UINT16_MAX (65535).
    // Fails on 2.1.2 due to uint16_t sum overflow in libraries/math/std_dev.c.
    resetCtfOffsetSamples();
    push_samples(10000u, 8);
    CuAssertDblEquals(tc, 10000.0, getCtfOffset(), 1e-4);
}

int main(int argc, char** argv)
{
    CuString* output = CuStringNew();
    CuSuite*  suite  = CuSuiteNew();

    // Run separately because ctfOffset is module-static and resetCtfOffsetSamples() does not clear it.
    if (argc > 1 && strcmp(argv[1], "overflow") == 0)
    {
        SUITE_ADD_TEST(suite, test_ctf_offset_high_value_no_u16_overflow);
    }
    else
    {
        SUITE_ADD_TEST(suite, test_ctf_offset_variance_and_drift);
    }

    CuSuiteRun(suite);
    CuSuiteSummary(suite, output);
    CuSuiteDetails(suite, output);
    printf("%s\n", output->buffer);

    return (suite->failCount > 0) ? 1 : 0;
}
