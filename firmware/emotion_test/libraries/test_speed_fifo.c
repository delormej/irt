#include <stddef.h>
#include <stdint.h>
#include "cutest/CuTest.h"
#include "speed_event_fifo.h"

typedef struct
{
    uint32_t seq;
} test_item_t;

static void test_fifo_empty_and_partial_fill(CuTest* tc)
{
    test_item_t buf[SPEED_EVENT_CACHE_SIZE];
    event_fifo_t fifo = speed_event_fifo_init((uint8_t*)buf, sizeof(test_item_t));

    CuAssertIntEquals(tc, 0, fifo.count);
    CuAssertIntEquals(tc, 0, ((test_item_t*)speed_event_fifo_get(&fifo))->seq);
    CuAssertIntEquals(tc, 0, ((test_item_t*)speed_event_fifo_oldest(&fifo, 5))->seq);

    // Put 1 item: both get and oldest(any) return that item.
    test_item_t item = { .seq = 100 };
    speed_event_fifo_put(&fifo, (uint8_t*)&item);
    CuAssertIntEquals(tc, 1, fifo.count);
    CuAssertIntEquals(tc, 100, ((test_item_t*)speed_event_fifo_get(&fifo))->seq);
    CuAssertIntEquals(tc, 100, ((test_item_t*)speed_event_fifo_oldest(&fifo, 0))->seq);
    CuAssertIntEquals(tc, 100, ((test_item_t*)speed_event_fifo_oldest(&fifo, 1))->seq);
    CuAssertIntEquals(tc, 100, ((test_item_t*)speed_event_fifo_oldest(&fifo, 12))->seq);

    // Put 4 more items (total 5: seq 100..104).
    for (uint32_t i = 101; i <= 104; i++)
    {
        item.seq = i;
        speed_event_fifo_put(&fifo, (uint8_t*)&item);
    }
    CuAssertIntEquals(tc, 5, fifo.count);
    CuAssertIntEquals(tc, 104, ((test_item_t*)speed_event_fifo_get(&fifo))->seq);
    CuAssertIntEquals(tc, 103, ((test_item_t*)speed_event_fifo_oldest(&fifo, 1))->seq);
    CuAssertIntEquals(tc, 100, ((test_item_t*)speed_event_fifo_oldest(&fifo, 4))->seq);
    // Asking further back than count-1 clamps to oldest valid entry (100), not zeroed slot.
    CuAssertIntEquals(tc, 100, ((test_item_t*)speed_event_fifo_oldest(&fifo, 10))->seq);
    CuAssertIntEquals(tc, 100, ((test_item_t*)speed_event_fifo_oldest(&fifo, 255))->seq);
}

static void test_fifo_clamp_full_and_ge_16(CuTest* tc)
{
    test_item_t buf[SPEED_EVENT_CACHE_SIZE];
    event_fifo_t fifo = speed_event_fifo_init((uint8_t*)buf, sizeof(test_item_t));

    // Fill with 20 items (seq 1..20). Last 16 in buffer are 5..20.
    for (uint32_t i = 1; i <= 20; i++)
    {
        test_item_t item = { .seq = i };
        speed_event_fifo_put(&fifo, (uint8_t*)&item);
    }

    CuAssertIntEquals(tc, SPEED_EVENT_CACHE_SIZE, fifo.count);
    CuAssertIntEquals(tc, 20, ((test_item_t*)speed_event_fifo_get(&fifo))->seq);
    CuAssertIntEquals(tc, 19, ((test_item_t*)speed_event_fifo_oldest(&fifo, 1))->seq);
    CuAssertIntEquals(tc, 5, ((test_item_t*)speed_event_fifo_oldest(&fifo, 15))->seq);
    // events >= 16 must clamp to 15 (oldest valid), NOT wrap around to newest (20)!
    CuAssertIntEquals(tc, 5, ((test_item_t*)speed_event_fifo_oldest(&fifo, 16))->seq);
    CuAssertIntEquals(tc, 5, ((test_item_t*)speed_event_fifo_oldest(&fifo, 24))->seq);
    CuAssertIntEquals(tc, 5, ((test_item_t*)speed_event_fifo_oldest(&fifo, 255))->seq);
}

static void test_fifo_write_index_rollover_255(CuTest* tc)
{
    test_item_t buf[SPEED_EVENT_CACHE_SIZE];
    event_fifo_t fifo = speed_event_fifo_init((uint8_t*)buf, sizeof(test_item_t));

    // Push 300 items so uint8_t write_index wraps past 255 -> 0 -> 44.
    for (uint32_t i = 1; i <= 300; i++)
    {
        test_item_t item = { .seq = i };
        speed_event_fifo_put(&fifo, (uint8_t*)&item);

        // Verify right across the 255->0 boundary and every step.
        if (i >= 250 && i <= 265)
        {
            CuAssertIntEquals(tc, SPEED_EVENT_CACHE_SIZE, fifo.count);
            CuAssertIntEquals(tc, (int)i, (int)((test_item_t*)speed_event_fifo_get(&fifo))->seq);
            CuAssertIntEquals(tc, (int)(i - 1), (int)((test_item_t*)speed_event_fifo_oldest(&fifo, 1))->seq);
            CuAssertIntEquals(tc, (int)(i - 15), (int)((test_item_t*)speed_event_fifo_oldest(&fifo, 15))->seq);
            CuAssertIntEquals(tc, (int)(i - 15), (int)((test_item_t*)speed_event_fifo_oldest(&fifo, 20))->seq);
        }
    }

    CuAssertIntEquals(tc, 300, (int)((test_item_t*)speed_event_fifo_get(&fifo))->seq);
    CuAssertIntEquals(tc, 285, (int)((test_item_t*)speed_event_fifo_oldest(&fifo, 15))->seq);
}

CuSuite* cu_getsuite_speed_fifo()
{
    CuSuite* suite = CuSuiteNew();
    SUITE_ADD_TEST(suite, test_fifo_empty_and_partial_fill);
    SUITE_ADD_TEST(suite, test_fifo_clamp_full_and_ge_16);
    SUITE_ADD_TEST(suite, test_fifo_write_index_rollover_255);
    return suite;
}
