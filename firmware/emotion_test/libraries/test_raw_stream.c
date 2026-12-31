#include <stdbool.h>
#include <stdint.h>
#include <string.h>
#include "cutest/CuTest.h"
#include "raw_stream.h"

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

static void test_raw_stream_golden_vector_f8(CuTest * tc)
{
    uint8_t out[RAW_STREAM_MAX_PKT_LEN];
    const uint16_t dt[3] = { 225u, 228u, 65535u };
    const uint8_t expected[10] = {
        0xF8u, 0x07u, 0x83u, 0x03u,
        0xE1u, 0x00u, 0xE4u, 0x00u, 0xFFu, 0xFFu
    };

    uint8_t len = raw_stream_encode_f8(7u, true, 3u, dt, 3u, out);
    CuAssertIntEquals(tc, 10, (int)len);
    assert_bytes_eq(tc, expected, out, 10u);

    /* Count > 8 clamps to 8 (20 bytes max), NULL samples -> 0 count (4 bytes) */
    const uint16_t nine[9] = { 1, 2, 3, 4, 5, 6, 7, 8, 9 };
    len = raw_stream_encode_f8(0u, false, 0u, nine, 9u, out);
    CuAssertIntEquals(tc, 20, (int)len);
    CuAssertIntEquals(tc, 0x08, (int)out[2]);

    len = raw_stream_encode_f8(1u, false, 0u, NULL, 5u, out);
    CuAssertIntEquals(tc, 4, (int)len);
    CuAssertIntEquals(tc, 0x00, (int)out[2]);
}

static void test_raw_stream_golden_vector_f9(CuTest * tc)
{
    uint8_t out[RAW_STREAM_MAX_PKT_LEN];
    const int8_t samples[4] = { 0, 16, -32, 64 };
    const uint8_t expected[8] = {
        0xF9u, 0x13u, 0x04u, 0x00u,
        0x00u, 0x10u, 0xE0u, 0x40u
    };

    uint8_t len = raw_stream_encode_f9(19u, false,
                                       RAW_ACCEL_ODR_50HZ,
                                       RAW_ACCEL_FS_2G,
                                       RAW_ACCEL_AXIS_X,
                                       samples, 4u, out);
    CuAssertIntEquals(tc, 8, (int)len);
    assert_bytes_eq(tc, expected, out, 8u);

    /* Overrun bit + Y-axis (0x04) + 100 Hz (0x10) + +/-4g (0x01) = 0x15 */
    len = raw_stream_encode_f9(255u, true,
                               RAW_ACCEL_ODR_100HZ,
                               RAW_ACCEL_FS_4G,
                               RAW_ACCEL_AXIS_Y,
                               samples, 4u, out);
    CuAssertIntEquals(tc, 8, (int)len);
    CuAssertIntEquals(tc, 0xFF, (int)out[1]);
    CuAssertIntEquals(tc, 0x84, (int)out[2]);
    CuAssertIntEquals(tc, 0x15, (int)out[3]);

    /* Count > 16 clamps to 16 (20 bytes max) */
    int8_t twenty[20];
    memset(twenty, 7, sizeof(twenty));
    len = raw_stream_encode_f9(0u, false, 0u, 0u, 0u, twenty, 20u, out);
    CuAssertIntEquals(tc, 20, (int)len);
    CuAssertIntEquals(tc, 0x10, (int)out[2]);
}

static void test_raw_tick_ring_first_tick_guard_and_24bit_saturation(CuTest * tc)
{
    raw_tick_ring_t ring;
    uint8_t pkt[RAW_STREAM_MAX_PKT_LEN];
    uint8_t n = 0u, ovr = 0u;

    /* Disabled ring ignores pushes */
    raw_tick_ring_stop(&ring);
    raw_tick_ring_push_isr(&ring, 1000u);
    raw_tick_ring_push_isr(&ring, 1225u);
    CuAssertIntEquals(tc, 0, (int)raw_tick_ring_count(&ring));

    /* Start arms have_prev = false -> tick #0 only seeds prev_rtc */
    raw_tick_ring_start(&ring);
    CuAssertTrue(tc, raw_tick_ring_is_enabled(&ring));
    raw_tick_ring_push_isr(&ring, 0xFFFFF0u);
    CuAssertIntEquals(tc, 0, (int)raw_tick_ring_count(&ring));

    /* Tick #1 wraps 24-bit RTC1 counter: (0x0000D1 - 0xFFFFF0) & 0xFFFFFF = 225 */
    raw_tick_ring_push_isr(&ring, 0x0000D1u);
    /* Tick #2: +228 ticks */
    raw_tick_ring_push_isr(&ring, 0x0000D1u + 228u);
    /* Tick #3: >= 2.0 s pause (100,000 ticks >= 0xFFFF) saturates to 0xFFFF */
    raw_tick_ring_push_isr(&ring, 0x0000D1u + 228u + 100000u);

    CuAssertIntEquals(tc, 3, (int)raw_tick_ring_count(&ring));

    /* Non-partial pop waits for >= 8 intervals */
    CuAssertIntEquals(tc, 0, (int)raw_tick_ring_pop_packet(&ring, false, pkt, &n, &ovr));

    /* Partial pop emits all 3 intervals cleanly */
    uint8_t len = raw_tick_ring_pop_packet(&ring, true, pkt, &n, &ovr);
    CuAssertIntEquals(tc, 10, (int)len);
    CuAssertIntEquals(tc, 3, (int)n);
    CuAssertIntEquals(tc, 0, (int)ovr);
    const uint8_t exp[10] = {
        0xF8u, 0x00u, 0x03u, 0x00u,
        0xE1u, 0x00u, 0xE4u, 0x00u, 0xFFu, 0xFFu
    };
    assert_bytes_eq(tc, exp, pkt, 10u);
    CuAssertIntEquals(tc, 0, (int)raw_tick_ring_count(&ring));
}

static void test_raw_tick_ring_wrap_overflow_and_tx_drop(CuTest * tc)
{
    raw_tick_ring_t ring;
    uint8_t pkt[RAW_STREAM_MAX_PKT_LEN];
    uint8_t n = 0u, ovr = 0u;
    uint32_t rtc = 1000u;

    raw_tick_ring_start(&ring);
    raw_tick_ring_push_isr(&ring, rtc); /* seed */

    /* Push & pop 120 intervals across >2 full wraps of 48-entry ring without overflow */
    uint8_t expected_seq = 0u;
    for (uint16_t k = 1u; k <= 120u; k++)
    {
        rtc = (rtc + (uint32_t)(200u + k)) & 0xFFFFFFu;
        raw_tick_ring_push_isr(&ring, rtc);
        if ((k % 8u) == 0u)
        {
            uint8_t len = raw_tick_ring_pop_packet(&ring, false, pkt, &n, &ovr);
            CuAssertIntEquals(tc, 20, (int)len);
            CuAssertIntEquals(tc, 8, (int)n);
            CuAssertIntEquals(tc, 0, (int)ovr);
            CuAssertIntEquals(tc, (int)expected_seq++, (int)pkt[1]);
            CuAssertIntEquals(tc, 0x08, (int)pkt[2]);
            /* Verify last interval in batch matches 200 + k */
            uint16_t last_dt = (uint16_t)pkt[18] | ((uint16_t)pkt[19] << 8u);
            CuAssertIntEquals(tc, (int)(200u + k), (int)last_dt);
        }
    }

    /* Force ring overflow: capacity 48 holds 47 usable slots -> push 50 -> 3 dropped */
    for (int i = 0; i < 50; i++)
    {
        rtc = (rtc + 250u) & 0xFFFFFFu;
        raw_tick_ring_push_isr(&ring, rtc);
    }
    CuAssertIntEquals(tc, 47, (int)raw_tick_ring_count(&ring));

    uint8_t len = raw_tick_ring_pop_packet(&ring, false, pkt, &n, &ovr);
    CuAssertIntEquals(tc, 20, (int)len);
    CuAssertIntEquals(tc, 8, (int)n);
    CuAssertIntEquals(tc, 3, (int)ovr);
    CuAssertIntEquals(tc, 0x88, (int)pkt[2]); /* bit7 overflow | 8 samples */
    CuAssertIntEquals(tc, 3, (int)pkt[3]);

    /* Simulate BLE TX backpressure dropping that packet: roll n + ovr (11) into next packet */
    raw_tick_ring_record_drop(&ring, (uint16_t)n + (uint16_t)ovr);
    len = raw_tick_ring_pop_packet(&ring, false, pkt, &n, &ovr);
    CuAssertIntEquals(tc, 20, (int)len);
    CuAssertIntEquals(tc, 0x88, (int)pkt[2]);
    CuAssertIntEquals(tc, 11, (int)pkt[3]);

    /* Next packet has clean overflow flag */
    len = raw_tick_ring_pop_packet(&ring, false, pkt, &n, &ovr);
    CuAssertIntEquals(tc, 20, (int)len);
    CuAssertIntEquals(tc, 0x08, (int)pkt[2]);
    CuAssertIntEquals(tc, 0, (int)pkt[3]);

    /* Overflow counter saturates cleanly at 255 */
    raw_tick_ring_record_drop(&ring, 300u);
    len = raw_tick_ring_pop_packet(&ring, true, pkt, &n, &ovr);
    CuAssertTrue(tc, len >= 4u);
    CuAssertIntEquals(tc, 255, (int)pkt[3]);
    CuAssertTrue(tc, (pkt[2] & 0x80u) != 0u);
}

static void test_raw_stream_idle_auto_stop_timeout(CuTest * tc)
{
    uint16_t idle_ticks = 0u;

    /* Inactive stream never triggers and resets counter */
    idle_ticks = 100u;
    CuAssertTrue(tc, !raw_stream_idle_tick_4hz(&idle_ticks, false, false));
    CuAssertIntEquals(tc, 0, (int)idle_ticks);

    /* 479 idle ticks (119.75 s) do not trigger yet */
    for (uint16_t i = 0u; i < RAW_STREAM_IDLE_TIMEOUT_TICKS - 1u; i++)
    {
        CuAssertTrue(tc, !raw_stream_idle_tick_4hz(&idle_ticks, true, false));
    }
    CuAssertIntEquals(tc, (int)(RAW_STREAM_IDLE_TIMEOUT_TICKS - 1u), (int)idle_ticks);

    /* Motion resets counter cleanly */
    CuAssertTrue(tc, !raw_stream_idle_tick_4hz(&idle_ticks, true, true));
    CuAssertIntEquals(tc, 0, (int)idle_ticks);

    /* Exactly 480 consecutive idle ticks (120.0 s) triggers auto-stop and resets counter */
    for (uint16_t i = 0u; i < RAW_STREAM_IDLE_TIMEOUT_TICKS - 1u; i++)
    {
        CuAssertTrue(tc, !raw_stream_idle_tick_4hz(&idle_ticks, true, false));
    }
    CuAssertTrue(tc, raw_stream_idle_tick_4hz(&idle_ticks, true, false));
    CuAssertIntEquals(tc, 0, (int)idle_ticks);
}

static void test_raw_stream_quiet_subtick_and_drain_math(CuTest * tc)
{
    /* Sub-tick 0 carries 0x2A63/0x2AD2/0xF1; sub-tick 2 carries 0xF6/0xF7.
     * Raw stream draining runs ONLY on quiet sub-ticks 1 and 3. */
    CuAssertTrue(tc, !raw_stream_is_quiet_subtick(0u));
    CuAssertTrue(tc, raw_stream_is_quiet_subtick(1u));
    CuAssertTrue(tc, !raw_stream_is_quiet_subtick(2u));
    CuAssertTrue(tc, raw_stream_is_quiet_subtick(3u));
    CuAssertTrue(tc, !raw_stream_is_quiet_subtick(4u));

    /* Verify 2-packet quiet-tick drain min-samples policy across 50 Hz (25 samples / 500 ms). */
    CuAssertIntEquals(tc, 2, (int)RAW_ACCEL_QUIET_DRAIN_MAX_PKTS);
    CuAssertIntEquals(tc, 12, (int)raw_accel_drain_min_for_pass(0u));
    CuAssertIntEquals(tc, 1, (int)raw_accel_drain_min_for_pass(1u));
}

CuSuite * cu_getsuite_raw_stream(void)
{
    CuSuite * suite = CuSuiteNew();
    SUITE_ADD_TEST(suite, test_raw_stream_golden_vector_f8);
    SUITE_ADD_TEST(suite, test_raw_stream_golden_vector_f9);
    SUITE_ADD_TEST(suite, test_raw_tick_ring_first_tick_guard_and_24bit_saturation);
    SUITE_ADD_TEST(suite, test_raw_tick_ring_wrap_overflow_and_tx_drop);
    SUITE_ADD_TEST(suite, test_raw_stream_idle_auto_stop_timeout);
    SUITE_ADD_TEST(suite, test_raw_stream_quiet_subtick_and_drain_math);
    return suite;
}
