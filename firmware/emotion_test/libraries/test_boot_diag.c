#include <stddef.h>
#include <stdint.h>
#include <stdbool.h>
#include <string.h>
#include "cutest/CuTest.h"
#include "boot_diag.h"

static void assert_page_bytes(CuTest *tc, const uint8_t expected[8], const uint8_t actual[8])
{
    for (int i = 0; i < 8; i++) {
        CuAssertIntEquals(tc, expected[i], actual[i]);
    }
}

static void test_boot_diag_struct_size_16_bytes(CuTest *tc)
{
    CuAssertIntEquals(tc, 16, (int)sizeof(irt_boot_diag_t));
}

static void test_boot_diag_cold_boot_invalid_magic(CuTest *tc)
{
    irt_boot_diag_t d;
    memset(&d, 0xA5, sizeof(d));

    boot_diag_on_boot(&d, 0UL, 0UL);

    CuAssertTrue(tc, d.magic == BOOT_DIAG_MAGIC);
    CuAssertIntEquals(tc, 1, d.boot_count);
    CuAssertIntEquals(tc, 0x00, d.reset_reason);
    CuAssertIntEquals(tc, 0, (int)d.last_error_code);
    CuAssertIntEquals(tc, 0, d.last_line_num);
    CuAssertIntEquals(tc, 0, d.last_file_hash);
    CuAssertIntEquals(tc, 0, d.pending_error);
    CuAssertIntEquals(tc, 0, d.rapid_fault_count);
}

static void test_boot_diag_cold_boot_wake_from_off(CuTest *tc)
{
    irt_boot_diag_t d;
    memset(&d, 0xFF, sizeof(d));

    boot_diag_on_boot(&d, (1UL << 16), 0UL);

    CuAssertTrue(tc, d.magic == BOOT_DIAG_MAGIC);
    CuAssertIntEquals(tc, 1, d.boot_count);
    CuAssertIntEquals(tc, BOOT_REASON_OFF, d.reset_reason);
    CuAssertIntEquals(tc, 0, (int)d.last_error_code);
    CuAssertIntEquals(tc, 0, d.last_line_num);
    CuAssertIntEquals(tc, 0, d.last_file_hash);
}

static void test_boot_diag_warm_reboot_increments_and_saturates(CuTest *tc)
{
    irt_boot_diag_t d;
    memset(&d, 0, sizeof(d));

    boot_diag_on_boot(&d, 0UL, 0UL);
    CuAssertIntEquals(tc, 1, d.boot_count);

    for (uint16_t expected = 2u; expected <= 255u; expected++) {
        boot_diag_on_boot(&d, (1UL << 2), 0UL);
        CuAssertIntEquals(tc, (int)expected, d.boot_count);
    }

    /* Further warm reboots must saturate at 255 and never wrap to 0. */
    boot_diag_on_boot(&d, (1UL << 2), 0UL);
    CuAssertIntEquals(tc, 255, d.boot_count);
    boot_diag_on_boot(&d, (1UL << 2), 0UL);
    CuAssertIntEquals(tc, 255, d.boot_count);

    /* Defensive check: valid magic with corrupted boot_count == 0 recovers to 1. */
    d.boot_count = 0u;
    boot_diag_on_boot(&d, 0UL, 0UL);
    CuAssertIntEquals(tc, 1, d.boot_count);
}

static void test_boot_diag_condense_all_resetreas_bits(CuTest *tc)
{
    CuAssertIntEquals(tc, 0x00, boot_diag_condense_reason(0UL, 0UL, false));
    CuAssertIntEquals(tc, BOOT_REASON_RESETPIN, boot_diag_condense_reason(1UL << 0, 0UL, false));
    CuAssertIntEquals(tc, BOOT_REASON_DOG,      boot_diag_condense_reason(1UL << 1, 0UL, false));
    CuAssertIntEquals(tc, BOOT_REASON_SREQ,     boot_diag_condense_reason(1UL << 2, 0UL, false));
    CuAssertIntEquals(tc, BOOT_REASON_LOCKUP,   boot_diag_condense_reason(1UL << 3, 0UL, false));
    CuAssertIntEquals(tc, BOOT_REASON_OFF,      boot_diag_condense_reason(1UL << 16, 0UL, false));
    CuAssertIntEquals(tc, BOOT_REASON_LPCOMP,   boot_diag_condense_reason(1UL << 17, 0UL, false));
    CuAssertIntEquals(tc, BOOT_REASON_DIF,      boot_diag_condense_reason(1UL << 18, 0UL, false));

    /* APP_ERROR via GPREGRET bit 1 (0x02) or via pending_error flag. */
    CuAssertIntEquals(tc, BOOT_REASON_APP_ERROR, boot_diag_condense_reason(0UL, BOOT_DIAG_GPREG_ERROR, false));
    CuAssertIntEquals(tc, BOOT_REASON_APP_ERROR, boot_diag_condense_reason(0UL, 0UL, true));

    /* DFU GPREGRET bit (0x01) and reserved RESETREAS bits must NOT leak into reason mask. */
    CuAssertIntEquals(tc, 0x00, boot_diag_condense_reason(0xFFF8FFF0UL, 0x01UL, false));

    /* Combined mask 0xFF. */
    uint32_t all_hw = (1UL << 0) | (1UL << 1) | (1UL << 2) | (1UL << 3) |
                      (1UL << 16) | (1UL << 17) | (1UL << 18);
    CuAssertIntEquals(tc, 0xFF, boot_diag_condense_reason(all_hw, BOOT_DIAG_GPREG_ERROR, true));
}

static void test_boot_diag_latch_error_and_preserve_across_reboots(CuTest *tc)
{
    irt_boot_diag_t d;
    memset(&d, 0, sizeof(d));

    /* Cold boot #1 */
    boot_diag_on_boot(&d, 0UL, 0UL);
    CuAssertIntEquals(tc, 1, d.boot_count);

    /* Fault occurs before warm reset */
    boot_diag_latch_error(&d, 0x0007UL, 502UL, "/workspace/emotion/main.c");
    CuAssertIntEquals(tc, 1, d.pending_error);
    CuAssertIntEquals(tc, 7, (int)d.last_error_code);
    CuAssertIntEquals(tc, 502, d.last_line_num);
    CuAssertTrue(tc, d.last_file_hash != 0u);
    uint16_t expected_hash = d.last_file_hash;

    /* Warm boot #2 with SREQ + GPREG=0x02 */
    boot_diag_on_boot(&d, (1UL << 2), BOOT_DIAG_GPREG_ERROR);
    CuAssertIntEquals(tc, 2, d.boot_count);
    CuAssertIntEquals(tc, 0x84, d.reset_reason);
    CuAssertIntEquals(tc, 7, (int)d.last_error_code);
    CuAssertIntEquals(tc, 502, d.last_line_num);
    CuAssertIntEquals(tc, expected_hash, d.last_file_hash);
    CuAssertIntEquals(tc, 0, d.pending_error);

    /* Warm boot #3 with RESETPIN + GPREG=0: no false APP_ERROR, fault preserved */
    boot_diag_on_boot(&d, (1UL << 0), 0UL);
    CuAssertIntEquals(tc, 3, d.boot_count);
    CuAssertIntEquals(tc, 0x01, d.reset_reason);
    CuAssertIntEquals(tc, 7, (int)d.last_error_code);
    CuAssertIntEquals(tc, 502, d.last_line_num);
    CuAssertIntEquals(tc, expected_hash, d.last_file_hash);

    /* Latching with uninitialized magic still produces valid struct and clamps line_num */
    memset(&d, 0xCC, sizeof(d));
    boot_diag_latch_error(&d, 0xDEADBEEFUL, 70000UL, "ant_fec.c");
    CuAssertTrue(tc, d.magic == BOOT_DIAG_MAGIC);
    CuAssertIntEquals(tc, 1, d.boot_count);
    CuAssertIntEquals(tc, 0xFFFF, d.last_line_num);
    CuAssertIntEquals(tc, 1, d.pending_error);

    /* Warm boot with GPREG=0 still catches APP_ERROR via pending_error == 1 */
    boot_diag_on_boot(&d, (1UL << 2), 0UL);
    CuAssertIntEquals(tc, 2, d.boot_count);
    CuAssertIntEquals(tc, 0x84, d.reset_reason);
    CuAssertIntEquals(tc, 0, d.pending_error);
}

static void test_boot_diag_file_hash_basename_independent(CuTest *tc)
{
    uint16_t h_plain = boot_diag_hash_filename("main.c");
    uint16_t h_unix  = boot_diag_hash_filename("/workspace/emotion/main.c");
    uint16_t h_win   = boot_diag_hash_filename("C:\\src\\main.c");
    uint16_t h_other = boot_diag_hash_filename("ant_fec.c");

    CuAssertTrue(tc, h_plain != 0u);
    CuAssertIntEquals(tc, h_plain, h_unix);
    CuAssertIntEquals(tc, h_plain, h_win);
    CuAssertTrue(tc, h_plain != h_other);

    CuAssertIntEquals(tc, 0, boot_diag_hash_filename(NULL));
    CuAssertIntEquals(tc, 0, boot_diag_hash_filename(""));
    CuAssertIntEquals(tc, 0, boot_diag_hash_filename("/trailing/slash/"));
}

static void test_boot_diag_uptime_4hz_ticks_and_saturation(CuTest *tc)
{
    uint8_t page[8];

    boot_diag_init(0UL, 0UL);
    CuAssertIntEquals(tc, 0, boot_diag_uptime_s());
    CuAssertPtrNotNull(tc, (void *)boot_diag_get());

    for (int i = 0; i < 3; i++) {
        boot_diag_tick_4hz();
    }
    CuAssertIntEquals(tc, 0, boot_diag_uptime_s());

    boot_diag_tick_4hz(); /* 4 ticks = 1 s */
    CuAssertIntEquals(tc, 1, boot_diag_uptime_s());

    for (int i = 4; i < 48; i++) {
        boot_diag_tick_4hz();
    }
    CuAssertIntEquals(tc, 12, boot_diag_uptime_s());

    boot_diag_fill_page_f4(page);
    CuAssertIntEquals(tc, 0xF4, page[0]);
    CuAssertIntEquals(tc, 12, page[7]);

    for (int i = 48; i < 1020; i++) {
        boot_diag_tick_4hz();
    }
    CuAssertIntEquals(tc, 255, boot_diag_uptime_s());

    for (int i = 1020; i < 1500; i++) {
        boot_diag_tick_4hz();
    }
    CuAssertIntEquals(tc, 255, boot_diag_uptime_s());

    /* Re-init resets uptime cleanly to 0 */
    boot_diag_init(1UL << 2, 0UL);
    CuAssertIntEquals(tc, 0, boot_diag_uptime_s());
}

static void test_boot_diag_encode_page_f4_golden_vectors(CuTest *tc)
{
    irt_boot_diag_t d;
    uint8_t page[8];

    /* Golden Vector 1: Clean cold boot (POR, 12 s uptime) */
    memset(&d, 0x55, sizeof(d));
    boot_diag_on_boot(&d, 0UL, 0UL);
    boot_diag_encode_page_f4(&d, 12u, page);
    {
        static const uint8_t expected[8] = { 0xF4, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x0C };
        assert_page_bytes(tc, expected, page);
    }

    /* Golden Vector 2: app_error_handler(0x0007, 502, "main.c") + NVIC_SystemReset() (boot #2, 0 s) */
    boot_diag_latch_error(&d, 0x0007UL, 502UL, "main.c");
    boot_diag_on_boot(&d, (1UL << 2), BOOT_DIAG_GPREG_ERROR);
    boot_diag_encode_page_f4(&d, 0u, page);
    {
        static const uint8_t expected[8] = { 0xF4, 0x02, 0x84, 0x07, 0x00, 0xF6, 0x01, 0x00 };
        assert_page_bytes(tc, expected, page);
    }

    /* Golden Vector 3: SoftDevice assert 0xDEADBEEF, line 141, boot 255, uptime >= 255 s, SREQ|LOCKUP|APP_ERROR (0x8C) */
    d.boot_count = 255u;
    boot_diag_latch_error(&d, 0xDEADBEEFUL, 141UL, "softdevice.c");
    boot_diag_on_boot(&d, (1UL << 2) | (1UL << 3), BOOT_DIAG_GPREG_ERROR);
    boot_diag_encode_page_f4(&d, 255u, page);
    {
        static const uint8_t expected[8] = { 0xF4, 0xFF, 0x8C, 0xEF, 0xBE, 0x8D, 0x00, 0xFF };
        assert_page_bytes(tc, expected, page);
    }
}

static void test_boot_diag_pc16_encoding_covers_full_256kb_flash(CuTest *tc)
{
    CuAssertIntEquals(tc, 0x0000, boot_diag_encode_pc16(0x00000000UL));
    CuAssertIntEquals(tc, 0x7400, boot_diag_encode_pc16(0x0001D000UL));
    CuAssertIntEquals(tc, 0x8CC1, boot_diag_encode_pc16(0x00023304UL));
    CuAssertIntEquals(tc, 0xFFFF, boot_diag_encode_pc16(0x0003FFFCUL));

    /* Encoding a real HardFault PC (0x23304) must NOT saturate to 0xFFFF in Page 0xF4. */
    irt_boot_diag_t d;
    uint8_t page[8];
    memset(&d, 0, sizeof(d));
    boot_diag_on_boot(&d, 0UL, 0UL);
    boot_diag_latch_error(&d, BOOT_DIAG_HARDFAULT_CODE, boot_diag_encode_pc16(0x00023304UL), "HardFault");
    boot_diag_on_boot(&d, (1UL << 2), 0UL);
    boot_diag_encode_page_f4(&d, 0u, page);
    {
        static const uint8_t expected[8] = { 0xF4, 0x02, 0x84, 0xAD, 0xDE, 0xC1, 0x8C, 0x00 };
        assert_page_bytes(tc, expected, page);
    }
}

static void test_boot_diag_rapid_fault_loop_breaker(CuTest *tc)
{
    irt_boot_diag_t d;
    memset(&d, 0, sizeof(d));

    /* Cold boot #1: healthy, rapid_fault_count == 0 */
    boot_diag_on_boot(&d, 0UL, 0UL);
    CuAssertIntEquals(tc, 0, d.rapid_fault_count);
    CuAssertTrue(tc, !boot_diag_is_rapid_fault_loop(&d));

    /* Fault #1 (HardFault -> SREQ): count == 1, below threshold */
    boot_diag_latch_error(&d, BOOT_DIAG_HARDFAULT_CODE, boot_diag_encode_pc16(0x00023304UL), "HardFault");
    boot_diag_on_boot(&d, (1UL << 2), 0UL);
    CuAssertIntEquals(tc, 1, d.rapid_fault_count);
    CuAssertTrue(tc, !boot_diag_is_rapid_fault_loop(&d));

    /* Fault #2 (CPU LOCKUP): count == 2, still below threshold */
    boot_diag_on_boot(&d, (1UL << 3), 0UL);
    CuAssertIntEquals(tc, 2, d.rapid_fault_count);
    CuAssertTrue(tc, !boot_diag_is_rapid_fault_loop(&d));

    /* Fault #3 (app_error_handler -> GPREG): count == 3 -> triggers loop breaker! */
    boot_diag_on_boot(&d, (1UL << 2), BOOT_DIAG_GPREG_ERROR);
    CuAssertIntEquals(tc, 3, d.rapid_fault_count);
    CuAssertTrue(tc, boot_diag_is_rapid_fault_loop(&d));

    /* Clean warm reboot (non-fault SREQ, e.g. DFU) clears rapid_fault_count */
    boot_diag_on_boot(&d, (1UL << 2), 0UL);
    CuAssertIntEquals(tc, 0, d.rapid_fault_count);
    CuAssertTrue(tc, !boot_diag_is_rapid_fault_loop(&d));

    /* Null pointer safe */
    CuAssertTrue(tc, !boot_diag_is_rapid_fault_loop(NULL));
}

static void test_boot_diag_healthy_uptime_clears_rapid_fault_count(CuTest *tc)
{
    /* Cold boot, then 2 consecutive faults via singleton API */
    boot_diag_init(0UL, 0UL);
    boot_diag_record_error(BOOT_DIAG_HARDFAULT_CODE, boot_diag_encode_pc16(0x0001E000UL), "HardFault");
    boot_diag_init(1UL << 2, 0UL);
    boot_diag_record_error(BOOT_DIAG_HARDFAULT_CODE, boot_diag_encode_pc16(0x0001E000UL), "HardFault");
    boot_diag_init(1UL << 2, 0UL);
    CuAssertIntEquals(tc, 2, boot_diag_get()->rapid_fault_count);
    CuAssertTrue(tc, !boot_diag_rapid_fault_limit_reached());

    /* 39 ticks (9.75 s): still not cleared */
    for (int i = 0; i < 39; i++) {
        boot_diag_tick_4hz();
    }
    CuAssertIntEquals(tc, 2, boot_diag_get()->rapid_fault_count);

    /* 40th tick (10.0 s): healthy uptime clears rapid_fault_count so isolated rare faults never trip breaker */
    boot_diag_tick_4hz();
    CuAssertIntEquals(tc, 0, boot_diag_get()->rapid_fault_count);

    /* A later fault starts back at 1 (not 3!) */
    boot_diag_record_error(BOOT_DIAG_HARDFAULT_CODE, boot_diag_encode_pc16(0x0001E000UL), "HardFault");
    boot_diag_init(1UL << 2, 0UL);
    CuAssertIntEquals(tc, 1, boot_diag_get()->rapid_fault_count);
    CuAssertTrue(tc, !boot_diag_rapid_fault_limit_reached());
}

static void test_boot_diag_encode_page_fa_golden_vectors_and_null(CuTest *tc)
{
    irt_boot_diag_t d;
    uint8_t page[8];

    CuAssertIntEquals(tc, 0xFA, (int)BOOT_DIAG_EXT_PAGE_NUMBER);

    /* NULL diag zero-fills bytes [1..7] with [0] == 0xFA */
    memset(page, 0xAA, sizeof(page));
    boot_diag_encode_page_fa(NULL, page);
    {
        static const uint8_t expected[8] = { 0xFA, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00 };
        assert_page_bytes(tc, expected, page);
    }

    /* NULL out_page is a safe no-op */
    boot_diag_encode_page_fa(&d, NULL);

    /* Clean cold boot */
    memset(&d, 0x55, sizeof(d));
    boot_diag_on_boot(&d, 0UL, 0UL);
    boot_diag_encode_page_fa(&d, page);
    {
        static const uint8_t expected[8] = { 0xFA, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00 };
        assert_page_bytes(tc, expected, page);
    }

    /* Full 32-bit error code 0xDEADBEEF, line 0x8CC1, boot 255, filename "main.c" */
    d.boot_count = 255u;
    uint16_t hash = boot_diag_hash_filename("main.c");
    boot_diag_latch_error(&d, 0xDEADBEEFUL, 0x8CC1UL, "/workspace/emotion/main.c");
    boot_diag_on_boot(&d, (1UL << 2), BOOT_DIAG_GPREG_ERROR);
    boot_diag_encode_page_fa(&d, page);
    {
        const uint8_t expected[8] = {
            0xFA,
            0xFF,
            (uint8_t)(hash & 0xFFu),
            (uint8_t)((hash >> 8) & 0xFFu),
            0xAD, /* (0xDEADBEEF >> 16) & 0xFF */
            0xDE, /* (0xDEADBEEF >> 24) & 0xFF */
            0xC1,
            0x8C
        };
        assert_page_bytes(tc, expected, page);
    }

    /* Singleton wrapper matches direct encode */
    boot_diag_init(0UL, 0UL);
    uint8_t prev_count = boot_diag_get()->boot_count;
    uint8_t exp_count = (prev_count == 0u) ? 1u : (uint8_t)(prev_count < 255u ? prev_count + 1u : 255u);
    boot_diag_record_error(0x12345678UL, 0x0402UL, "ant_fec.c");
    uint16_t fec_hash = boot_diag_hash_filename("ant_fec.c");
    boot_diag_init(1UL << 2, BOOT_DIAG_GPREG_ERROR);
    boot_diag_fill_page_fa(page);
    {
        const uint8_t expected[8] = {
            0xFA,
            exp_count,
            (uint8_t)(fec_hash & 0xFFu),
            (uint8_t)((fec_hash >> 8) & 0xFFu),
            0x34,
            0x12,
            0x02,
            0x04
        };
        assert_page_bytes(tc, expected, page);
    }
}

CuSuite *cu_getsuite_boot_diag(void)
{
    CuSuite *suite = CuSuiteNew();
    SUITE_ADD_TEST(suite, test_boot_diag_struct_size_16_bytes);
    SUITE_ADD_TEST(suite, test_boot_diag_cold_boot_invalid_magic);
    SUITE_ADD_TEST(suite, test_boot_diag_cold_boot_wake_from_off);
    SUITE_ADD_TEST(suite, test_boot_diag_warm_reboot_increments_and_saturates);
    SUITE_ADD_TEST(suite, test_boot_diag_condense_all_resetreas_bits);
    SUITE_ADD_TEST(suite, test_boot_diag_latch_error_and_preserve_across_reboots);
    SUITE_ADD_TEST(suite, test_boot_diag_file_hash_basename_independent);
    SUITE_ADD_TEST(suite, test_boot_diag_uptime_4hz_ticks_and_saturation);
    SUITE_ADD_TEST(suite, test_boot_diag_encode_page_f4_golden_vectors);
    SUITE_ADD_TEST(suite, test_boot_diag_pc16_encoding_covers_full_256kb_flash);
    SUITE_ADD_TEST(suite, test_boot_diag_rapid_fault_loop_breaker);
    SUITE_ADD_TEST(suite, test_boot_diag_healthy_uptime_clears_rapid_fault_count);
    SUITE_ADD_TEST(suite, test_boot_diag_encode_page_fa_golden_vectors_and_null);
    return suite;
}
