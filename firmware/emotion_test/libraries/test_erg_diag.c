#include <math.h>
#include <stdbool.h>
#include <stdint.h>
#include <string.h>
#include "cutest/CuTest.h"
#include "erg_diag.h"

static void assert_bytes_eq(CuTest * tc,
                            const uint8_t * expected,
                            const uint8_t * actual,
                            size_t len)
{
    for (size_t i = 0u; i < len; i++)
    {
        CuAssertIntEquals(tc, (int)expected[i], (int)actual[i]);
    }
}

static void test_erg_diag_struct_sizes(CuTest * tc)
{
    CuAssertIntEquals(tc, 12, (int)sizeof(erg_standing_gate_t));
    CuAssertTrue(tc, sizeof(erg_diag_snapshot_t) <= 14u);
}

static void test_erg_diag_golden_vector_1(CuTest * tc)
{
    uint8_t f6[8];
    uint8_t f7[8];

    const uint8_t exp_f6[8] = { 0xF6u, 0xF8u, 0x00u, 0xFCu, 0x00u, 0x06u, 0x07u, 0x2Au };
    const uint8_t exp_f7[8] = { 0xF7u, 0xD3u, 0x04u, 0x25u, 0x02u, 0x21u, 0x01u, 0x2Au };

    erg_diag_encode_page_f6(248, 252u, 12.0f, 0x07u, 42u, f6);
    erg_diag_encode_page_f7(1235u, 18.5f, 8.450f, 1u, 0u, false, 42u, f7);

    assert_bytes_eq(tc, exp_f6, f6, 8u);
    assert_bytes_eq(tc, exp_f7, f7, 8u);
}

static void test_erg_diag_golden_vector_2(CuTest * tc)
{
    uint8_t f6[8];
    uint8_t f7[8];

    const uint8_t exp_f6[8] = { 0xF6u, 0xF6u, 0xFFu, 0xFFu, 0xFFu, 0xF4u, 0xA1u, 0xFFu };
    const uint8_t exp_f7[8] = { 0xF7u, 0xD0u, 0x07u, 0x00u, 0x80u, 0x0Cu, 0x1Bu, 0xFFu };

    erg_diag_encode_page_f6(-10, 0xFFFFu, -24.0f, 0xA1u, 255u, f6);
    erg_diag_encode_page_f7(2000u, 0.0f, 3.200f, 3u, 2u, true, 255u, f7);

    assert_bytes_eq(tc, exp_f6, f6, 8u);
    assert_bytes_eq(tc, exp_f7, f7, 8u);
}

static void test_erg_diag_golden_vector_3_clamping(CuTest * tc)
{
    uint8_t f6[8];
    uint8_t f7[8];

    /* Offset extremes: +300.0f -> +127 (0x7F), -300.0f -> -127 (0x81) */
    erg_diag_encode_page_f6(0, 0u, 300.0f, 0x00u, 0u, f6);
    CuAssertIntEquals(tc, 0x7F, (int)f6[5]);

    erg_diag_encode_page_f6(0, 0u, -300.0f, 0x00u, 1u, f6);
    CuAssertIntEquals(tc, 0x81, (int)f6[5]);

    /* Delta-T and speed high extremes: delta_t = 150.0f -> 0xFF, speed = 80.0f -> 0xFFFF */
    erg_diag_encode_page_f7(1000u, 150.0f, 80.0f, 0u, 0u, false, 2u, f7);
    CuAssertIntEquals(tc, 0xFF, (int)f7[3]);
    CuAssertIntEquals(tc, 0xFF, (int)f7[4]);
    CuAssertIntEquals(tc, 0xFF, (int)f7[5]);

    /* Delta-T and speed negative extremes: delta_t = -5.0f -> 0x00, speed = -1.0f -> 0x0000 */
    erg_diag_encode_page_f7(1000u, -5.0f, -1.0f, 0u, 0u, false, 3u, f7);
    CuAssertIntEquals(tc, 0x00, (int)f7[3]);
    CuAssertIntEquals(tc, 0x00, (int)f7[4]);
    CuAssertIntEquals(tc, 0x00, (int)f7[5]);

    /* Additional quantizer edge cases: NaN/Inf, model watts clamp, avg_pm sentinel preservation */
    CuAssertIntEquals(tc, 0, (int)erg_diag_quantize_watts_i16(NAN));
    CuAssertIntEquals(tc, 32767, (int)erg_diag_quantize_watts_i16(50000.0f));
    CuAssertIntEquals(tc, -32768, (int)erg_diag_quantize_watts_i16(-50000.0f));
    CuAssertIntEquals(tc, 0xFFFF, (int)erg_diag_quantize_pm_u16(250.0f, false));
    CuAssertIntEquals(tc, 0xFFFF, (int)erg_diag_quantize_pm_u16(NAN, true));
    CuAssertIntEquals(tc, 65534, (int)erg_diag_quantize_pm_u16(70000.0f, true));
    CuAssertIntEquals(tc, 0, (int)erg_diag_quantize_pm_u16(-10.0f, true));
    CuAssertIntEquals(tc, 0, (int)erg_diag_quantize_offset_2w(NAN));
    CuAssertIntEquals(tc, 0, (int)erg_diag_quantize_delta_t_half_c(NAN));
    CuAssertIntEquals(tc, 0, (int)erg_diag_quantize_speed_mmps(NAN));

    /* Reserved bits[7:5] in path_limit_flags are always 0 even with out-of-range inputs */
    uint8_t flags = erg_diag_pack_path_limit_flags(0xFFu, 0xFFu, true);
    CuAssertIntEquals(tc, 0x1F, (int)flags);
}

static void test_standing_gate_steady_and_ramp_no_trigger(CuTest * tc)
{
    erg_standing_gate_t g;
    erg_standing_gate_reset(&g);

    /* Steady speed: d2v == 0 */
    for (int i = 0; i < 40; i++)
    {
        CuAssertTrue(tc, !erg_standing_gate_update(&g, 8.5f, 0.25f, 4.1f));
    }
    CuAssertDblEquals(tc, 0.0, (double)g.ema_d2v_sq, 1e-6);

    /* Constant linear acceleration ramp (+0.8 m/s^2): d2v == 0 */
    erg_standing_gate_reset(&g);
    for (int i = 0; i < 25; i++)
    {
        float v = 5.0f + ((float)i * 0.20f);
        CuAssertTrue(tc, !erg_standing_gate_update(&g, v, 0.25f, 4.1f));
    }
    CuAssertDblEquals(tc, 0.0, (double)g.ema_d2v_sq, 1e-5);

    /* Mild seated cadence ripple (+/- 0.03 m/s -> d2v = +/- 0.06, d2v^2 = 0.0036 << 0.04) */
    erg_standing_gate_reset(&g);
    for (int i = 0; i < 40; i++)
    {
        float v = (i & 1) ? 8.53f : 8.50f;
        CuAssertTrue(tc, !erg_standing_gate_update(&g, v, 0.25f, 4.1f));
    }
    CuAssertTrue(tc, g.ema_d2v_sq < 0.005f);
    CuAssertTrue(tc, !erg_standing_gate_is_active(&g));
}

static void test_standing_gate_trigger_hysteresis_and_release(CuTest * tc)
{
    erg_standing_gate_t g;
    erg_standing_gate_reset(&g);

    /* 2-Hz standing oscillation (+/- 0.10 m/s -> d2v = +/- 0.40 m/s, d2v^2 = 0.16) */
    /* Samples 0 & 1 seed v_prev2/v_prev1; sample 2 gives ema = 0.032 (not yet > 0.04) */
    CuAssertTrue(tc, !erg_standing_gate_update(&g, 8.40f, 0.25f, 4.1f));
    CuAssertTrue(tc, !erg_standing_gate_update(&g, 8.60f, 0.25f, 4.1f));
    CuAssertTrue(tc, !erg_standing_gate_update(&g, 8.40f, 0.25f, 4.1f));
    CuAssertDblEquals(tc, 0.032, (double)g.ema_d2v_sq, 1e-4);

    /* Sample 3 pushes ema to 0.0576 > 0.04 (assert_streak = 1 < 2 -> NOT active yet) */
    CuAssertTrue(tc, !erg_standing_gate_update(&g, 8.60f, 0.25f, 4.1f));
    CuAssertDblEquals(tc, 0.0576, (double)g.ema_d2v_sq, 1e-4);
    CuAssertIntEquals(tc, 1, (int)g.assert_streak);
    CuAssertTrue(tc, !erg_standing_gate_is_active(&g));

    /* Sample 4 (2nd consecutive tick > 0.04) asserts standing_freeze */
    CuAssertTrue(tc, erg_standing_gate_update(&g, 8.40f, 0.25f, 4.1f));
    CuAssertIntEquals(tc, 2, (int)g.assert_streak);
    CuAssertTrue(tc, erg_standing_gate_is_active(&g));

    /* Return to smooth seated speed: ema decays 0.8x per tick from 0.0576.
     * Tick +1: 0.04608 (> 0.04, active)
     * Tick +2: 0.03686 (inside hysteresis band [0.0225, 0.04] -> MUST stay active!)
     * Tick +3: 0.02949 (still inside hysteresis band -> MUST stay active!)
     * Tick +4: 0.02359 (still > 0.0225 -> MUST stay active!)
     * Tick +5: 0.01887 (< 0.0225 -> releases!) */
    /* First feed 8.50 twice to settle transition d2v, or feed steady 8.60 so d2v=0 cleanly from tick +2: */
    erg_standing_gate_reset(&g);
    g.sample_count = 2u;
    g.v_prev2_mmps = 8500u;
    g.v_prev1_mmps = 8500u;
    g.ema_d2v_sq   = 0.0576f;
    g.active       = true;

    CuAssertTrue(tc, erg_standing_gate_update(&g, 8.50f, 0.25f, 4.1f)); /* 0.04608 */
    CuAssertTrue(tc, erg_standing_gate_update(&g, 8.50f, 0.25f, 4.1f)); /* 0.03686 (hysteresis hold) */
    CuAssertTrue(tc, erg_standing_gate_update(&g, 8.50f, 0.25f, 4.1f)); /* 0.02949 (hysteresis hold) */
    CuAssertTrue(tc, erg_standing_gate_update(&g, 8.50f, 0.25f, 4.1f)); /* 0.02359 (hysteresis hold) */
    CuAssertTrue(tc, !erg_standing_gate_update(&g, 8.50f, 0.25f, 4.1f)); /* 0.01887 (released) */
    CuAssertTrue(tc, !erg_standing_gate_is_active(&g));
}

static void test_standing_gate_reset_on_low_speed_stop_and_gap(CuTest * tc)
{
    erg_standing_gate_t g;
    erg_standing_gate_reset(&g);

    /* Assert gate first */
    for (int i = 0; i < 6; i++)
    {
        float v = (i & 1) ? 8.60f : 8.40f;
        erg_standing_gate_update(&g, v, 0.25f, 4.1f);
    }
    CuAssertTrue(tc, erg_standing_gate_is_active(&g));

    /* Dropping below min_speed resets immediately */
    CuAssertTrue(tc, !erg_standing_gate_update(&g, 3.8f, 0.25f, 4.1f));
    CuAssertIntEquals(tc, 0, (int)g.sample_count);
    CuAssertDblEquals(tc, 0.0, (double)g.ema_d2v_sq, 1e-6);

    /* Re-assert, then trigger large time gap (> 0.50 s) -> resets */
    for (int i = 0; i < 6; i++)
    {
        float v = (i & 1) ? 8.60f : 8.40f;
        erg_standing_gate_update(&g, v, 0.25f, 4.1f);
    }
    CuAssertTrue(tc, erg_standing_gate_is_active(&g));
    CuAssertTrue(tc, !erg_standing_gate_update(&g, 8.50f, 0.75f, 4.1f));
    CuAssertIntEquals(tc, 0, (int)g.sample_count);

    /* Requires 3 consecutive valid samples before EMA updates, then 2 ticks above threshold */
    CuAssertTrue(tc, !erg_standing_gate_update(&g, 8.00f, 0.25f, 4.1f));
    CuAssertDblEquals(tc, 0.0, (double)g.ema_d2v_sq, 1e-6);
    CuAssertTrue(tc, !erg_standing_gate_update(&g, 8.50f, 0.25f, 4.1f));
    CuAssertDblEquals(tc, 0.0, (double)g.ema_d2v_sq, 1e-6);
    /* d2v = -1.0 -> d2v^2 = 1.0 -> ema = 0.20 > 0.04, streak = 1 -> not active yet */
    CuAssertTrue(tc, !erg_standing_gate_update(&g, 8.00f, 0.25f, 4.1f));
    CuAssertDblEquals(tc, 0.20, (double)g.ema_d2v_sq, 1e-4);
    /* d2v = +1.0 -> ema = 0.36 > 0.04, streak = 2 -> active */
    CuAssertTrue(tc, erg_standing_gate_update(&g, 8.50f, 0.25f, 4.1f));

    /* Stop (v == 0) and NaN reset cleanly */
    CuAssertTrue(tc, !erg_standing_gate_update(&g, 0.0f, 0.25f, 4.1f));
    CuAssertTrue(tc, !erg_standing_gate_is_active(&g));
    CuAssertTrue(tc, !erg_standing_gate_update(&g, NAN, 0.25f, 4.1f));
    CuAssertTrue(tc, !erg_standing_gate_is_active(&g));
}

static void test_standing_gate_single_spike_and_shift_blanking(CuTest * tc)
{
    erg_standing_gate_t g;
    erg_standing_gate_reset(&g);

    /* Single-tick spike within |d2v| <= 1.5 m/s (d2v = -0.6 -> ema = 0.072 > 0.04) must NOT assert */
    CuAssertTrue(tc, !erg_standing_gate_update(&g, 8.00f, 0.25f, 4.1f));
    CuAssertTrue(tc, !erg_standing_gate_update(&g, 8.30f, 0.25f, 4.1f));
    CuAssertTrue(tc, !erg_standing_gate_update(&g, 8.00f, 0.25f, 4.1f)); /* d2v = -0.6, ema = 0.072 */
    CuAssertIntEquals(tc, 1, (int)g.assert_streak);
    CuAssertTrue(tc, !erg_standing_gate_is_active(&g));

    /* Smooth decay drops streak back to 0 when ema falls below threshold */
    erg_standing_gate_reset(&g);
    g.sample_count  = 2u;
    g.v_prev2_mmps  = 8000u;
    g.v_prev1_mmps  = 8000u;
    g.ema_d2v_sq    = 0.045f;
    g.assert_streak = 1u;
    CuAssertTrue(tc, !erg_standing_gate_update(&g, 8.00f, 0.25f, 4.1f)); /* ema = 0.036 <= 0.04 */
    CuAssertIntEquals(tc, 0, (int)g.assert_streak);
    CuAssertTrue(tc, !erg_standing_gate_is_active(&g));

    /* Discontinuity / gear shift spike (|d2v| > 1.5 m/s) blanks 4 ticks and does NOT spike ema_d2v_sq */
    erg_standing_gate_reset(&g);
    CuAssertTrue(tc, !erg_standing_gate_update(&g, 8.00f, 0.25f, 4.1f));
    CuAssertTrue(tc, !erg_standing_gate_update(&g, 8.00f, 0.25f, 4.1f));
    CuAssertTrue(tc, !erg_standing_gate_update(&g, 9.60f, 0.25f, 4.1f)); /* d2v = +1.6 > 1.5 */
    CuAssertIntEquals(tc, 0, (int)g.assert_streak);
    CuAssertIntEquals(tc, (int)ERG_STANDING_SHIFT_BLANK_TICKS, (int)g.blank_ticks);
    CuAssertDblEquals(tc, 0.0, (double)g.ema_d2v_sq, 1e-6);
    CuAssertTrue(tc, !erg_standing_gate_is_active(&g));

    /* Even heavy standing oscillation is ignored for all 4 blanked ticks */
    CuAssertTrue(tc, !erg_standing_gate_update(&g, 9.80f, 0.25f, 4.1f)); /* blank 4 -> 3 */
    CuAssertTrue(tc, !erg_standing_gate_update(&g, 9.40f, 0.25f, 4.1f)); /* blank 3 -> 2 */
    CuAssertTrue(tc, !erg_standing_gate_update(&g, 9.80f, 0.25f, 4.1f)); /* blank 2 -> 1 */
    CuAssertTrue(tc, !erg_standing_gate_update(&g, 9.40f, 0.25f, 4.1f)); /* blank 1 -> 0 */
    CuAssertIntEquals(tc, 0, (int)g.blank_ticks);
    CuAssertDblEquals(tc, 0.0, (double)g.ema_d2v_sq, 1e-6);
    CuAssertTrue(tc, !erg_standing_gate_is_active(&g));

    /* After blank window, sustained oscillation asserts normally in 2 ticks > threshold */
    CuAssertTrue(tc, !erg_standing_gate_update(&g, 9.80f, 0.25f, 4.1f)); /* d2v = +0.8, d2v^2=0.64, ema=0.128, streak=1 */
    CuAssertTrue(tc, erg_standing_gate_update(&g, 9.40f, 0.25f, 4.1f));  /* d2v = -0.8, ema=0.2304, streak=2 */
    CuAssertTrue(tc, erg_standing_gate_is_active(&g));
}

static void test_standing_gate_explicit_blank_helper(CuTest * tc)
{
    erg_standing_gate_t g;
    erg_standing_gate_reset(&g);

    /* Safe on NULL */
    erg_standing_gate_blank(NULL, 4u);

    /* Assert gate first */
    for (int i = 0; i < 6; i++)
    {
        float v = (i & 1) ? 8.60f : 8.40f;
        erg_standing_gate_update(&g, v, 0.25f, 4.1f);
    }
    CuAssertTrue(tc, erg_standing_gate_is_active(&g));

    /* Explicit blank clears active/assert_streak/ema and holds off for exact ticks count */
    erg_standing_gate_blank(&g, 3u);
    CuAssertTrue(tc, !erg_standing_gate_is_active(&g));
    CuAssertIntEquals(tc, 0, (int)g.assert_streak);
    CuAssertIntEquals(tc, 3, (int)g.blank_ticks);
    CuAssertDblEquals(tc, 0.0, (double)g.ema_d2v_sq, 1e-6);

    /* Shorter blank must not shorten an active longer holdoff */
    erg_standing_gate_blank(&g, 1u);
    CuAssertIntEquals(tc, 3, (int)g.blank_ticks);

    CuAssertTrue(tc, !erg_standing_gate_update(&g, 8.80f, 0.25f, 4.1f)); /* 3 -> 2 */
    CuAssertTrue(tc, !erg_standing_gate_update(&g, 8.20f, 0.25f, 4.1f)); /* 2 -> 1 */
    CuAssertTrue(tc, !erg_standing_gate_update(&g, 8.80f, 0.25f, 4.1f)); /* 1 -> 0 */
    CuAssertIntEquals(tc, 0, (int)g.blank_ticks);

    /* Now resumes detection cleanly */
    CuAssertTrue(tc, !erg_standing_gate_update(&g, 8.20f, 0.25f, 4.1f)); /* streak = 1 */
    CuAssertTrue(tc, erg_standing_gate_update(&g, 8.80f, 0.25f, 4.1f));  /* streak = 2 -> active */
}

CuSuite * cu_getsuite_erg_diag(void)
{
    CuSuite * suite = CuSuiteNew();
    SUITE_ADD_TEST(suite, test_erg_diag_struct_sizes);
    SUITE_ADD_TEST(suite, test_erg_diag_golden_vector_1);
    SUITE_ADD_TEST(suite, test_erg_diag_golden_vector_2);
    SUITE_ADD_TEST(suite, test_erg_diag_golden_vector_3_clamping);
    SUITE_ADD_TEST(suite, test_standing_gate_steady_and_ramp_no_trigger);
    SUITE_ADD_TEST(suite, test_standing_gate_trigger_hysteresis_and_release);
    SUITE_ADD_TEST(suite, test_standing_gate_reset_on_low_speed_stop_and_gap);
    SUITE_ADD_TEST(suite, test_standing_gate_single_spike_and_shift_blanking);
    SUITE_ADD_TEST(suite, test_standing_gate_explicit_blank_helper);
    return suite;
}
