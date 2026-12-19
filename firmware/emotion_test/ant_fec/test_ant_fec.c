#include <stddef.h>
#include <stdint.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>
#include "cutest/CuTest.h"
#include "nrf51.h"
#include "nrf_error.h"
#include "ant_parameters.h"
#include "ant_interface.h"
#include "ble_ant.h"
#include "user_profile.h"
#include "calibration.h"
#include "boot_diag.h"
#include "ant_fec.h"

// ---------------------------------------------------------------------------
// Host stubs for ant_fec.c
// ---------------------------------------------------------------------------

static NRF_FICR_Type s_ficr = { .DEVICEID = { 0u, 12345u } };
NRF_FICR_Type *NRF_FICR = &s_ficr;

static user_profile_t s_profile;
static uint32_t s_store_calls = 0u;

void app_error_handler(uint32_t error_code, uint32_t line_num, const uint8_t * p_file_name)
{
    (void)error_code;
    (void)line_num;
    (void)p_file_name;
}

user_profile_t* user_profile_get(void)
{
    return &s_profile;
}

uint32_t user_profile_store(void)
{
    s_store_calls++;
    return NRF_SUCCESS;
}

uint32_t sd_ant_channel_assign(uint8_t ucChannel, uint8_t ucChannelType, uint8_t ucNetwork, uint8_t ucExtAssign)
{
    (void)ucChannel; (void)ucChannelType; (void)ucNetwork; (void)ucExtAssign;
    return NRF_SUCCESS;
}

uint32_t sd_ant_channel_id_set(uint8_t ucChannel, uint16_t usDeviceNumber, uint8_t ucDeviceType, uint8_t ucTransmitType)
{
    (void)ucChannel; (void)usDeviceNumber; (void)ucDeviceType; (void)ucTransmitType;
    return NRF_SUCCESS;
}

uint32_t sd_ant_channel_radio_freq_set(uint8_t ucChannel, uint8_t ucFreq)
{
    (void)ucChannel; (void)ucFreq;
    return NRF_SUCCESS;
}

uint32_t sd_ant_channel_period_set(uint8_t ucChannel, uint16_t usPeriod)
{
    (void)ucChannel; (void)usPeriod;
    return NRF_SUCCESS;
}

uint32_t sd_ant_channel_open(uint8_t ucChannel)
{
    (void)ucChannel;
    return NRF_SUCCESS;
}

uint32_t sd_ant_broadcast_message_tx(uint8_t ucChannel, uint8_t ucSize, uint8_t *pucMesg)
{
    (void)ucChannel; (void)ucSize; (void)pucMesg;
    return NRF_SUCCESS;
}

uint32_t ant_common_page_transmit(uint8_t ant_channel, uint8_t* common_page)
{
    (void)ant_channel; (void)common_page;
    return NRF_SUCCESS;
}

uint16_t ant_bp_power_meter_id_get(void)
{
    return 0u;
}

void boot_diag_fill_page_f4(uint8_t out_page[8])
{
    memset(out_page, 0, 8u);
}

uint8_t resistance_pct_get(uint16_t position)
{
    (void)position;
    return 0u;
}

uint8_t encode_resistance_level(irt_context_t * p_power_meas)
{
    (void)p_power_meas;
    return 0u;
}

bool calibration_is_active(void)
{
    return false;
}

void calibration_tx_state_get(calibration_tx_state_t* p_tx)
{
    if (p_tx != NULL)
    {
        memset(p_tx, 0, sizeof(*p_tx));
    }
}

bool calibration_should_send_page2(void)
{
    return false;
}

void calibration_on_response_sent(void)
{
}

void calibration_encode_page2(const calibration_tx_state_t* p_tx, uint8_t out[8])
{
    (void)p_tx;
    memset(out, 0, 8u);
}

void calibration_encode_page1_response(const calibration_tx_state_t* p_tx, uint8_t out[8])
{
    (void)p_tx;
    memset(out, 0, 8u);
}

calibration_rx_action_e calibration_decode_page1_request(const uint8_t buf[8])
{
    (void)buf;
    return CAL_RX_NONE;
}

calibration_rx_action_e calibration_decode_irt_command(const uint8_t buf[8], bool* p_skip_warmup)
{
    (void)buf;
    if (p_skip_warmup != NULL)
    {
        *p_skip_warmup = false;
    }
    return CAL_RX_NONE;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

static ant_ble_evt_handlers_t s_handlers;

static void setup_fixture(void)
{
    memset(&s_profile, 0, sizeof(s_profile));
    memset(&s_handlers, 0, sizeof(s_handlers));
    s_store_calls = 0u;
    s_profile.settings = 0x0080u;

    ant_fec_tx_init(&s_handlers);
}

static void send_page_f2(const uint8_t payload[8])
{
    ant_evt_t evt;
    memset(&evt, 0, sizeof(evt));
    evt.channel = ANT_FEC_TX_CHANNEL;
    evt.event = EVENT_RX;

    ANT_MESSAGE* p_msg = (ANT_MESSAGE*)evt.evt_buffer;
    memcpy(p_msg->ANT_MESSAGE_aucPayload, payload, 8u);

    ant_fec_rx_handle(&evt);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

static void test_user_profile_abi_108_bytes(CuTest* tc)
{
    CuAssertIntEquals(tc, 108, (int)sizeof(user_profile_t));
    CuAssertIntEquals(tc, 2, (int)offsetof(user_profile_t, settings));
    CuAssertIntEquals(tc, 12, (int)offsetof(user_profile_t, ca_temp));
}

static void test_page_f2_ignores_byte7_and_does_not_store(CuTest* tc)
{
    setup_fixture();

    const uint8_t page_f2[8] = {
        ANT_IRT_PAGE_SETTINGS,
        0xFFu, 0xFFu, // Drag invalid
        0xFFu, 0xFFu, // RR invalid
        0xFFu, 0xFFu, // ServoOffset invalid
        0x55u         // Retired Settings byte
    };

    send_page_f2(page_f2);

    CuAssertIntEquals(tc, 0x0080, (int)s_profile.settings);
    CuAssertIntEquals(tc, 0, (int)s_store_calls);
}

static void test_page_f2_updates_valid_fields_without_mutating_settings(CuTest* tc)
{
    setup_fixture();

    // Drag = 2500 (0x09C4) -> 0.0025f
    // RR = 12345 (0x3039) -> 12.345f
    // ServoOffset = 351 (0x015F) | persist MSB (0x8000) -> 0x815F
    // Byte 7 = 0x7F (must be ignored)
    const uint8_t page_f2[8] = {
        ANT_IRT_PAGE_SETTINGS,
        0xC4u, 0x09u,
        0x39u, 0x30u,
        0x5Fu, 0x81u,
        0x7Fu
    };

    send_page_f2(page_f2);

    CuAssertDblEquals(tc, 0.0025, s_profile.ca_drag, 1e-7);
    CuAssertDblEquals(tc, 12.345, s_profile.ca_rr, 1e-5);
    CuAssertIntEquals(tc, 351, (int)s_profile.servo_offset);
    CuAssertIntEquals(tc, 1, (int)s_store_calls);
    CuAssertIntEquals(tc, 0x0080, (int)s_profile.settings);
}

int main(void)
{
    CuString* output = CuStringNew();
    CuSuite*  suite  = CuSuiteNew();

    SUITE_ADD_TEST(suite, test_user_profile_abi_108_bytes);
    SUITE_ADD_TEST(suite, test_page_f2_ignores_byte7_and_does_not_store);
    SUITE_ADD_TEST(suite, test_page_f2_updates_valid_fields_without_mutating_settings);

    CuSuiteRun(suite);
    CuSuiteSummary(suite, output);
    CuSuiteDetails(suite, output);
    printf("%s\n", output->buffer);

    return (suite->failCount > 0) ? 1 : 0;
}
