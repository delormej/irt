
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
    const uint16_t EXPECTED_WATTS = 98;
    const uint8_t AVERAGE_SECONDS = 3;
    int16_t average_watts, instant_watts = 0; 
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
                // printf("%d, %d\n", instant_watts, average_watts);
                // if (average_watts > instant_watts + 20 ||
                //         average_watts < instant_watts - 20)
                // {
                //     printf("difference\r\n");
                // }
            }
        }
        else if (power_283_pages[i][0] == 0x01)
        {
            ctf_set_calibration_page((ant_bp_ctf_calibration_t*)power_283_pages[i]);
        }

        // if (watts != 0 && (watts > EXPECTED_WATTS + 50 || watts < EXPECTED_WATTS - 50))
        //     CuFail(tc, "Watts outside of expected 98." );
    }
    //CuAssertTrue(tc, watts == 98);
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

    return suite;
}