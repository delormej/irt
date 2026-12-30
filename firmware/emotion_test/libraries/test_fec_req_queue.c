#include <stddef.h>
#include <stdint.h>
#include <stdbool.h>
#include "cutest/CuTest.h"
#include "fec_req_queue.h"

static void make_page70(uint8_t payload[8], uint8_t tx_resp, uint8_t req_page, uint8_t cmd_type)
{
    payload[0] = 0x46u; /* Page 70 */
    payload[1] = 0xFFu;
    payload[2] = 0xFFu;
    payload[3] = 0xFFu;
    payload[4] = 0xFFu;
    payload[5] = tx_resp;
    payload[6] = req_page;
    payload[7] = cmd_type;
}

static void test_struct_size_52_bytes(CuTest *tc)
{
    CuAssertIntEquals(tc, 3, (int)sizeof(fec_req_entry_t));
    CuAssertIntEquals(tc, 52, (int)sizeof(fec_req_queue_t));
}

static void test_supported_pages_and_rejection(CuTest *tc)
{
    static const uint8_t supported[] = { 80u, 81u, 54u, 55u, 50u, 51u, 71u, 82u, 0xF2u, 0xF3u, 0xF4u, 0xF5u, 0xF6u, 0xF7u };
    static const uint8_t unsupported[] = { 0u, 16u, 25u, 48u, 49u, 70u, 83u, 0xF0u, 0xF8u, 0xFFu };
    fec_req_queue_t q;
    uint8_t payload[8];

    fec_req_queue_init(&q);

    for (size_t i = 0; i < sizeof(supported); i++) {
        CuAssertTrue(tc, fec_req_page_is_supported(supported[i]));
        CuAssertTrue(tc, fec_req_queue_enqueue(&q, supported[i], 1u));
    }
    CuAssertIntEquals(tc, 14, q.count);
    CuAssertIntEquals(tc, 0, q.dropped);

    for (size_t i = 0; i < sizeof(unsupported); i++) {
        CuAssertTrue(tc, !fec_req_page_is_supported(unsupported[i]));
        CuAssertTrue(tc, !fec_req_queue_enqueue(&q, unsupported[i], 1u));
    }
    CuAssertIntEquals(tc, 14, q.count);
    CuAssertIntEquals(tc, 0, q.dropped);

    /* Confirm Page 0x46 (Page 70) request for 0xF4 enqueues cleanly. */
    fec_req_queue_init(&q);
    make_page70(payload, 0x82u, 0xF4u, FEC_REQ_CMD_DATA_PAGE);
    CuAssertTrue(tc, fec_req_queue_enqueue_page70(&q, payload));
    CuAssertIntEquals(tc, 1, q.count);
    CuAssertIntEquals(tc, 0xF4, q.entries[q.head].page_number);
    CuAssertIntEquals(tc, 2, q.entries[q.head].tx_remaining);

    /* Confirm Page 0x46 (Page 70) request for 0xF5 enqueues cleanly. */
    fec_req_queue_init(&q);
    make_page70(payload, 0x81u, 0xF5u, FEC_REQ_CMD_DATA_PAGE);
    CuAssertTrue(tc, fec_req_queue_enqueue_page70(&q, payload));
    CuAssertIntEquals(tc, 1, q.count);
    CuAssertIntEquals(tc, 0xF5, q.entries[q.head].page_number);
    CuAssertIntEquals(tc, 1, q.entries[q.head].tx_remaining);

    /* Confirm Page 0x46 (Page 70) requests for 0xF6 and 0xF7 enqueue cleanly. */
    fec_req_queue_init(&q);
    make_page70(payload, 0x81u, 0xF6u, FEC_REQ_CMD_DATA_PAGE);
    CuAssertTrue(tc, fec_req_queue_enqueue_page70(&q, payload));
    make_page70(payload, 0x82u, 0xF7u, FEC_REQ_CMD_DATA_PAGE);
    CuAssertTrue(tc, fec_req_queue_enqueue_page70(&q, payload));
    CuAssertIntEquals(tc, 2, q.count);
    CuAssertIntEquals(tc, 0xF6, q.entries[q.head].page_number);
    CuAssertIntEquals(tc, 0xF7, q.entries[(q.head + 1u) & FEC_REQ_QUEUE_MASK].page_number);

    /* Confirm Page 0x46 (Page 70) request decoding for 0x52 (Battery Status). */
    static const struct {
        uint8_t tx_resp;
        uint8_t expected_tx;
    } page52_cases[] = {
        { 0x80u, 1u }, /* Exact PWA on-connect frame */
        { 0x00u, 1u },
        { 0x81u, 1u },
        { 0x82u, 2u },
        { 0x03u, 3u },
        { 0x83u, 3u },
        { 0xFFu, 3u }
    };
    for (size_t i = 0; i < sizeof(page52_cases) / sizeof(page52_cases[0]); i++) {
        fec_req_queue_init(&q);
        make_page70(payload, page52_cases[i].tx_resp, 0x52u, FEC_REQ_CMD_DATA_PAGE);
        CuAssertTrue(tc, fec_req_queue_enqueue_page70(&q, payload));
        CuAssertIntEquals(tc, 1, q.count);
        CuAssertIntEquals(tc, 0, q.dropped);
        CuAssertIntEquals(tc, 0x52, q.entries[q.head].page_number);
        CuAssertIntEquals(tc, page52_cases[i].expected_tx, q.entries[q.head].tx_remaining);
    }

    /* NULL payload and invalid command_type for 0x52 rejected without incrementing dropped. */
    fec_req_queue_init(&q);
    CuAssertTrue(tc, !fec_req_queue_enqueue_page70(&q, NULL));
    make_page70(payload, 0x80u, 0x52u, 0x00u);
    CuAssertTrue(tc, !fec_req_queue_enqueue_page70(&q, payload));
    make_page70(payload, 0x80u, 0x52u, 0x02u);
    CuAssertTrue(tc, !fec_req_queue_enqueue_page70(&q, payload));
    make_page70(payload, 0x80u, 0x52u, 0xFFu);
    CuAssertTrue(tc, !fec_req_queue_enqueue_page70(&q, payload));
    CuAssertIntEquals(tc, 0, q.count);
    CuAssertIntEquals(tc, 0, q.dropped);
}

static void test_page70_command_type_and_tx_decode(CuTest *tc)
{
    fec_req_queue_t q;
    uint8_t payload[8];

    fec_req_queue_init(&q);

    /* NULL payload rejected */
    CuAssertTrue(tc, !fec_req_queue_enqueue_page70(&q, NULL));
    CuAssertIntEquals(tc, 0, q.count);

    /* Non-0x01 command_type rejected (e.g. 0x02 ANT-FS, 0x00, 0xFF) */
    make_page70(payload, 0x81u, 80u, 0x02u);
    CuAssertTrue(tc, !fec_req_queue_enqueue_page70(&q, payload));
    make_page70(payload, 0x81u, 80u, 0x00u);
    CuAssertTrue(tc, !fec_req_queue_enqueue_page70(&q, payload));
    make_page70(payload, 0x81u, 80u, 0xFFu);
    CuAssertTrue(tc, !fec_req_queue_enqueue_page70(&q, payload));
    CuAssertIntEquals(tc, 0, q.count);

    /* Unsupported page with valid command_type rejected */
    make_page70(payload, 0x81u, 16u, FEC_REQ_CMD_DATA_PAGE);
    CuAssertTrue(tc, !fec_req_queue_enqueue_page70(&q, payload));
    CuAssertIntEquals(tc, 0, q.count);

    /* payload[5] decoding: 0x80 -> 1, 0x00 -> 1, 0x81 -> 1, 0x82 -> 2, 0xFF -> 3 */
    make_page70(payload, 0x80u, 80u, FEC_REQ_CMD_DATA_PAGE);
    CuAssertTrue(tc, fec_req_queue_enqueue_page70(&q, payload));
    CuAssertIntEquals(tc, 1, q.entries[0].tx_remaining);

    make_page70(payload, 0x00u, 81u, FEC_REQ_CMD_DATA_PAGE);
    CuAssertTrue(tc, fec_req_queue_enqueue_page70(&q, payload));
    CuAssertIntEquals(tc, 1, q.entries[1].tx_remaining);

    make_page70(payload, 0x81u, 54u, FEC_REQ_CMD_DATA_PAGE);
    CuAssertTrue(tc, fec_req_queue_enqueue_page70(&q, payload));
    CuAssertIntEquals(tc, 1, q.entries[2].tx_remaining);

    make_page70(payload, 0x82u, 55u, FEC_REQ_CMD_DATA_PAGE);
    CuAssertTrue(tc, fec_req_queue_enqueue_page70(&q, payload));
    CuAssertIntEquals(tc, 2, q.entries[3].tx_remaining);

    make_page70(payload, 0xFFu, 50u, FEC_REQ_CMD_DATA_PAGE);
    CuAssertTrue(tc, fec_req_queue_enqueue_page70(&q, payload));
    CuAssertIntEquals(tc, 3, q.entries[4].tx_remaining);

    CuAssertIntEquals(tc, 5, q.count);
}

static void test_dedup_max_preserves_tx_errors(CuTest *tc)
{
    fec_req_queue_t q;
    uint8_t page = 0u;

    fec_req_queue_init(&q);

    CuAssertTrue(tc, fec_req_queue_enqueue(&q, 80u, 1u));
    CuAssertIntEquals(tc, 1, q.count);

    /* Simulate 2 transient TX errors on page 80 */
    CuAssertTrue(tc, fec_req_queue_peek(&q, &page));
    CuAssertIntEquals(tc, 80, page);
    fec_req_queue_complete(&q, false);
    CuAssertTrue(tc, fec_req_queue_peek(&q, &page));
    fec_req_queue_complete(&q, false);
    CuAssertIntEquals(tc, 2, q.entries[q.head].tx_errors);

    /* Duplicate enqueue with higher tx_count updates MAX, keeps count=1 and tx_errors=2 */
    CuAssertTrue(tc, fec_req_queue_enqueue(&q, 80u, 3u));
    CuAssertIntEquals(tc, 1, q.count);
    CuAssertIntEquals(tc, 3, q.entries[q.head].tx_remaining);
    CuAssertIntEquals(tc, 2, q.entries[q.head].tx_errors);

    /* Duplicate enqueue with lower tx_count does not shrink tx_remaining or reset tx_errors */
    CuAssertTrue(tc, fec_req_queue_enqueue(&q, 80u, 1u));
    CuAssertIntEquals(tc, 1, q.count);
    CuAssertIntEquals(tc, 3, q.entries[q.head].tx_remaining);
    CuAssertIntEquals(tc, 2, q.entries[q.head].tx_errors);
}

static void test_burst_overflow_no_crash(CuTest *tc)
{
    static const uint8_t supported[] = { 80u, 81u, 54u, 55u, 50u, 51u, 71u, 82u, 0xF2u, 0xF3u, 0xF4u, 0xF5u, 0xF6u, 0xF7u };
    fec_req_queue_t q;
    uint8_t payload[8];

    fec_req_queue_init(&q);

    /* Burst of 56 Page 70 requests (>16) across all 14 supported pages coalesces cleanly */
    for (uint8_t i = 0u; i < 56u; i++) {
        make_page70(payload, 0x82u, supported[i % 14u], FEC_REQ_CMD_DATA_PAGE);
        CuAssertTrue(tc, fec_req_queue_enqueue_page70(&q, payload));
    }
    CuAssertIntEquals(tc, 14, q.count);
    CuAssertIntEquals(tc, 0, q.dropped);

    /* Seed full queue (count == 16) with non-matching entries to test defensive overflow */
    fec_req_queue_init(&q);
    for (uint8_t i = 0u; i < FEC_REQ_QUEUE_SIZE; i++) {
        q.entries[i].page_number = (uint8_t)(100u + i);
        q.entries[i].tx_remaining = 1u;
        q.entries[i].tx_errors = 0u;
    }
    q.head = 0u;
    q.count = FEC_REQ_QUEUE_SIZE;

    CuAssertTrue(tc, !fec_req_queue_enqueue(&q, 80u, 1u));
    CuAssertIntEquals(tc, FEC_REQ_QUEUE_SIZE, q.count);
    CuAssertIntEquals(tc, 1, q.dropped);

    CuAssertTrue(tc, !fec_req_queue_enqueue(&q, 81u, 2u));
    CuAssertIntEquals(tc, FEC_REQ_QUEUE_SIZE, q.count);
    CuAssertIntEquals(tc, 2, q.dropped);

    CuAssertTrue(tc, !fec_req_queue_enqueue(&q, 82u, 1u));
    CuAssertIntEquals(tc, FEC_REQ_QUEUE_SIZE, q.count);
    CuAssertIntEquals(tc, 3, q.dropped);
}

static void test_multi_tx_tail_rotation(CuTest *tc)
{
    fec_req_queue_t q;
    uint8_t page = 0u;

    fec_req_queue_init(&q);

    CuAssertTrue(tc, fec_req_queue_enqueue(&q, 80u, 2u));
    CuAssertTrue(tc, fec_req_queue_enqueue(&q, 81u, 1u));
    CuAssertIntEquals(tc, 2, q.count);

    /* 1st TX: page 80 has 1 transient error, then succeeds -> rotates to tail with tx_remaining=1, tx_errors=0 */
    CuAssertTrue(tc, fec_req_queue_peek(&q, &page));
    CuAssertIntEquals(tc, 80, page);
    fec_req_queue_complete(&q, false);
    CuAssertIntEquals(tc, 1, q.entries[q.head].tx_errors);

    CuAssertTrue(tc, fec_req_queue_peek(&q, &page));
    CuAssertIntEquals(tc, 80, page);
    fec_req_queue_complete(&q, true);
    CuAssertIntEquals(tc, 2, q.count);

    /* Next head must be page 81 (single TX -> pops) */
    CuAssertTrue(tc, fec_req_queue_peek(&q, &page));
    CuAssertIntEquals(tc, 81, page);
    fec_req_queue_complete(&q, true);
    CuAssertIntEquals(tc, 1, q.count);

    /* 3 consecutive responses happened (err, ok, ok) -> yield tick */
    CuAssertTrue(tc, !fec_req_queue_peek(&q, &page));
    CuAssertIntEquals(tc, 0, q.consecutive);

    /* Next peek returns rotated page 80 with tx_remaining=1 and tx_errors=0 -> pops on ok */
    CuAssertTrue(tc, fec_req_queue_peek(&q, &page));
    CuAssertIntEquals(tc, 80, page);
    CuAssertIntEquals(tc, 1, q.entries[q.head].tx_remaining);
    CuAssertIntEquals(tc, 0, q.entries[q.head].tx_errors);
    fec_req_queue_complete(&q, true);
    CuAssertIntEquals(tc, 0, q.count);
}

static void test_tx_error_retry_and_eviction(CuTest *tc)
{
    fec_req_queue_t q;
    uint8_t page = 0u;

    fec_req_queue_init(&q);
    CuAssertTrue(tc, fec_req_queue_enqueue(&q, 54u, 2u));
    CuAssertTrue(tc, fec_req_queue_enqueue(&q, 55u, 1u));

    /* Error 1: stays at head */
    CuAssertTrue(tc, fec_req_queue_peek(&q, &page));
    CuAssertIntEquals(tc, 54, page);
    fec_req_queue_complete(&q, false);
    CuAssertIntEquals(tc, 2, q.count);
    CuAssertIntEquals(tc, 54, q.entries[q.head].page_number);
    CuAssertIntEquals(tc, 1, q.entries[q.head].tx_errors);

    /* Error 2: stays at head */
    CuAssertTrue(tc, fec_req_queue_peek(&q, &page));
    CuAssertIntEquals(tc, 54, page);
    fec_req_queue_complete(&q, false);
    CuAssertIntEquals(tc, 2, q.count);
    CuAssertIntEquals(tc, 54, q.entries[q.head].page_number);
    CuAssertIntEquals(tc, 2, q.entries[q.head].tx_errors);

    /* Error 3: evicted, head advances to 55 */
    CuAssertTrue(tc, fec_req_queue_peek(&q, &page));
    CuAssertIntEquals(tc, 54, page);
    fec_req_queue_complete(&q, false);
    CuAssertIntEquals(tc, 1, q.count);
    CuAssertIntEquals(tc, 55, q.entries[q.head].page_number);

    /* Yield after 3 consecutive, then 55 drains cleanly */
    CuAssertTrue(tc, !fec_req_queue_peek(&q, &page));
    CuAssertTrue(tc, fec_req_queue_peek(&q, &page));
    CuAssertIntEquals(tc, 55, page);
    fec_req_queue_complete(&q, true);
    CuAssertIntEquals(tc, 0, q.count);
}

static void test_fairness_yield_after_three_responses(CuTest *tc)
{
    fec_req_queue_t q;
    uint8_t page = 0u;

    fec_req_queue_init(&q);
    CuAssertTrue(tc, fec_req_queue_enqueue(&q, 80u, 1u));
    CuAssertTrue(tc, fec_req_queue_enqueue(&q, 81u, 1u));
    CuAssertTrue(tc, fec_req_queue_enqueue(&q, 54u, 1u));
    CuAssertTrue(tc, fec_req_queue_enqueue(&q, 55u, 1u));

    /* 3 consecutive responses */
    CuAssertTrue(tc, fec_req_queue_peek(&q, &page));
    CuAssertIntEquals(tc, 80, page);
    fec_req_queue_complete(&q, true);
    CuAssertIntEquals(tc, 1, q.consecutive);

    CuAssertTrue(tc, fec_req_queue_peek(&q, &page));
    CuAssertIntEquals(tc, 81, page);
    fec_req_queue_complete(&q, true);
    CuAssertIntEquals(tc, 2, q.consecutive);

    CuAssertTrue(tc, fec_req_queue_peek(&q, &page));
    CuAssertIntEquals(tc, 54, page);
    fec_req_queue_complete(&q, true);
    CuAssertIntEquals(tc, 3, q.consecutive);

    /* 4th peek yields to telemetry and resets consecutive to 0 */
    CuAssertTrue(tc, !fec_req_queue_peek(&q, &page));
    CuAssertIntEquals(tc, 0, q.consecutive);
    CuAssertIntEquals(tc, 1, q.count);

    /* 5th peek resumes with page 55 */
    CuAssertTrue(tc, fec_req_queue_peek(&q, &page));
    CuAssertIntEquals(tc, 55, page);
    fec_req_queue_complete(&q, true);
    CuAssertIntEquals(tc, 0, q.count);
    CuAssertIntEquals(tc, 1, q.consecutive);
}

static void test_empty_queue_resets_consecutive(CuTest *tc)
{
    fec_req_queue_t q;
    uint8_t page = 0u;

    fec_req_queue_init(&q);
    CuAssertTrue(tc, fec_req_queue_enqueue(&q, 80u, 1u));
    CuAssertTrue(tc, fec_req_queue_enqueue(&q, 81u, 1u));

    /* Send 2 responses (below limit of 3) */
    CuAssertTrue(tc, fec_req_queue_peek(&q, &page));
    fec_req_queue_complete(&q, true);
    CuAssertTrue(tc, fec_req_queue_peek(&q, &page));
    fec_req_queue_complete(&q, true);
    CuAssertIntEquals(tc, 0, q.count);
    CuAssertIntEquals(tc, 2, q.consecutive);

    /* Empty queue peek resets consecutive = 0 */
    CuAssertTrue(tc, !fec_req_queue_peek(&q, &page));
    CuAssertIntEquals(tc, 0, q.consecutive);
}

static void test_calibration_coalesce_and_drain(CuTest *tc)
{
    fec_req_queue_t q;
    uint8_t payload[8];
    uint8_t page = 0u;
    uint8_t drained[8];
    uint8_t drained_count = 0u;
    uint8_t yields = 0u;

    fec_req_queue_init(&q);

    /* Simulate TX paused during calibration while repeated requests arrive */
    make_page70(payload, 0x81u, 80u, FEC_REQ_CMD_DATA_PAGE);
    CuAssertTrue(tc, fec_req_queue_enqueue_page70(&q, payload));
    make_page70(payload, 0x81u, 81u, FEC_REQ_CMD_DATA_PAGE);
    CuAssertTrue(tc, fec_req_queue_enqueue_page70(&q, payload));
    make_page70(payload, 0x82u, 80u, FEC_REQ_CMD_DATA_PAGE); /* bumps 80 to 2 */
    CuAssertTrue(tc, fec_req_queue_enqueue_page70(&q, payload));
    make_page70(payload, 0x81u, 54u, FEC_REQ_CMD_DATA_PAGE);
    CuAssertTrue(tc, fec_req_queue_enqueue_page70(&q, payload));
    make_page70(payload, 0x81u, 55u, FEC_REQ_CMD_DATA_PAGE);
    CuAssertTrue(tc, fec_req_queue_enqueue_page70(&q, payload));
    make_page70(payload, 0x81u, 81u, FEC_REQ_CMD_DATA_PAGE); /* dedup 81 */
    CuAssertTrue(tc, fec_req_queue_enqueue_page70(&q, payload));

    CuAssertIntEquals(tc, 4, q.count);
    CuAssertIntEquals(tc, 0, q.dropped);

    /* Resume TX and drain all entries */
    for (uint8_t tick = 0u; tick < 16u && q.count > 0u; tick++) {
        if (fec_req_queue_peek(&q, &page)) {
            drained[drained_count++] = page;
            fec_req_queue_complete(&q, true);
        } else {
            yields++;
        }
    }

    /* Expected order: 80 (rotates to tail), 81, 54, [yield], 55, 80 */
    CuAssertIntEquals(tc, 0, q.count);
    CuAssertIntEquals(tc, 1, yields);
    CuAssertIntEquals(tc, 5, drained_count);
    CuAssertIntEquals(tc, 80, drained[0]);
    CuAssertIntEquals(tc, 81, drained[1]);
    CuAssertIntEquals(tc, 54, drained[2]);
    CuAssertIntEquals(tc, 55, drained[3]);
    CuAssertIntEquals(tc, 80, drained[4]);
}

static void test_page52_dedup_rotation_and_yield(CuTest *tc)
{
    fec_req_queue_t q;
    uint8_t page = 0u;

    /* Sub-check 1: duplicate 0x52 coalesces via MAX while preserving tx_errors. */
    fec_req_queue_init(&q);
    CuAssertTrue(tc, fec_req_queue_enqueue(&q, 0x52u, 1u));
    CuAssertTrue(tc, fec_req_queue_peek(&q, &page));
    CuAssertIntEquals(tc, 0x52, page);
    fec_req_queue_complete(&q, false);
    CuAssertTrue(tc, fec_req_queue_peek(&q, &page));
    fec_req_queue_complete(&q, false);
    CuAssertIntEquals(tc, 2, q.entries[q.head].tx_errors);

    CuAssertTrue(tc, fec_req_queue_enqueue(&q, 0x52u, 3u));
    CuAssertIntEquals(tc, 1, q.count);
    CuAssertIntEquals(tc, 3, q.entries[q.head].tx_remaining);
    CuAssertIntEquals(tc, 2, q.entries[q.head].tx_errors);

    CuAssertTrue(tc, fec_req_queue_enqueue(&q, 0x52u, 1u));
    CuAssertIntEquals(tc, 1, q.count);
    CuAssertIntEquals(tc, 3, q.entries[q.head].tx_remaining);
    CuAssertIntEquals(tc, 2, q.entries[q.head].tx_errors);

    /* Sub-check 2: reset queue so rotation/yield does not inherit consecutive == 2. */
    fec_req_queue_init(&q);
    CuAssertTrue(tc, fec_req_queue_enqueue(&q, 0x52u, 2u));
    CuAssertTrue(tc, fec_req_queue_enqueue(&q, 80u, 1u));
    CuAssertIntEquals(tc, 2, q.count);

    CuAssertTrue(tc, fec_req_queue_peek(&q, &page));
    CuAssertIntEquals(tc, 0x52, page);
    fec_req_queue_complete(&q, false);
    CuAssertIntEquals(tc, 1, q.entries[q.head].tx_errors);

    CuAssertTrue(tc, fec_req_queue_peek(&q, &page));
    CuAssertIntEquals(tc, 0x52, page);
    fec_req_queue_complete(&q, true);
    CuAssertIntEquals(tc, 2, q.count);

    CuAssertTrue(tc, fec_req_queue_peek(&q, &page));
    CuAssertIntEquals(tc, 80, page);
    fec_req_queue_complete(&q, true);
    CuAssertIntEquals(tc, 1, q.count);

    /* 3 consecutive completions (err, ok, ok) yield 1 tick and reset consecutive. */
    CuAssertTrue(tc, !fec_req_queue_peek(&q, &page));
    CuAssertIntEquals(tc, 0, q.consecutive);

    /* Resumes rotated 0x52 with tx_remaining == 1 and tx_errors == 0. */
    CuAssertTrue(tc, fec_req_queue_peek(&q, &page));
    CuAssertIntEquals(tc, 0x52, page);
    CuAssertIntEquals(tc, 1, q.entries[q.head].tx_remaining);
    CuAssertIntEquals(tc, 0, q.entries[q.head].tx_errors);
    fec_req_queue_complete(&q, true);
    CuAssertIntEquals(tc, 0, q.count);
}

CuSuite *cu_getsuite_fec_req_queue(void)
{
    CuSuite *suite = CuSuiteNew();
    SUITE_ADD_TEST(suite, test_struct_size_52_bytes);
    SUITE_ADD_TEST(suite, test_supported_pages_and_rejection);
    SUITE_ADD_TEST(suite, test_page70_command_type_and_tx_decode);
    SUITE_ADD_TEST(suite, test_dedup_max_preserves_tx_errors);
    SUITE_ADD_TEST(suite, test_burst_overflow_no_crash);
    SUITE_ADD_TEST(suite, test_multi_tx_tail_rotation);
    SUITE_ADD_TEST(suite, test_tx_error_retry_and_eviction);
    SUITE_ADD_TEST(suite, test_fairness_yield_after_three_responses);
    SUITE_ADD_TEST(suite, test_empty_queue_resets_consecutive);
    SUITE_ADD_TEST(suite, test_calibration_coalesce_and_drain);
    SUITE_ADD_TEST(suite, test_page52_dedup_rotation_and_yield);
    return suite;
}
