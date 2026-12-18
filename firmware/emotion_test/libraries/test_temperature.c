#include <stdbool.h>
#include <stdint.h>
#include <string.h>
#include "cutest/CuTest.h"
#include "twi_master.h"
#include "temperature.h"

// ---------------------------------------------------------------------------
// Mock TWI master for testing NCT75 driver in temperature.c
// ---------------------------------------------------------------------------

typedef struct
{
    uint8_t address;
    uint8_t data[4];
    uint8_t len;
    bool    issue_stop;
} twi_call_t;

static twi_call_t s_calls[16];
static uint8_t    s_call_count = 0u;
static uint8_t    s_read_bytes[2] = { 0u, 0u };
static bool       s_fail_write = false;
static bool       s_fail_read  = false;

bool twi_master_transfer(uint8_t address, uint8_t *data, uint8_t data_length, bool issue_stop_condition)
{
    if (s_call_count < 16u)
    {
        twi_call_t* c = &s_calls[s_call_count++];
        c->address    = address;
        c->len        = data_length;
        c->issue_stop = issue_stop_condition;
        memset(c->data, 0, sizeof(c->data));
        if ((address & TWI_READ_BIT) == 0u && data_length <= sizeof(c->data))
        {
            memcpy(c->data, data, data_length);
        }
    }

    if (address & TWI_READ_BIT)
    {
        if (s_fail_read)
        {
            return false;
        }
        if (data_length >= 2u)
        {
            data[0] = s_read_bytes[0];
            data[1] = s_read_bytes[1];
        }
        return true;
    }

    return !s_fail_write;
}

static void reset_twi_mock(void)
{
    memset(s_calls, 0, sizeof(s_calls));
    s_call_count = 0u;
    s_fail_write = false;
    s_fail_read  = false;
}

static void test_temperature_init_arms_2byte_oneshot(CuTest* tc)
{
    reset_twi_mock();
    temperature_init();

    // Must issue exactly 2 writes: config {0x01, 0x20} and 2-byte one-shot {0x04, 0x00}
    // (no premature read!).
    CuAssertIntEquals(tc, 2, (int)s_call_count);

    CuAssertIntEquals(tc, 0x90, s_calls[0].address);
    CuAssertIntEquals(tc, 2, s_calls[0].len);
    CuAssertIntEquals(tc, 0x01, s_calls[0].data[0]);
    CuAssertIntEquals(tc, 0x20, s_calls[0].data[1]);
    CuAssertTrue(tc, s_calls[0].issue_stop);

    CuAssertIntEquals(tc, 0x90, s_calls[1].address);
    CuAssertIntEquals(tc, 2, s_calls[1].len);
    CuAssertIntEquals(tc, 0x04, s_calls[1].data[0]);
    CuAssertIntEquals(tc, 0x00, s_calls[1].data[1]);
    CuAssertTrue(tc, s_calls[1].issue_stop);
}

static void test_temperature_read_order_positive_negative_and_twi_failure(CuTest* tc)
{
    // +25.5 C = 408 / 16 = 0x198 -> {0x19, 0x80}
    reset_twi_mock();
    s_read_bytes[0] = 0x19u;
    s_read_bytes[1] = 0x80u;
    float t = temperature_read();
    CuAssertDblEquals(tc, 25.5, t, 1e-4);

    // Order must be: write pointer 0x00 (no stop) -> read 2 bytes (stop) -> write 2-byte oneshot {0x04, 0x00} (stop).
    CuAssertIntEquals(tc, 3, (int)s_call_count);
    CuAssertIntEquals(tc, 0x90, s_calls[0].address);
    CuAssertIntEquals(tc, 1, s_calls[0].len);
    CuAssertIntEquals(tc, 0x00, s_calls[0].data[0]);
    CuAssertTrue(tc, !s_calls[0].issue_stop);

    CuAssertIntEquals(tc, 0x91, s_calls[1].address);
    CuAssertIntEquals(tc, 2, s_calls[1].len);
    CuAssertTrue(tc, s_calls[1].issue_stop);

    CuAssertIntEquals(tc, 0x90, s_calls[2].address);
    CuAssertIntEquals(tc, 2, s_calls[2].len);
    CuAssertIntEquals(tc, 0x04, s_calls[2].data[0]);
    CuAssertIntEquals(tc, 0x00, s_calls[2].data[1]);
    CuAssertTrue(tc, s_calls[2].issue_stop);

    // TWI read failure preserves m_last_temp (25.5 C) instead of returning 0.0 C.
    reset_twi_mock();
    s_fail_read = true;
    CuAssertDblEquals(tc, 25.5, temperature_read(), 1e-4);

    // TWI write failure also preserves m_last_temp (25.5 C).
    reset_twi_mock();
    s_fail_write = true;
    CuAssertDblEquals(tc, 25.5, temperature_read(), 1e-4);

    // Negative temperature: -0.0625 C = 0xFFF -> {0xFF, 0xF0}
    reset_twi_mock();
    s_read_bytes[0] = 0xFFu;
    s_read_bytes[1] = 0xF0u;
    CuAssertDblEquals(tc, -0.0625, temperature_read(), 1e-5);

    // Negative temperature: -25.0 C = 0xE70 -> {0xE7, 0x00}
    reset_twi_mock();
    s_read_bytes[0] = 0xE7u;
    s_read_bytes[1] = 0x00u;
    CuAssertDblEquals(tc, -25.0, temperature_read(), 1e-4);
}

CuSuite* cu_getsuite_temperature(void)
{
    CuSuite* suite = CuSuiteNew();
    SUITE_ADD_TEST(suite, test_temperature_init_arms_2byte_oneshot);
    SUITE_ADD_TEST(suite, test_temperature_read_order_positive_negative_and_twi_failure);
    return suite;
}
