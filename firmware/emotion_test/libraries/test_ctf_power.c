
#include <stdio.h>
#include <stdint.h>
#include "cutest/CuTest.h"
#include "ctf_power.h"
#include "ctf_offset.h"
#include "power283.h"

static void init_ctf_offset()
{
    // Send 10 calibration pages which sets the Offset to 590.
    static const uint8_t page[] = { 0x01, 0x10, 0x01, 0x00, 0x00, 0x00, 0x02, 0x4E };
    for (int i = 0; i < 10; i++)
        ctf_set_calibration_page((ant_bp_ctf_calibration_t*)page);
}

static int init()
{
    init_ctf_offset();

    // Power must be calculated based on current message and a previous message.
    static const uint8_t previous_page[] = { 0x20, 0xD5, 0x00, 0xD5, 0xD6, 0x61, 0x79, 0xAE };
    static const uint8_t current_page[] = { 0x20, 0xD6, 0x00, 0xD5, 0xDC, 0x84, 0x7C, 0x36 };
    
    ctf_set_main_page((ant_bp_ctf_t*)previous_page);
    ctf_set_main_page((ant_bp_ctf_t*)current_page);
    
    return 0;
}

static void test_ctf_in_use(CuTest* tc)
{
    CuAssertTrue(tc, ctf_power_in_use());
}

static void test_ctf_get_average_power(CuTest* tc)
{
    // TODO: Add a bunch of additional power records, to create a 3??? second average??
    int16_t watts = ctf_get_average_power(3);
    CuAssertTrue(tc, watts == 89);
}

static void test_ctf_get_average_power_rollover(CuTest* tc)
{
    const uint8_t AVERAGE_SECONDS = 3;
    int16_t average_watts = 0, instant_watts = 0; 
    uint16_t rows = sizeof(power_283_pages) / sizeof(power_283_pages[0]);
    
    // Re-initialize offset, which has the side-effect of also starting a new sequence
    // of ctf_main_page events as these are no cohesive with the first 2 in the queue.
    init_ctf_offset();

    // This should test an event series where there is a rollover in one or more of
    // the data fields in the ctf main data page.
    for (uint16_t i = 0; i < rows; i++)
    {
        if (power_283_pages[i][0] == 0x20)
        {
            ctf_set_main_page((ant_bp_ctf_t*)power_283_pages[i]);
            if (ctf_get_power(&instant_watts) == CTF_SUCCESS)
            {
                average_watts = ctf_get_average_power(AVERAGE_SECONDS);                      
                (void)average_watts;
            }
        }
        else if (power_283_pages[i][0] == 0x01)
        {
            ctf_set_calibration_page((ant_bp_ctf_calibration_t*)power_283_pages[i]);
        }
    }
}

static void test_ctf_get_power(CuTest* tc)
{
    int16_t watts;
    uint32_t err = ctf_get_power(&watts);
    CuAssertTrue(tc, err == CTF_SUCCESS && watts == 89);
}

static void test_ctf_get_offset(CuTest* tc)
{
    CuAssertTrue(tc, getCtfOffset()==590);
}

static void test_ctf_empty_fifo_and_reset(CuTest* tc)
{
    ctf_avg_power_reset();
    CuAssertIntEquals(tc, 0, ctf_avg_power_samples());
    CuAssertIntEquals(tc, 0, ctf_get_average_power(3));

    int16_t watts = -1;
    CuAssertIntEquals(tc, CTF_NO_EVENTS, (int)ctf_get_power(&watts));

    // Single sample is still insufficient for a delta.
    static const uint8_t one_page[] = { 0x20, 0x10, 0x00, 0xD5, 0x10, 0x00, 0x20, 0x00 };
    ctf_set_main_page((ant_bp_ctf_t*)one_page);
    CuAssertIntEquals(tc, 1, ctf_avg_power_samples());
    CuAssertIntEquals(tc, 0, ctf_get_average_power(3));
    CuAssertIntEquals(tc, CTF_NO_EVENTS, (int)ctf_get_power(&watts));
}

static void test_ctf_uint8_and_uint16_rollover_exact(CuTest* tc)
{
    init_ctf_offset();

    // Baseline in init() has:
    //   delta_events = 0xD6 - 0xD5 = 1
    //   delta_time   = 0xDC84 - 0xD661 = 0x0623 (1571)
    //   delta_ticks  = 0x7C36 - 0x79AE = 0x0288 (648)
    //   slope        = 0x00D5 (213), offset = 590 -> 89 W.
    // Construct pages that cross 0xFF -> 0x00 (event_count) and 0xFFFF -> 0x0000 (timestamp & ticks)
    // with the exact same deltas.
    //   prev_time  = 0xFFE0, curr_time  = (uint16_t)(0xFFE0 + 0x0623) = 0x0603
    //   prev_ticks = 0xFF00, curr_ticks = (uint16_t)(0xFF00 + 0x0288) = 0x0188
    static const uint8_t prev_roll[] = { 0x20, 0xFF, 0x00, 0xD5, 0xFF, 0xE0, 0xFF, 0x00 };
    static const uint8_t curr_roll[] = { 0x20, 0x00, 0x00, 0xD5, 0x06, 0x03, 0x01, 0x88 };

    ctf_set_main_page((ant_bp_ctf_t*)prev_roll);
    ctf_set_main_page((ant_bp_ctf_t*)curr_roll);

    int16_t watts = 0;
    CuAssertIntEquals(tc, CTF_SUCCESS, (int)ctf_get_power(&watts));
    CuAssertIntEquals(tc, 89, watts);
    CuAssertIntEquals(tc, 89, ctf_get_average_power(3));

    // Also verify multi-event rollover across 0xFE -> 0x02 (delta_events = 4, 4x time & ticks).
    //   delta_time  = 4 * 0x0623 = 0x188C -> prev = 0xF800, curr = 0x108C
    //   delta_ticks = 4 * 0x0288 = 0x0A20 -> prev = 0xFC00, curr = 0x0620
    ctf_avg_power_reset();
    static const uint8_t prev_multi[] = { 0x20, 0xFE, 0x00, 0xD5, 0xF8, 0x00, 0xFC, 0x00 };
    static const uint8_t curr_multi[] = { 0x20, 0x02, 0x00, 0xD5, 0x10, 0x8C, 0x06, 0x20 };
    ctf_set_main_page((ant_bp_ctf_t*)prev_multi);
    ctf_set_main_page((ant_bp_ctf_t*)curr_multi);

    CuAssertIntEquals(tc, CTF_SUCCESS, (int)ctf_get_power(&watts));
    CuAssertIntEquals(tc, 89, watts);
    CuAssertIntEquals(tc, 89, ctf_get_average_power(3));
}

static void make_ctf_page(uint8_t out[8], uint8_t event_count, uint16_t slope,
                          uint16_t timestamp, uint16_t ticks)
{
    out[0] = 0x20u;
    out[1] = event_count;
    out[2] = (uint8_t)((slope >> 8) & 0xFFu);
    out[3] = (uint8_t)(slope & 0xFFu);
    out[4] = (uint8_t)((timestamp >> 8) & 0xFFu);
    out[5] = (uint8_t)(timestamp & 0xFFu);
    out[6] = (uint8_t)((ticks >> 8) & 0xFFu);
    out[7] = (uint8_t)(ticks & 0xFFu);
}

static void test_ctf_get_average_power_window_time_based(CuTest* tc)
{
    init_ctf_offset();
    ctf_avg_power_reset();

    float avg_w = -1.0f;
    float span_s = -1.0f;

    // Empty / 1-sample / seconds == 0 rejected.
    CuAssertTrue(tc, !ctf_get_average_power_window(3u, &avg_w, &span_s));
    CuAssertTrue(tc, !ctf_get_average_power_window(0u, &avg_w, &span_s));

    // Push 10 packets at 0.80 s intervals (1600 ticks @ 1/2000 s each, 1.25 Hz):
    // First 6 intervals at ~89 W (dt=1600, ticks=659), last 3 intervals at ~220 W.
    // Known slope = 213 (21.3 Hz/Nm), offset = 590 Hz.
    // For cadence = 75 RPM (dt = 1600 = 0.80 s/rev), torque_freq = ticks / 0.80 - 590:
    //   ticks = 660 -> tf = 825 - 590 = 235 -> torque = 235 / 21 = 11.19 Nm -> P = 11.19 * 75 * pi/30 = 87.9 -> 88 W
    //   ticks = 950 -> tf = 1187.5 - 590 = 597.5 -> torque = 597.5 / 21 = 28.45 Nm -> P = 28.45 * 75 * pi/30 = 223.5 -> 223 W
    uint8_t ev = 0xFAu; // crosses 0xFF -> 0x00 rollover too
    uint16_t ts = 0xE000u; // crosses 0xFFFF -> 0x0000 rollover too
    uint16_t ticks = 0xF000u;
    uint8_t page[8];

    for (int k = 0; k < 10; k++)
    {
        if (k > 0)
        {
            ev = (uint8_t)(ev + 1u);
            ts = (uint16_t)(ts + 1600u);
            ticks = (uint16_t)(ticks + ((k <= 6) ? 660u : 950u));
        }
        make_ctf_page(page, ev, 213u, ts, ticks);
        ctf_set_main_page((ant_bp_ctf_t*)page);
    }

    // Request 3 s window -> selects last 3 intervals (3 * 0.80 s = 2.40 s = 4800 ticks <= 6125),
    // NOT 4 intervals (3.20 s = 6400 > 6125). All 3 intervals are ~223 W!
    CuAssertTrue(tc, ctf_get_average_power_window(3u, &avg_w, &span_s));
    CuAssertDblEquals(tc, 2.40, span_s, 1e-4);
    CuAssertDblEquals(tc, 223.0, avg_w, 2.0);
    CuAssertIntEquals(tc, (int)avg_w, ctf_get_average_power(3u));

    // Single-interval fallback: 2 samples 3.142 s apart (6284 ticks: > 6125, <= 8000) still succeeds.
    ctf_avg_power_reset();
    static const uint8_t prev_multi[] = { 0x20, 0xFE, 0x00, 0xD5, 0xF8, 0x00, 0xFC, 0x00 };
    static const uint8_t curr_multi[] = { 0x20, 0x02, 0x00, 0xD5, 0x10, 0x8C, 0x06, 0x20 };
    ctf_set_main_page((ant_bp_ctf_t*)prev_multi);
    ctf_set_main_page((ant_bp_ctf_t*)curr_multi);
    CuAssertTrue(tc, ctf_get_average_power_window(3u, &avg_w, &span_s));
    CuAssertDblEquals(tc, 89.0, avg_w, 0.5);
    CuAssertDblEquals(tc, 6284.0 / 2000.0, span_s, 1e-4);

    // 2 samples 4.5 s apart (9000 ticks > 8000) rejected for seconds == 3.
    ctf_avg_power_reset();
    make_ctf_page(page, 1u, 213u, 1000u, 1000u);
    ctf_set_main_page((ant_bp_ctf_t*)page);
    make_ctf_page(page, 2u, 213u, 10000u, 2000u);
    ctf_set_main_page((ant_bp_ctf_t*)page);
    CuAssertTrue(tc, !ctf_get_average_power_window(3u, &avg_w, &span_s));
}

static void test_ctf_duplicates_ignored_and_clear_resets_in_use(CuTest* tc)
{
    init_ctf_offset();
    ctf_avg_power_reset();

    uint8_t p1[8];
    uint8_t p2[8];
    make_ctf_page(p1, 0x10u, 213u, 1000u, 2000u);
    make_ctf_page(p2, 0x11u, 213u, 2600u, 2660u);

    CuAssertTrue(tc, ctf_set_main_page((ant_bp_ctf_t*)p1));
    CuAssertIntEquals(tc, 1, ctf_avg_power_samples());

    // Exact duplicate of p1 must be ignored.
    CuAssertTrue(tc, !ctf_set_main_page((ant_bp_ctf_t*)p1));
    CuAssertIntEquals(tc, 1, ctf_avg_power_samples());

    // Advancing event/timestamp accepted; duplicate of p2 ignored.
    CuAssertTrue(tc, ctf_set_main_page((ant_bp_ctf_t*)p2));
    CuAssertIntEquals(tc, 2, ctf_avg_power_samples());
    CuAssertTrue(tc, !ctf_set_main_page((ant_bp_ctf_t*)p2));
    CuAssertIntEquals(tc, 2, ctf_avg_power_samples());

    // ctf_clear() clears ctf_in_use and empties the FIFO.
    CuAssertTrue(tc, ctf_power_in_use());
    ctf_clear();
    CuAssertTrue(tc, !ctf_power_in_use());
    CuAssertIntEquals(tc, 0, ctf_avg_power_samples());
}

CuSuite* cu_getsuite_ctf_power()
{
    init();

    CuSuite* suite = CuSuiteNew();
    SUITE_ADD_TEST(suite, test_ctf_in_use);
    SUITE_ADD_TEST(suite, test_ctf_get_offset);
    SUITE_ADD_TEST(suite, test_ctf_get_power);
    SUITE_ADD_TEST(suite, test_ctf_get_average_power);
    SUITE_ADD_TEST(suite, test_ctf_get_average_power_rollover);
    SUITE_ADD_TEST(suite, test_ctf_empty_fifo_and_reset);
    SUITE_ADD_TEST(suite, test_ctf_uint8_and_uint16_rollover_exact);
    SUITE_ADD_TEST(suite, test_ctf_get_average_power_window_time_based);
    SUITE_ADD_TEST(suite, test_ctf_duplicates_ignored_and_clear_resets_in_use);

    return suite;
}