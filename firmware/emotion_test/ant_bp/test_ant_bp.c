#include <math.h>
#include <stdio.h>
#include <stdint.h>
#include <stdbool.h>
#include <string.h>
#include "cutest/CuTest.h"
#include "nrf_error.h"
#include "ant_parameters.h"
#include "ant_interface.h"
#include "ant_bike_power.h"
#include "ctf_power.h"
#include "irt_peripheral.h"

// ---------------------------------------------------------------------------
// Host stubs for ant_bike_power.c
// ---------------------------------------------------------------------------

static uint32_t s_now_2048 = 0u;
static uint8_t  s_channel_status = STATUS_UNASSIGNED_CHANNEL;
static uint16_t s_connected_device_id = 12345u;
static uint16_t s_configured_device_id = 0xFFFFu;
static uint16_t s_last_cb_data = 0u;
static ant_bp_message_type_e s_last_cb_state = BP_MSG_POWER_DATA;
static uint32_t s_cb_count = 0u;
static bool     s_async_close = false;
static uint32_t s_close_err_once = NRF_SUCCESS;
static uint8_t  s_close_err_next_status = STATUS_ASSIGNED_CHANNEL;
static uint32_t s_close_calls = 0u;
static uint32_t s_unassign_calls = 0u;
static uint32_t s_assign_calls = 0u;
static uint32_t s_open_calls = 0u;

void app_error_handler(uint32_t error_code, uint32_t line_num, const uint8_t * p_file_name)
{
    (void)error_code;
    (void)line_num;
    (void)p_file_name;
}

uint32_t timestamp_get(void)
{
    return s_now_2048 & 0xFFFFFu;
}

uint32_t sd_ant_channel_status_get(uint8_t ucChannel, uint8_t *pucStatus)
{
    (void)ucChannel;
    *pucStatus = s_channel_status;
    return NRF_SUCCESS;
}

uint32_t sd_ant_channel_close(uint8_t ucChannel)
{
    (void)ucChannel;
    s_close_calls++;
    if (s_close_err_once != NRF_SUCCESS)
    {
        uint32_t err = s_close_err_once;
        s_close_err_once = NRF_SUCCESS;
        s_channel_status = s_close_err_next_status;
        return err;
    }
    if (!s_async_close)
    {
        s_channel_status = STATUS_ASSIGNED_CHANNEL;
    }
    return NRF_SUCCESS;
}

uint32_t sd_ant_channel_unassign(uint8_t ucChannel)
{
    (void)ucChannel;
    s_unassign_calls++;
    if (s_channel_status != STATUS_ASSIGNED_CHANNEL)
    {
        return NRF_ANT_ERROR_CHANNEL_IN_WRONG_STATE;
    }
    s_channel_status = STATUS_UNASSIGNED_CHANNEL;
    return NRF_SUCCESS;
}

uint32_t sd_ant_channel_assign(uint8_t ucChannel, uint8_t ucChannelType, uint8_t ucNetwork, uint8_t ucExtAssign)
{
    (void)ucChannel;
    (void)ucChannelType;
    (void)ucNetwork;
    (void)ucExtAssign;
    s_assign_calls++;
    if (s_channel_status != STATUS_UNASSIGNED_CHANNEL)
    {
        return NRF_ANT_ERROR_CHANNEL_IN_WRONG_STATE;
    }
    s_channel_status = STATUS_ASSIGNED_CHANNEL;
    return NRF_SUCCESS;
}

uint32_t sd_ant_channel_id_set(uint8_t ucChannel, uint16_t usDeviceNumber, uint8_t ucDeviceType, uint8_t ucTransmitType)
{
    (void)ucChannel;
    (void)ucDeviceType;
    (void)ucTransmitType;
    if (s_channel_status != STATUS_ASSIGNED_CHANNEL)
    {
        return NRF_ANT_ERROR_CHANNEL_IN_WRONG_STATE;
    }
    s_configured_device_id = usDeviceNumber;
    return NRF_SUCCESS;
}

uint32_t sd_ant_channel_id_get(uint8_t ucChannel, uint16_t *pusDeviceNumber, uint8_t *pucDeviceType, uint8_t *pucTransmitType)
{
    (void)ucChannel;
    *pusDeviceNumber = s_connected_device_id;
    *pucDeviceType = 0x0Bu;
    *pucTransmitType = 0x05u;
    return NRF_SUCCESS;
}

static uint8_t s_lp_search_timeout = 0xAAu;
static uint8_t s_hp_search_timeout = 0xAAu;

uint32_t sd_ant_channel_low_priority_rx_search_timeout_set(uint8_t ucChannel, uint8_t ucTimeout)
{
    (void)ucChannel;
    s_lp_search_timeout = ucTimeout;
    return NRF_SUCCESS;
}

uint32_t sd_ant_channel_rx_search_timeout_set(uint8_t ucChannel, uint8_t ucTimeout)
{
    (void)ucChannel;
    s_hp_search_timeout = ucTimeout;
    return NRF_SUCCESS;
}

uint32_t sd_ant_channel_radio_freq_set(uint8_t ucChannel, uint8_t ucFreq)
{
    (void)ucChannel;
    (void)ucFreq;
    return NRF_SUCCESS;
}

uint32_t sd_ant_channel_period_set(uint8_t ucChannel, uint16_t usPeriod)
{
    (void)ucChannel;
    (void)usPeriod;
    return NRF_SUCCESS;
}

uint32_t sd_ant_channel_open(uint8_t ucChannel)
{
    (void)ucChannel;
    s_open_calls++;
    if (s_channel_status != STATUS_ASSIGNED_CHANNEL)
    {
        return NRF_ANT_ERROR_CHANNEL_IN_WRONG_STATE;
    }
    s_channel_status = STATUS_SEARCHING_CHANNEL;
    return NRF_SUCCESS;
}

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

static void on_bp_evt_cb(ant_bp_message_type_e state, uint16_t data)
{
    s_last_cb_state = state;
    s_last_cb_data = data;
    s_cb_count++;
}

static void setup_bp(uint32_t start_ts_2048)
{
    s_now_2048 = start_ts_2048 & 0xFFFFFu;
    s_channel_status = STATUS_UNASSIGNED_CHANNEL;
    s_connected_device_id = 12345u;
    s_configured_device_id = 0xFFFFu;
    s_cb_count = 0u;
    s_async_close = false;
    s_close_err_once = NRF_SUCCESS;
    s_close_calls = 0u;
    s_unassign_calls = 0u;
    s_assign_calls = 0u;
    s_open_calls = 0u;

    ant_bp_rx_init(on_bp_evt_cb, 12345u);
    ant_bp_rx_start();
}

static void send_page_0x10(uint8_t event_count, uint16_t accum_power, uint16_t instant_power)
{
    ant_evt_t evt;
    memset(&evt, 0, sizeof(evt));
    evt.channel = ANT_BP_RX_CHANNEL;
    evt.event = EVENT_RX;

    ANT_MESSAGE* p_msg = (ANT_MESSAGE*)evt.evt_buffer;
    p_msg->ANT_MESSAGE_aucPayload[0] = ANT_BP_PAGE_STANDARD_POWER_ONLY;
    p_msg->ANT_MESSAGE_aucPayload[1] = event_count;
    p_msg->ANT_MESSAGE_aucPayload[2] = 0xFFu;
    p_msg->ANT_MESSAGE_aucPayload[3] = 90u;
    p_msg->ANT_MESSAGE_aucPayload[4] = (uint8_t)(accum_power & 0xFFu);
    p_msg->ANT_MESSAGE_aucPayload[5] = (uint8_t)((accum_power >> 8) & 0xFFu);
    p_msg->ANT_MESSAGE_aucPayload[6] = (uint8_t)(instant_power & 0xFFu);
    p_msg->ANT_MESSAGE_aucPayload[7] = (uint8_t)((instant_power >> 8) & 0xFFu);

    ant_bp_rx_handle(&evt);
}

static void send_raw_bp_page(const uint8_t payload[8])
{
    ant_evt_t evt;
    memset(&evt, 0, sizeof(evt));
    evt.channel = ANT_BP_RX_CHANNEL;
    evt.event = EVENT_RX;

    ANT_MESSAGE* p_msg = (ANT_MESSAGE*)evt.evt_buffer;
    memcpy(p_msg->ANT_MESSAGE_aucPayload, payload, 8u);

    ant_bp_rx_handle(&evt);
}

static void send_bp_event_raw(uint8_t event_code)
{
    ant_evt_t evt;
    memset(&evt, 0, sizeof(evt));
    evt.channel = ANT_BP_RX_CHANNEL;
    evt.event = event_code;
    ant_bp_rx_handle(&evt);
}

static void send_bp_event(uint8_t event_code)
{
    if (event_code == EVENT_CHANNEL_CLOSED)
    {
        s_channel_status = STATUS_ASSIGNED_CHANNEL;
    }
    send_bp_event_raw(event_code);
}

// ---------------------------------------------------------------------------
// Tests (Page 0x10 tests MUST run before CTF tests because ctf_in_use latches)
// ---------------------------------------------------------------------------

// 1. 1.25 Hz Page 0x10 PM (every 0.80 s) -> 3 s request selects 2.40 s span (never 9.6 s).
static void test_bp_1_25hz_window_2_40s(CuTest* tc)
{
    setup_bp(0u);
    ant_bp_avg_result_t res;

    // NULL result and seconds == 0 rejected cleanly.
    CuAssertTrue(tc, !ant_bp_avg_power_window(3u, NULL));
    CuAssertTrue(tc, !ant_bp_avg_power_window(0u, &res));
    CuAssertTrue(tc, !res.valid);

    // Send 15 packets at 1.25 Hz (0.80 s apart = 1638.4 ticks @ 2048 Hz):
    // First 10 packets at 100 W, last 5 packets at 250 W.
    // 1.25 Hz = 128 * 0.8 = 102.4 ticks @ 128 Hz; use exact integer step in 2048 Hz.
    uint8_t ev = 0u;
    uint16_t accum = 0u;
    for (int k = 0; k < 15; k++)
    {
        s_now_2048 = (uint32_t)((double)k * 0.8 * 2048.0 + 0.5) & 0xFFFFFu;
        uint16_t w = (k < 10) ? 100u : 250u;
        if (k > 0)
        {
            ev++;
            accum = (uint16_t)(accum + w);
        }
        send_page_0x10(ev, accum, w);

        // After 3 packets (k == 2, 1.60 s elapsed), window is already ready!
        if (k == 2)
        {
            CuAssertTrue(tc, ant_bp_avg_power_window(3u, &res));
            CuAssertTrue(tc, res.valid);
            CuAssertIntEquals(tc, 3, res.sample_count);
            CuAssertDblEquals(tc, 1.60, res.span_s, 0.02);
            CuAssertDblEquals(tc, 0.00, res.age_s, 0.01);
            CuAssertDblEquals(tc, 100.0, res.avg_watts, 0.5);
        }
    }

    // Now at k = 14 (t = 11.2 s). Last 4 packets (k=11,12,13,14) span 3 * 0.80 s = 2.40 s,
    // all at 250 W! Old 12-packet logic would have spanned 9.6 s and averaged ~140 W.
    CuAssertTrue(tc, ant_bp_avg_power_window(3u, &res));
    CuAssertTrue(tc, res.valid);
    CuAssertIntEquals(tc, 15, res.sample_count);
    CuAssertDblEquals(tc, 2.40, res.span_s, 0.02);
    CuAssertDblEquals(tc, 0.00, res.age_s, 0.01);
    CuAssertDblEquals(tc, 250.0, res.avg_watts, 0.5);
    CuAssertDblEquals(tc, 250.0, ant_bp_avg_power(3u), 0.5);
}

// 2. 4 Hz legacy Page 0x10 PM (every 0.25 s) -> 3 s request selects 3.00 s span exactly.
static void test_bp_4hz_legacy_window_3_00s(CuTest* tc)
{
    setup_bp(2048u);
    ant_bp_avg_result_t res;

    uint8_t ev = 0u;
    uint16_t accum = 0u;
    for (int k = 0; k < 16; k++)
    {
        s_now_2048 = (2048u + (uint32_t)k * 512u) & 0xFFFFFu;
        // First 3 intervals (k=1..3) at 120 W, remaining 12 intervals (k=4..15) at 220 W.
        uint16_t w = (k <= 3) ? 120u : 220u;
        if (k > 0)
        {
            ev++;
            accum = (uint16_t)(accum + w);
        }
        send_page_0x10(ev, accum, w);
    }

    // Advance 0.50 s (1024 ticks @ 2048 Hz) after newest packet to also verify age_s.
    s_now_2048 = (s_now_2048 + 1024u) & 0xFFFFFu;

    CuAssertTrue(tc, ant_bp_avg_power_window(3u, &res));
    CuAssertTrue(tc, res.valid);
    CuAssertIntEquals(tc, 16, res.sample_count);
    CuAssertDblEquals(tc, 3.00, res.span_s, 1e-4);
    CuAssertDblEquals(tc, 0.50, res.age_s, 1e-4);
    CuAssertDblEquals(tc, 220.0, res.avg_watts, 0.5);
    CuAssertDblEquals(tc, 220.0, ant_bp_avg_power(3u), 0.5);
}

// 3. 20-bit 512 s wraparound of timestamp_get() (0xFFFFF -> 0x00000).
static void test_bp_20bit_512s_wraparound(CuTest* tc)
{
    // Start 1.5 s (3072 ticks @ 2048 Hz) before 0x100000 wrap.
    setup_bp(0x100000u - 3072u);
    ant_bp_avg_result_t res;

    uint8_t ev = 10u;
    uint16_t accum = 1000u;
    for (int k = 0; k < 14; k++)
    {
        s_now_2048 = ((0x100000u - 3072u) + (uint32_t)k * 512u) & 0xFFFFFu;
        if (k > 0)
        {
            ev++;
            accum = (uint16_t)(accum + 185u);
        }
        send_page_0x10(ev, accum, 185u);
    }

    // Advance 0.25 s across wrap as well.
    s_now_2048 = (s_now_2048 + 512u) & 0xFFFFFu;

    CuAssertTrue(tc, ant_bp_avg_power_window(3u, &res));
    CuAssertTrue(tc, res.valid);
    CuAssertDblEquals(tc, 3.00, res.span_s, 1e-4);
    CuAssertDblEquals(tc, 0.25, res.age_s, 1e-4);
    CuAssertDblEquals(tc, 185.0, res.avg_watts, 0.5);
}

// 4. accum_power (uint16_t) and event_count (uint8_t) rollover across 0xFFFF / 0xFF.
static void test_bp_accum_power_and_event_count_rollover(CuTest* tc)
{
    setup_bp(4096u);
    ant_bp_avg_result_t res;

    uint8_t ev = 0xFDu;
    uint16_t accum = 0xFE00u;
    for (int k = 0; k < 6; k++)
    {
        s_now_2048 = (4096u + (uint32_t)k * 1024u) & 0xFFFFFu; // 0.50 s intervals
        if (k > 0)
        {
            ev = (uint8_t)(ev + 1u);          // wraps 0xFF -> 0x00 -> 0x02
            accum = (uint16_t)(accum + 310u); // wraps 0xFFFF -> 0x0000+
        }
        send_page_0x10(ev, accum, 310u);
    }

    CuAssertTrue(tc, ant_bp_avg_power_window(3u, &res));
    CuAssertTrue(tc, res.valid);
    CuAssertDblEquals(tc, 2.50, res.span_s, 1e-4);
    CuAssertDblEquals(tc, 310.0, res.avg_watts, 0.5);
}

// 5. > 2.0 s staleness rejection (fresh at exactly 2.0 s, rejected at > 2.0 s).
static void test_bp_staleness_rejection(CuTest* tc)
{
    setup_bp(1000u);
    ant_bp_avg_result_t res;

    send_page_0x10(1u, 0u, 200u);
    s_now_2048 = (1000u + 1024u) & 0xFFFFFu; // +0.50 s
    send_page_0x10(2u, 200u, 200u);
    s_now_2048 = (1000u + 2048u) & 0xFFFFFu; // +1.00 s
    send_page_0x10(3u, 400u, 200u);

    uint32_t last_rx = s_now_2048;

    // Exactly 2.0 s (4096 ticks @ 2048 Hz = 256 ticks @ 128 Hz): still valid.
    s_now_2048 = (last_rx + 4096u) & 0xFFFFFu;
    CuAssertTrue(tc, ant_bp_avg_power_window(3u, &res));
    CuAssertTrue(tc, res.valid);
    CuAssertDblEquals(tc, 2.00, res.age_s, 1e-4);
    CuAssertDblEquals(tc, 200.0, res.avg_watts, 0.5);

    // 2.0 s + 1/128 s (4096 + 16 = 4112 ticks @ 2048 Hz): stale -> rejected!
    s_now_2048 = (last_rx + 4112u) & 0xFFFFFu;
    CuAssertTrue(tc, !ant_bp_avg_power_window(3u, &res));
    CuAssertTrue(tc, !res.valid);
    CuAssertDblEquals(tc, 0.0, ant_bp_avg_power(3u), 1e-6);
}

// 6. > 8.0 s gap auto-reset clears old samples so post-gap power is uncontaminated.
static void test_bp_gap_auto_reset(CuTest* tc)
{
    setup_bp(0u);
    ant_bp_avg_result_t res;

    // Push 4 samples at 100 W (0.5 s apart).
    uint8_t ev = 1u;
    uint16_t accum = 0u;
    for (int k = 0; k < 4; k++)
    {
        s_now_2048 = (uint32_t)k * 1024u;
        if (k > 0)
        {
            ev++;
            accum = (uint16_t)(accum + 100u);
        }
        send_page_0x10(ev, accum, 100u);
    }
    CuAssertIntEquals(tc, 4, ant_bp_avg_power_samples());

    // Advance by 8.5 s (> BP_MAX_GAP_TICKS = 8.0 s) and push a 300 W packet.
    s_now_2048 = (s_now_2048 + (uint32_t)(8.5 * 2048.0)) & 0xFFFFFu;
    ev++;
    accum = (uint16_t)(accum + 300u);
    send_page_0x10(ev, accum, 300u);

    // FIFO must have auto-reset before pushing -> only 1 sample buffered, window invalid.
    CuAssertIntEquals(tc, 1, ant_bp_avg_power_samples());
    CuAssertTrue(tc, !ant_bp_avg_power_window(3u, &res));

    // Next packet 0.80 s later at 300 W -> 2 samples, pure 300 W average.
    s_now_2048 = (s_now_2048 + 1638u) & 0xFFFFFu;
    ev++;
    accum = (uint16_t)(accum + 300u);
    send_page_0x10(ev, accum, 300u);

    CuAssertIntEquals(tc, 2, ant_bp_avg_power_samples());
    CuAssertTrue(tc, ant_bp_avg_power_window(3u, &res));
    CuAssertTrue(tc, res.valid);
    CuAssertDblEquals(tc, 300.0, res.avg_watts, 0.5);
}

// 7. Disconnect / search-timeout ANT events reset the FIFO.
static void test_bp_disconnect_events_reset_fifo(CuTest* tc)
{
    const uint8_t events[] = {
        EVENT_RX_SEARCH_TIMEOUT,
        EVENT_RX_FAIL_GO_TO_SEARCH,
        EVENT_CHANNEL_CLOSED
    };

    for (unsigned i = 0u; i < sizeof(events) / sizeof(events[0]); i++)
    {
        setup_bp(0u);
        send_page_0x10(1u, 0u, 150u);
        s_now_2048 = 1024u;
        send_page_0x10(2u, 150u, 150u);
        CuAssertIntEquals(tc, 2, ant_bp_avg_power_samples());

        send_bp_event(events[i]);

        ant_bp_avg_result_t res;
        CuAssertIntEquals(tc, 0, ant_bp_avg_power_samples());
        CuAssertTrue(tc, !ant_bp_avg_power_window(3u, &res));
        CuAssertTrue(tc, !res.valid);
    }
}

// 8. Single-interval fallback when 2 samples span > target + tol but <= target + 1 s.
static void test_bp_single_interval_fallback(CuTest* tc)
{
    setup_bp(0u);
    ant_bp_avg_result_t res;

    // 3.5 s gap between 2 packets (for seconds == 3: target = 3.0 s, max_tol = 3.0625 s, fallback <= 4.0 s).
    send_page_0x10(1u, 0u, 200u);
    s_now_2048 = (uint32_t)(3.5 * 2048.0);
    send_page_0x10(2u, 200u, 200u);

    CuAssertTrue(tc, ant_bp_avg_power_window(3u, &res));
    CuAssertTrue(tc, res.valid);
    CuAssertDblEquals(tc, 3.50, res.span_s, 0.02);
    CuAssertDblEquals(tc, 200.0, res.avg_watts, 0.5);

    // 4.5 s gap exceeds target + 1 s (4.0 s) -> rejected.
    setup_bp(0u);
    send_page_0x10(1u, 0u, 200u);
    s_now_2048 = (uint32_t)(4.5 * 2048.0);
    send_page_0x10(2u, 200u, 200u);
    CuAssertTrue(tc, !ant_bp_avg_power_window(3u, &res));
}

// 9. CTF delegation & staleness (runs LAST because ctf_power_in_use() latches true).
static void test_bp_ctf_delegation_and_staleness(CuTest* tc)
{
    setup_bp(0u);
    ant_bp_avg_result_t res;

    // Calibrate CTF offset = 590 (10 calibration pages).
    static const uint8_t cal_page[8] = { 0x01, 0x10, 0x01, 0x00, 0x00, 0x00, 0x02, 0x4E };
    for (int i = 0; i < 10; i++)
    {
        send_raw_bp_page(cal_page);
    }

    // Send 2 CTF main pages (known 89 W, delta_time = 0x0623 = 1571 / 2000 = 0.7855 s).
    static const uint8_t ctf_prev[8] = { 0x20, 0xD5, 0x00, 0xD5, 0xD6, 0x61, 0x79, 0xAE };
    static const uint8_t ctf_curr[8] = { 0x20, 0xD6, 0x00, 0xD5, 0xDC, 0x84, 0x7C, 0x36 };

    s_now_2048 = 1000u;
    send_raw_bp_page(ctf_prev);
    s_now_2048 = 2608u; // ~0.785 s later
    send_raw_bp_page(ctf_curr);

    // Advance 0.50 s after newest CTF packet.
    s_now_2048 = 2608u + 1024u;
    CuAssertTrue(tc, ant_bp_avg_power_window(3u, &res));
    CuAssertTrue(tc, res.valid);
    CuAssertIntEquals(tc, 2, res.sample_count);
    CuAssertDblEquals(tc, 89.0, res.avg_watts, 0.5);
    CuAssertDblEquals(tc, 1571.0 / 2000.0, res.span_s, 1e-4);
    CuAssertDblEquals(tc, 0.50, res.age_s, 1e-4);

    // Advance past 2.0 s staleness limit -> rejected!
    s_now_2048 = 2608u + 4112u;
    CuAssertTrue(tc, !ant_bp_avg_power_window(3u, &res));
    CuAssertTrue(tc, !res.valid);

    // Disconnect event resets CTF FIFO and clears ctf_in_use.
    send_bp_event(EVENT_CHANNEL_CLOSED);
    CuAssertIntEquals(tc, 0, ant_bp_avg_power_samples());
    CuAssertTrue(tc, !ctf_power_in_use());
}

// 10. CTF repeated coasting pages do NOT enqueue or refresh m_ctf_last_rx_128 staleness.
static void test_bp_ctf_coasting_duplicates_do_not_refresh_staleness(CuTest* tc)
{
    setup_bp(0u);
    ant_bp_avg_result_t res;

    static const uint8_t cal_page[8] = { 0x01, 0x10, 0x01, 0x00, 0x00, 0x00, 0x02, 0x4E };
    for (int i = 0; i < 10; i++)
    {
        send_raw_bp_page(cal_page);
    }

    static const uint8_t ctf_prev[8] = { 0x20, 0xD5, 0x00, 0xD5, 0xD6, 0x61, 0x79, 0xAE };
    static const uint8_t ctf_curr[8] = { 0x20, 0xD6, 0x00, 0xD5, 0xDC, 0x84, 0x7C, 0x36 };

    s_now_2048 = 0u;
    send_raw_bp_page(ctf_prev);
    s_now_2048 = 1638u; // t = 0.80 s
    send_raw_bp_page(ctf_curr);

    CuAssertIntEquals(tc, 2, ant_bp_avg_power_samples());
    CuAssertTrue(tc, ant_bp_avg_power_window(3u, &res));
    CuAssertDblEquals(tc, 89.0, res.avg_watts, 0.5);

    // Simulate coasting: PM repeats ctf_curr at 4 Hz for 3.0 s (12 duplicate frames).
    for (int k = 1; k <= 12; k++)
    {
        s_now_2048 = 1638u + (uint32_t)k * 512u;
        send_raw_bp_page(ctf_curr);
    }

    // FIFO must NOT have grown with duplicate frames.
    CuAssertIntEquals(tc, 2, ant_bp_avg_power_samples());

    // Now at t = 0.80 + 3.00 = 3.80 s (> 2.0 s after last REAL crank event at 0.80 s),
    // even though a duplicate frame just arrived at 3.80 s -> MUST be rejected as stale!
    CuAssertTrue(tc, !ant_bp_avg_power_window(3u, &res));
    CuAssertTrue(tc, !res.valid);
}

// 11. CTF > 8.0 s gap auto-resets FIFO to prevent 32.768 s 16-bit timestamp wrap aliasing.
static void test_bp_ctf_gap_auto_reset_prevents_32s_wrap_aliasing(CuTest* tc)
{
    setup_bp(0u);
    ant_bp_avg_result_t res;

    static const uint8_t cal_page[8] = { 0x01, 0x10, 0x01, 0x00, 0x00, 0x00, 0x02, 0x4E };
    for (int i = 0; i < 10; i++)
    {
        send_raw_bp_page(cal_page);
    }

    static const uint8_t ctf_0[8] = { 0x20, 0xD5, 0x00, 0xD5, 0xD6, 0x61, 0x79, 0xAE };
    static const uint8_t ctf_1[8] = { 0x20, 0xD6, 0x00, 0xD5, 0xDC, 0x84, 0x7C, 0x36 };

    s_now_2048 = 0u;
    send_raw_bp_page(ctf_0);
    s_now_2048 = 1608u; // ~0.785 s
    send_raw_bp_page(ctf_1);
    CuAssertIntEquals(tc, 2, ant_bp_avg_power_samples());

    // Rider pauses pedaling for 33.0 s (> 8.0 s gap, and 33.0 s mod 32.768 s = +0.232 s = 464 ticks!).
    // Without gap auto-reset, dt = 464 ticks (0.232 s) would look like an aliased high-power sprint.
    s_now_2048 = (1608u + (uint32_t)(33.0 * 2048.0)) & 0xFFFFFu;
    uint16_t ts_resume = (uint16_t)(0xDC84u + 464u);
    uint16_t ticks_resume = (uint16_t)(0x7C36u + 648u);
    uint8_t ctf_resume[8] = {
        0x20u, 0xD7u, 0x00u, 0xD5u,
        (uint8_t)(ts_resume >> 8), (uint8_t)(ts_resume & 0xFFu),
        (uint8_t)(ticks_resume >> 8), (uint8_t)(ticks_resume & 0xFFu)
    };
    send_raw_bp_page(ctf_resume);

    // Must have auto-reset FIFO before pushing -> only 1 sample, window invalid (no aliased spike!).
    CuAssertIntEquals(tc, 1, ant_bp_avg_power_samples());
    CuAssertTrue(tc, !ant_bp_avg_power_window(3u, &res));

    // Next real crank event 0.7855 s later (exact 89 W delta) -> clean valid average!
    s_now_2048 = (s_now_2048 + 1608u) & 0xFFFFFu;
    uint16_t ts_next = (uint16_t)(ts_resume + 0x0623u);
    uint16_t ticks_next = (uint16_t)(ticks_resume + 0x0288u);
    uint8_t ctf_next[8] = {
        0x20u, 0xD8u, 0x00u, 0xD5u,
        (uint8_t)(ts_next >> 8), (uint8_t)(ts_next & 0xFFu),
        (uint8_t)(ticks_next >> 8), (uint8_t)(ticks_next & 0xFFu)
    };
    send_raw_bp_page(ctf_next);

    CuAssertIntEquals(tc, 2, ant_bp_avg_power_samples());
    CuAssertTrue(tc, ant_bp_avg_power_window(3u, &res));
    CuAssertTrue(tc, res.valid);
    CuAssertDblEquals(tc, 89.0, res.avg_watts, 0.5);
    CuAssertDblEquals(tc, 1571.0 / 2000.0, res.span_s, 1e-4);
}

// 12. Disconnecting a CTF PM clears ctf_in_use so switching to a Page 0x10 PM works without reboot.
static void test_bp_ctf_disconnect_clears_in_use_for_page_0x10(CuTest* tc)
{
    const uint8_t disc_events[] = {
        EVENT_CHANNEL_CLOSED,
        EVENT_RX_SEARCH_TIMEOUT,
        EVENT_RX_FAIL_GO_TO_SEARCH
    };

    for (unsigned i = 0u; i < sizeof(disc_events) / sizeof(disc_events[0]); i++)
    {
        setup_bp(0u);
        static const uint8_t ctf_p[8] = { 0x20, 0x10, 0x00, 0xD5, 0x10, 0x00, 0x20, 0x00 };
        send_raw_bp_page(ctf_p);
        CuAssertTrue(tc, ctf_power_in_use());

        send_bp_event(disc_events[i]);
        CuAssertTrue(tc, !ctf_power_in_use());
        CuAssertIntEquals(tc, 0, ant_bp_avg_power_samples());
    }

    // Now receive Standard Page 0x10 packets at 240 W (1.25 Hz) and verify averaging works cleanly!
    ant_bp_avg_result_t res;
    s_now_2048 = 0u;
    send_page_0x10(1u, 1000u, 240u);
    s_now_2048 = 1638u; // 0.80 s
    send_page_0x10(2u, 1240u, 240u);
    s_now_2048 = 3277u; // 1.60 s
    send_page_0x10(3u, 1480u, 240u);

    CuAssertTrue(tc, !ctf_power_in_use());
    CuAssertIntEquals(tc, 3, ant_bp_avg_power_samples());
    CuAssertTrue(tc, ant_bp_avg_power_window(3u, &res));
    CuAssertTrue(tc, res.valid);
    CuAssertDblEquals(tc, 240.0, res.avg_watts, 0.5);
    CuAssertDblEquals(tc, 1.60, res.span_s, 0.02);
}

// 13. Ch 1 search keeps 10.6-min cooperative LP search (0xFE) and disables HP RX blackout (0x00).
static void test_bp_search_timeouts_avoid_ble_blackout(CuTest* tc)
{
    s_lp_search_timeout = 0xAAu;
    s_hp_search_timeout = 0xAAu;
    setup_bp(0u);
    CuAssertIntEquals(tc, 0xFE, (int)s_lp_search_timeout);
    CuAssertIntEquals(tc, 0x00, (int)s_hp_search_timeout);
}

// 14. Async close on TRACKING channel never recurses, drops stale RX, and unassigns on EVENT_CHANNEL_CLOSED.
static void test_bp_async_close_tracking_no_recursion_and_drops_stale_rx(CuTest* tc)
{
    setup_bp(0u);
    s_async_close = true;
    s_channel_status = STATUS_TRACKING_CHANNEL;

    // Receive live power packets so PM is actively paired & buffered.
    send_page_0x10(1u, 1000u, 200u);
    s_now_2048 = 1024u;
    send_page_0x10(2u, 1200u, 200u);
    CuAssertIntEquals(tc, 12345, (int)ant_bp_power_meter_id_get());
    CuAssertIntEquals(tc, 2, (int)ant_bp_avg_power_samples());

    // Unpair (0xFFFF) while tracking: S310 keeps STATUS_TRACKING_CHANNEL until EVENT_CHANNEL_CLOSED.
    uint32_t cb_before = s_cb_count;
    CuAssertIntEquals(tc, NRF_SUCCESS, (int)ant_bp_rx_close());
    CuAssertIntEquals(tc, 1, (int)s_close_calls);
    CuAssertIntEquals(tc, 0, (int)s_unassign_calls);
    CuAssertIntEquals(tc, 0, (int)ant_bp_power_meter_id_get());
    CuAssertIntEquals(tc, 0, (int)ant_bp_avg_power_samples());

    // Repeated close while already closing is a clean idempotent no-op.
    CuAssertIntEquals(tc, NRF_SUCCESS, (int)ant_bp_rx_close());
    CuAssertIntEquals(tc, 1, (int)s_close_calls);
    CuAssertIntEquals(tc, 0, (int)s_unassign_calls);

    // Queued stale RX and search timeout arriving before EVENT_CHANNEL_CLOSED MUST be dropped
    // (must NOT re-trigger BP_MSG_DEVICE_CONNECTED or overwrite RAM/flash).
    s_now_2048 = 1536u;
    send_page_0x10(3u, 1400u, 210u);
    send_bp_event(EVENT_RX_SEARCH_TIMEOUT);
    CuAssertIntEquals(tc, (int)cb_before, (int)s_cb_count);
    CuAssertIntEquals(tc, 0, (int)ant_bp_power_meter_id_get());
    CuAssertIntEquals(tc, 0, (int)ant_bp_avg_power_samples());

    // S310 completes async close: channel transitions to ASSIGNED and emits EVENT_CHANNEL_CLOSED.
    s_channel_status = STATUS_ASSIGNED_CHANNEL;
    send_bp_event(EVENT_CHANNEL_CLOSED);
    CuAssertIntEquals(tc, 1, (int)s_unassign_calls);
    CuAssertIntEquals(tc, STATUS_UNASSIGNED_CHANNEL, (int)s_channel_status);
    CuAssertIntEquals(tc, (int)(cb_before + 1u), (int)s_cb_count);
    CuAssertIntEquals(tc, (int)BP_MSG_DEVICE_CLOSED, (int)s_last_cb_state);
}

// 15. Switching PM directly while TRACKING defers configure/open until EVENT_CHANNEL_CLOSED.
static void test_bp_async_reopen_on_channel_closed(CuTest* tc)
{
    setup_bp(0u);
    s_async_close = true;
    s_channel_status = STATUS_TRACKING_CHANNEL;
    send_page_0x10(1u, 1000u, 220u);
    CuAssertIntEquals(tc, 12345, (int)ant_bp_power_meter_id_get());

    uint32_t open_before = s_open_calls;
    uint32_t assign_before = s_assign_calls;

    // Request switch to PM #54321 while Ch 1 is still TRACKING PM #12345.
    CuAssertIntEquals(tc, NRF_SUCCESS, (int)ant_bp_rx_init(on_bp_evt_cb, 54321u));
    ant_bp_rx_start();

    // Exactly one async close issued; no premature assign/open/unassign while closing.
    CuAssertIntEquals(tc, 1, (int)s_close_calls);
    CuAssertIntEquals(tc, 0, (int)s_unassign_calls);
    CuAssertIntEquals(tc, (int)assign_before, (int)s_assign_calls);
    CuAssertIntEquals(tc, (int)open_before, (int)s_open_calls);

    // Stale RX from old PM before EVENT_CHANNEL_CLOSED is ignored.
    uint32_t cb_before = s_cb_count;
    send_page_0x10(2u, 1220u, 220u);
    CuAssertIntEquals(tc, (int)cb_before, (int)s_cb_count);

    // S310 finishes close -> emits EVENT_CHANNEL_CLOSED -> reconfigures to 54321 and opens!
    s_channel_status = STATUS_ASSIGNED_CHANNEL;
    send_bp_event(EVENT_CHANNEL_CLOSED);
    CuAssertIntEquals(tc, 0, (int)s_unassign_calls);
    CuAssertIntEquals(tc, 54321, (int)s_configured_device_id);
    CuAssertIntEquals(tc, (int)(open_before + 1u), (int)s_open_calls);
    CuAssertIntEquals(tc, STATUS_SEARCHING_CHANNEL, (int)s_channel_status);

    // Now RX from new PM #54321 connects and reports power cleanly.
    s_connected_device_id = 54321u;
    s_channel_status = STATUS_TRACKING_CHANNEL;
    s_now_2048 = 2048u;
    send_page_0x10(1u, 0u, 265u);
    CuAssertIntEquals(tc, 54321, (int)ant_bp_power_meter_id_get());
    CuAssertIntEquals(tc, (int)BP_MSG_POWER_DATA, (int)s_last_cb_state);
    CuAssertIntEquals(tc, 265, (int)s_last_cb_data);
}

// 16. Rapid unpair -> re-pair -> unpair while closing cancels deferred reopen cleanly.
static void test_bp_async_rapid_unpair_repair_unpair_cancels_reopen(CuTest* tc)
{
    setup_bp(0u);
    s_async_close = true;
    s_channel_status = STATUS_TRACKING_CHANNEL;

    uint32_t open_before = s_open_calls;

    CuAssertIntEquals(tc, NRF_SUCCESS, (int)ant_bp_rx_close());
    CuAssertIntEquals(tc, NRF_SUCCESS, (int)ant_bp_rx_init(on_bp_evt_cb, 54321u));
    ant_bp_rx_start();
    CuAssertIntEquals(tc, NRF_SUCCESS, (int)ant_bp_rx_close());

    // Still only a single sd_ant_channel_close() call.
    CuAssertIntEquals(tc, 1, (int)s_close_calls);

    // When EVENT_CHANNEL_CLOSED arrives, must unassign and NOT reopen.
    s_channel_status = STATUS_ASSIGNED_CHANNEL;
    send_bp_event(EVENT_CHANNEL_CLOSED);
    CuAssertIntEquals(tc, 1, (int)s_unassign_calls);
    CuAssertIntEquals(tc, (int)open_before, (int)s_open_calls);
    CuAssertIntEquals(tc, STATUS_UNASSIGNED_CHANNEL, (int)s_channel_status);
}

// 17. Close race where channel already closed to ASSIGNED (WRONG_STATE) unassigns cleanly without looping.
static void test_bp_close_wrong_state_race_unassigns_cleanly(CuTest* tc)
{
    setup_bp(0u);
    s_async_close = true;
    s_channel_status = STATUS_SEARCHING_CHANNEL;
    s_close_err_once = NRF_ANT_ERROR_CHANNEL_IN_WRONG_STATE;
    s_close_err_next_status = STATUS_ASSIGNED_CHANNEL;

    CuAssertIntEquals(tc, NRF_SUCCESS, (int)ant_bp_rx_close());
    CuAssertIntEquals(tc, 1, (int)s_close_calls);
    CuAssertIntEquals(tc, 1, (int)s_unassign_calls);
    CuAssertIntEquals(tc, STATUS_UNASSIGNED_CHANNEL, (int)s_channel_status);
}

// 18. Stale queued EVENT_CHANNEL_CLOSED while new channel is actively OPEN is ignored (no RX drop desync).
static void test_bp_stale_channel_closed_while_open_ignored(CuTest* tc)
{
    setup_bp(0u);
    s_async_close = true;
    s_channel_status = STATUS_SEARCHING_CHANNEL;

    // Deliver a stale EVENT_CHANNEL_CLOSED while hardware is actively SEARCHING (new session already opened).
    uint32_t cb_before = s_cb_count;
    send_bp_event_raw(EVENT_CHANNEL_CLOSED);
    CuAssertIntEquals(tc, 0, (int)s_unassign_calls);
    CuAssertIntEquals(tc, (int)cb_before, (int)s_cb_count);

    // Subsequent RX packets must STILL be accepted (m_ch_state remained BP_CH_STATE_OPEN).
    s_channel_status = STATUS_TRACKING_CHANNEL;
    send_page_0x10(1u, 1000u, 245u);
    CuAssertIntEquals(tc, 12345, (int)ant_bp_power_meter_id_get());
    CuAssertIntEquals(tc, (int)BP_MSG_POWER_DATA, (int)s_last_cb_state);
    CuAssertIntEquals(tc, 245, (int)s_last_cb_data);
}

// 19. Unresolved WRONG_STATE on close returns error and does NOT wedge m_ch_state in CLOSING.
static void test_bp_close_unresolved_wrong_state_does_not_wedge(CuTest* tc)
{
    setup_bp(0u);
    s_async_close = true;
    s_channel_status = STATUS_TRACKING_CHANNEL;
    s_close_err_once = NRF_ANT_ERROR_CHANNEL_IN_WRONG_STATE;
    s_close_err_next_status = STATUS_TRACKING_CHANNEL;

    CuAssertIntEquals(tc, (int)NRF_ANT_ERROR_CHANNEL_IN_WRONG_STATE, (int)ant_bp_rx_close());
    CuAssertIntEquals(tc, 1, (int)s_close_calls);

    // A retry must NOT be skipped by a wedged BP_CH_STATE_CLOSING flag!
    CuAssertIntEquals(tc, NRF_SUCCESS, (int)ant_bp_rx_close());
    CuAssertIntEquals(tc, 2, (int)s_close_calls);
}

int main(void)
{
    CuString* output = CuStringNew();
    CuSuite*  suite  = CuSuiteNew();

    SUITE_ADD_TEST(suite, test_bp_1_25hz_window_2_40s);
    SUITE_ADD_TEST(suite, test_bp_4hz_legacy_window_3_00s);
    SUITE_ADD_TEST(suite, test_bp_20bit_512s_wraparound);
    SUITE_ADD_TEST(suite, test_bp_accum_power_and_event_count_rollover);
    SUITE_ADD_TEST(suite, test_bp_staleness_rejection);
    SUITE_ADD_TEST(suite, test_bp_gap_auto_reset);
    SUITE_ADD_TEST(suite, test_bp_disconnect_events_reset_fifo);
    SUITE_ADD_TEST(suite, test_bp_single_interval_fallback);
    SUITE_ADD_TEST(suite, test_bp_ctf_delegation_and_staleness);
    SUITE_ADD_TEST(suite, test_bp_ctf_coasting_duplicates_do_not_refresh_staleness);
    SUITE_ADD_TEST(suite, test_bp_ctf_gap_auto_reset_prevents_32s_wrap_aliasing);
    SUITE_ADD_TEST(suite, test_bp_ctf_disconnect_clears_in_use_for_page_0x10);
    SUITE_ADD_TEST(suite, test_bp_search_timeouts_avoid_ble_blackout);
    SUITE_ADD_TEST(suite, test_bp_async_close_tracking_no_recursion_and_drops_stale_rx);
    SUITE_ADD_TEST(suite, test_bp_async_reopen_on_channel_closed);
    SUITE_ADD_TEST(suite, test_bp_async_rapid_unpair_repair_unpair_cancels_reopen);
    SUITE_ADD_TEST(suite, test_bp_close_wrong_state_race_unassigns_cleanly);
    SUITE_ADD_TEST(suite, test_bp_stale_channel_closed_while_open_ignored);
    SUITE_ADD_TEST(suite, test_bp_close_unresolved_wrong_state_does_not_wedge);

    CuSuiteRun(suite);
    CuSuiteSummary(suite, output);
    CuSuiteDetails(suite, output);
    printf("%s\n", output->buffer);

    return (suite->failCount > 0) ? 1 : 0;
}
