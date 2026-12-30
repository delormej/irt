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
#include "magnet.h"
#include "irt_settings_codec.h"
#include "irt_ant_channels.h"
#include "battery.h"
#include "ant_fec.h"

// ---------------------------------------------------------------------------
// Host stubs for ant_fec.c
// ---------------------------------------------------------------------------

static NRF_FICR_Type s_ficr = { .DEVICEID = { 0u, 12345u } };
NRF_FICR_Type *NRF_FICR = &s_ficr;

static user_profile_t s_profile;
static uint32_t s_store_calls = 0u;
static uint8_t s_last_tx[8];
static uint32_t s_tx_calls = 0u;
static uint32_t s_f5_tx_calls = 0u;
static uint32_t s_app_error_calls = 0u;
static uint32_t s_coex_set_calls = 0u;
static uint8_t s_coex_channel = 0xFFu;
static bool s_coex_std_was_null = false;
static bool s_coex_adv_was_null = false;
static uint8_t s_coex_adv[8];
static uint32_t s_coex_ret = NRF_SUCCESS;
static uint32_t s_tx_ret = NRF_SUCCESS;
static uint32_t s_common_tx_calls = 0u;
static const uint8_t *s_last_common_page = NULL;

void app_error_handler(uint32_t error_code, uint32_t line_num, const uint8_t * p_file_name)
{
    (void)error_code;
    (void)line_num;
    (void)p_file_name;
    s_app_error_calls++;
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

uint32_t sd_ant_coex_config_set(uint8_t ucChannel, uint8_t *aucCoexConfig, uint8_t *aucAdvCoexConfig)
{
    s_coex_set_calls++;
    s_coex_channel = ucChannel;
    s_coex_std_was_null = (aucCoexConfig == NULL);
    s_coex_adv_was_null = (aucAdvCoexConfig == NULL);
    if (aucAdvCoexConfig != NULL)
    {
        memcpy(s_coex_adv, aucAdvCoexConfig, 8u);
    }
    else
    {
        memset(s_coex_adv, 0xFF, 8u);
    }
    return s_coex_ret;
}

uint32_t sd_ant_channel_open(uint8_t ucChannel)
{
    (void)ucChannel;
    return NRF_SUCCESS;
}

uint32_t sd_ant_broadcast_message_tx(uint8_t ucChannel, uint8_t ucSize, uint8_t *pucMesg)
{
    (void)ucChannel;
    if (pucMesg != NULL && ucSize >= 8u)
    {
        memcpy(s_last_tx, pucMesg, 8u);
        s_tx_calls++;
        if (pucMesg[0] == ANT_IRT_PAGE_MAG_CAL)
        {
            s_f5_tx_calls++;
        }
    }
    return s_tx_ret;
}

uint32_t ant_common_page_transmit(uint8_t ant_channel, uint8_t* common_page)
{
    (void)ant_channel;
    s_common_tx_calls++;
    s_last_common_page = common_page;
    return NRF_SUCCESS;
}

uint16_t ant_bp_power_meter_id_get(void)
{
    return 0u;
}

void boot_diag_fill_page_f4(uint8_t out_page[8])
{
    memset(out_page, 0, 8u);
    out_page[0] = ANT_IRT_PAGE_DIAGNOSTICS;
}

static uint8_t s_stub_f6[8] = { 0xF6u, 0xF8u, 0x00u, 0xFCu, 0x00u, 0x06u, 0x07u, 0x2Au };
static uint8_t s_stub_f7[8] = { 0xF7u, 0xD3u, 0x04u, 0x25u, 0x02u, 0x21u, 0x01u, 0x2Au };

void resistance_fill_page_f6(uint8_t out_page[8])
{
    memcpy(out_page, s_stub_f6, 8u);
}

void resistance_fill_page_f7(uint8_t out_page[8])
{
    memcpy(out_page, s_stub_f7, 8u);
}

uint8_t resistance_pct_get(uint16_t position)
{
    (void)position;
    return 0u;
}

uint8_t encode_resistance_level(const irt_context_t * p_power_meas)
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
static rc_evt_t s_last_rc_evt;
static uint32_t s_rc_evt_calls = 0u;
static uint32_t s_bp_evt_calls = 0u;
static ant_bp_message_type_e s_last_bp_state;
static uint16_t s_last_bp_data = 0u;

static void stub_on_set_resistance(rc_evt_t evt)
{
    s_last_rc_evt = evt;
    s_rc_evt_calls++;
}

static void stub_bp_evt_handler(ant_bp_message_type_e state, uint16_t data)
{
    s_last_bp_state = state;
    s_last_bp_data = data;
    s_bp_evt_calls++;
}

static void setup_fixture(void)
{
    memset(&s_profile, 0, sizeof(s_profile));
    memset(&s_handlers, 0, sizeof(s_handlers));
    memset(&s_last_rc_evt, 0, sizeof(s_last_rc_evt));
    memset(s_last_tx, 0, sizeof(s_last_tx));
    s_store_calls = 0u;
    s_tx_calls = 0u;
    s_f5_tx_calls = 0u;
    s_app_error_calls = 0u;
    s_tx_ret = NRF_SUCCESS;
    s_common_tx_calls = 0u;
    s_last_common_page = NULL;
    s_rc_evt_calls = 0u;
    s_bp_evt_calls = 0u;
    s_last_bp_state = 0;
    s_last_bp_data = 0u;
    s_profile.settings = 0x0080u;
    s_handlers.on_set_resistance = stub_on_set_resistance;
    s_handlers.bp_evt_handler = stub_bp_evt_handler;

    ant_fec_tx_init(&s_handlers);
}

static void send_rx_page(const uint8_t payload[8])
{
    ant_evt_t evt;
    memset(&evt, 0, sizeof(evt));
    evt.channel = ANT_FEC_TX_CHANNEL;
    evt.event = EVENT_RX;

    ANT_MESSAGE* p_msg = (ANT_MESSAGE*)evt.evt_buffer;
    memcpy(p_msg->ANT_MESSAGE_aucPayload, payload, 8u);

    ant_fec_rx_handle(&evt);
}

static void send_page_f2(const uint8_t payload[8])
{
    send_rx_page(payload);
}

static void drain_boot_diag(irt_context_t* p_ctx)
{
    ant_fec_tx_send(p_ctx);
    ant_fec_tx_send(p_ctx);
    ant_fec_tx_send(p_ctx);
}

static void request_data_page(uint8_t page_num)
{
    const uint8_t req[8] = {
        ANT_PAGE_REQUEST_DATA,
        0xFFu, 0xFFu, 0xFFu, 0xFFu,
        0x81u,
        page_num,
        0x01u
    };
    send_rx_page(req);
}

static void assert_tx_bytes(CuTest* tc, const uint8_t expected[8])
{
    for (int i = 0; i < 8; i++)
    {
        CuAssertIntEquals(tc, (int)expected[i], (int)s_last_tx[i]);
    }
}

static void sync_off_passive_slot(CuTest* tc, irt_context_t* p_ctx)
{
    for (int i = 0; i < 16; i++)
    {
        s_last_tx[0] = 0u;
        ant_fec_tx_send(p_ctx);
        if (s_last_tx[0] == SPECIFIC_TRAINER_PAGE)
        {
            return;
        }
    }
    CuFail(tc, "Failed to sync to SPECIFIC_TRAINER_PAGE (off-passive slot)");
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

static void test_page_46_requests_page_f5(CuTest* tc)
{
    setup_fixture();

    // Configure magnet module to GV-2: gap_offset=+120, version=2, bytes 4..5 reserved 0xFFFF, drum_delta_t=15.0.
    mag_calibration_factors_t factors = magnet_get_default_factors();
    factors.gap_offset = 120;
    magnet_init(&factors);
    magnet_set_drum_delta_t(15.0f);

    irt_context_t ctx;
    memset(&ctx, 0, sizeof(ctx));

    // Drain the 2 boot 0xF4 diagnostic broadcasts queued by ant_fec_tx_init().
    ant_fec_tx_send(&ctx);
    CuAssertIntEquals(tc, ANT_IRT_PAGE_DIAGNOSTICS, (int)s_last_tx[0]);
    ant_fec_tx_send(&ctx);
    CuAssertIntEquals(tc, ANT_IRT_PAGE_DIAGNOSTICS, (int)s_last_tx[0]);

    // Verify 0xF5 is NOT transmitted periodically across a full 130-message superframe.
    for (int i = 0; i < 130; i++)
    {
        ant_fec_tx_send(&ctx);
    }
    CuAssertIntEquals(tc, 0, (int)s_f5_tx_calls);

    // Inject Page 0x46 (Request Data Page) asking for Page 0xF5 once.
    const uint8_t req_f5[8] = {
        ANT_PAGE_REQUEST_DATA,
        0xFFu, 0xFFu, 0xFFu, 0xFFu,
        0x81u,
        ANT_IRT_PAGE_MAG_CAL,
        0x01u
    };
    send_rx_page(req_f5);

    // Next TX tick must transmit exact GV-2 payload.
    static const uint8_t gv2[8] = { 0xF5u, 0x78u, 0x00u, 0x02u, 0xFFu, 0xFFu, 0x1Eu, 0x00u };
    ant_fec_tx_send(&ctx);
    CuAssertIntEquals(tc, 1, (int)s_f5_tx_calls);
    for (int i = 0; i < 8; i++)
    {
        CuAssertIntEquals(tc, (int)gv2[i], (int)s_last_tx[i]);
    }

    // Subsequent tick resumes normal periodic telemetry (no extra 0xF5).
    ant_fec_tx_send(&ctx);
    CuAssertIntEquals(tc, 1, (int)s_f5_tx_calls);
    CuAssertTrue(tc, s_last_tx[0] != ANT_IRT_PAGE_MAG_CAL);
}

static void test_irt_settings_decode_servo_offset(CuTest* tc)
{
    bool persist = false;
    int16_t offset = 999;

    // GV-11: -150 RAM (persist=0) and Flash (persist=1)
    CuAssertTrue(tc, irt_settings_decode_servo_offset(0x6Au, 0x7Fu, &persist, &offset));
    CuAssertTrue(tc, !persist);
    CuAssertIntEquals(tc, -150, (int)offset);

    CuAssertTrue(tc, irt_settings_decode_servo_offset(0x6Au, 0xFFu, &persist, &offset));
    CuAssertTrue(tc, persist);
    CuAssertIntEquals(tc, -150, (int)offset);

    // GV-12: Signed 15-bit boundaries (persist=1)
    static const struct {
        uint8_t lsb;
        uint8_t msb;
        bool    expect_persist;
        int16_t expect_offset;
    } valid_cases[] = {
        { 0xFEu, 0xFFu, true,  -2   },
        { 0x9Bu, 0xFFu, true,  -101 },
        { 0x38u, 0xFFu, true,  -200 },
        { 0x0Cu, 0xFEu, true,  -500 },
        { 0xF4u, 0x81u, true,   500 },
        { 0x00u, 0x00u, false,  0   },
        { 0x00u, 0x80u, true,   0   },
        { 0x5Fu, 0x81u, true,   351 }
    };
    for (size_t i = 0; i < sizeof(valid_cases) / sizeof(valid_cases[0]); i++)
    {
        persist = !valid_cases[i].expect_persist;
        offset = 1234;
        CuAssertTrue(tc, irt_settings_decode_servo_offset(
            valid_cases[i].lsb, valid_cases[i].msb, &persist, &offset));
        CuAssertIntEquals(tc, (int)valid_cases[i].expect_persist, (int)persist);
        CuAssertIntEquals(tc, (int)valid_cases[i].expect_offset, (int)offset);
    }

    // GV-13: Reserved omit sentinel (-1): returns false, preserves p_persist, leaves offset untouched.
    offset = 77;
    persist = true;
    CuAssertTrue(tc, !irt_settings_decode_servo_offset(0xFFu, 0x7Fu, &persist, &offset));
    CuAssertTrue(tc, !persist);
    CuAssertIntEquals(tc, 77, (int)offset);

    persist = false;
    CuAssertTrue(tc, !irt_settings_decode_servo_offset(0xFFu, 0xFFu, &persist, &offset));
    CuAssertTrue(tc, persist);
    CuAssertIntEquals(tc, 77, (int)offset);

    // Out-of-range values: -501, +501, -16384, +16383 (both persist=0 and persist=1).
    static const struct {
        uint8_t lsb;
        uint8_t msb;
        bool    expect_persist;
    } invalid_cases[] = {
        { 0x0Bu, 0x7Eu, false }, // -501, persist=0
        { 0x0Bu, 0xFEu, true  }, // -501, persist=1
        { 0xF5u, 0x01u, false }, // +501, persist=0
        { 0xF5u, 0x81u, true  }, // +501, persist=1
        { 0x00u, 0x40u, false }, // -16384, persist=0
        { 0x00u, 0xC0u, true  }, // -16384, persist=1
        { 0xFFu, 0x3Fu, false }, // +16383, persist=0
        { 0xFFu, 0xBFu, true  }  // +16383, persist=1
    };
    for (size_t i = 0; i < sizeof(invalid_cases) / sizeof(invalid_cases[0]); i++)
    {
        persist = !invalid_cases[i].expect_persist;
        offset = -42;
        CuAssertTrue(tc, !irt_settings_decode_servo_offset(
            invalid_cases[i].lsb, invalid_cases[i].msb, &persist, &offset));
        CuAssertIntEquals(tc, (int)invalid_cases[i].expect_persist, (int)persist);
        CuAssertIntEquals(tc, -42, (int)offset);
    }

    // NULL output pointers are handled safely.
    CuAssertTrue(tc, irt_settings_decode_servo_offset(0x6Au, 0xFFu, NULL, NULL));
    CuAssertTrue(tc, !irt_settings_decode_servo_offset(0xFFu, 0xFFu, NULL, NULL));
}

static void test_fec_decode_wind_and_track(CuTest* tc)
{
    float coeff = -1.0f;
    int8_t speed_km = 99;
    float drafting = -1.0f;

    // GV-1: Nominal solo (0.51, 0 km/h, 1.00)
    irt_fec_decode_wind_resistance(0x33u, 0x7Fu, 0x64u, &coeff, &speed_km, &drafting);
    CuAssertDblEquals(tc, 0.51, coeff, 1e-5);
    CuAssertIntEquals(tc, 0, (int)speed_km);
    CuAssertDblEquals(tc, 1.00, drafting, 1e-5);

    // GV-2: Zero coeff + headwind + pack (0.00, +20 km/h, 0.65)
    irt_fec_decode_wind_resistance(0x00u, 0x93u, 0x41u, &coeff, &speed_km, &drafting);
    CuAssertDblEquals(tc, 0.00, coeff, 1e-6);
    CuAssertIntEquals(tc, 20, (int)speed_km);
    CuAssertDblEquals(tc, 0.65, drafting, 1e-5);

    // GV-3: Max coeff + tailwind + zero draft (1.86, -20 km/h, 0.00)
    irt_fec_decode_wind_resistance(0xBAu, 0x6Bu, 0x00u, &coeff, &speed_km, &drafting);
    CuAssertDblEquals(tc, 1.86, coeff, 1e-5);
    CuAssertIntEquals(tc, -20, (int)speed_km);
    CuAssertDblEquals(tc, 0.00, drafting, 1e-6);

    // GV-4: Extremes & out-of-range defaults
    irt_fec_decode_wind_resistance(0xBBu, 0x00u, 0x65u, &coeff, &speed_km, &drafting);
    CuAssertDblEquals(tc, 0.51, coeff, 1e-5);
    CuAssertIntEquals(tc, -127, (int)speed_km);
    CuAssertDblEquals(tc, 1.00, drafting, 1e-5);

    irt_fec_decode_wind_resistance(0xFFu, 0xFEu, 0xFFu, &coeff, &speed_km, &drafting);
    CuAssertDblEquals(tc, 0.51, coeff, 1e-5);
    CuAssertIntEquals(tc, 127, (int)speed_km);
    CuAssertDblEquals(tc, 1.00, drafting, 1e-5);

    irt_fec_decode_wind_resistance(0xFFu, 0xFFu, 0xFFu, &coeff, &speed_km, &drafting);
    CuAssertDblEquals(tc, 0.51, coeff, 1e-5);
    CuAssertIntEquals(tc, 0, (int)speed_km);
    CuAssertDblEquals(tc, 1.00, drafting, 1e-5);

    // GV-5..GV-7: Track grade boundaries & invalid sentinel
    CuAssertDblEquals(tc, 0.03, irt_fec_decode_track_grade(0x4Cu, 0x4Fu), 1e-5);   // +3.00%
    CuAssertDblEquals(tc, -0.055, irt_fec_decode_track_grade(0xFAu, 0x4Bu), 1e-5); // -5.50%
    CuAssertDblEquals(tc, 0.0, irt_fec_decode_track_grade(0x20u, 0x4Eu), 1e-6);    // 0.00%
    CuAssertDblEquals(tc, -2.0, irt_fec_decode_track_grade(0x00u, 0x00u), 1e-5);   // -200.00%
    CuAssertDblEquals(tc, 2.0, irt_fec_decode_track_grade(0x40u, 0x9Cu), 1e-5);    // +200.00%
    CuAssertDblEquals(tc, 0.0, irt_fec_decode_track_grade(0x41u, 0x9Cu), 1e-6);    // 40001 -> 0.0f
    CuAssertDblEquals(tc, 0.0, irt_fec_decode_track_grade(0xFFu, 0xFFu), 1e-6);    // 0xFFFF -> 0.0f
}

static void test_page_46_uninitialized_sim_and_capabilities(CuTest* tc)
{
    setup_fixture();

    irt_context_t ctx;
    memset(&ctx, 0, sizeof(ctx));
    drain_boot_diag(&ctx);

    // GV-4 boot default for Page 0x32 (Wind Resistance)
    static const uint8_t gv4_default[8] = { 0x32u, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0xFFu };
    request_data_page(WIND_RESISTANCE_PAGE);
    ant_fec_tx_send(&ctx);
    assert_tx_bytes(tc, gv4_default);

    // GV-7 boot default for Page 0x33 (Track Resistance)
    ant_fec_tx_send(&ctx);
    static const uint8_t gv7_default[8] = { 0x33u, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0xFFu };
    request_data_page(TRACK_RESISTANCE_PAGE);
    ant_fec_tx_send(&ctx);
    assert_tx_bytes(tc, gv7_default);

    // GV-8 (v2.1.5) for Page 0x36 (FE Capabilities)
    ant_fec_tx_send(&ctx);
    static const uint8_t gv8_v215[8] = { 0x36u, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0x07u };
    request_data_page(FE_CAPABILITIES_PAGE);
    ant_fec_tx_send(&ctx);
    assert_tx_bytes(tc, gv8_v215);

    // GV-9 Init for Page 0x47 (Command Status)
    ant_fec_tx_send(&ctx);
    static const uint8_t gv9_init[8] = { 0x47u, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0xFFu };
    request_data_page(COMMAND_STATUS_PAGE);
    ant_fec_tx_send(&ctx);
    assert_tx_bytes(tc, gv9_init);
}

static void test_page_32_wind_resistance_rx_and_tx(CuTest* tc)
{
    setup_fixture();

    irt_context_t ctx;
    memset(&ctx, 0, sizeof(ctx));
    drain_boot_diag(&ctx);

    // Inject GV-2: windCoeff=0.00, windSpeed=+20 km/h, drafting=0.65
    static const uint8_t gv2[8] = { 0x32u, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0x00u, 0x93u, 0x41u };
    send_rx_page(gv2);

    CuAssertIntEquals(tc, 1, (int)s_rc_evt_calls);
    CuAssertIntEquals(tc, WIND_RESISTANCE_PAGE, (int)s_last_rc_evt.operation);
    CuAssertDblEquals(tc, 0.00, s_last_rc_evt.wind.wind_coefficient, 1e-6);
    CuAssertIntEquals(tc, 20, (int)s_last_rc_evt.wind.wind_speed_km);
    CuAssertDblEquals(tc, 0.65, s_last_rc_evt.wind.drafting_factor, 1e-5);

    // Request Page 0x32 via 0x46 -> exact echo of GV-2
    request_data_page(WIND_RESISTANCE_PAGE);
    ant_fec_tx_send(&ctx);
    assert_tx_bytes(tc, gv2);

    // Request Page 0x47 via 0x46 -> PASS status with seq=0 and GV-2 bytes
    ant_fec_tx_send(&ctx);
    static const uint8_t expected_status[8] = { 0x47u, 0x32u, 0x00u, 0x00u, 0xFFu, 0x00u, 0x93u, 0x41u };
    request_data_page(COMMAND_STATUS_PAGE);
    ant_fec_tx_send(&ctx);
    assert_tx_bytes(tc, expected_status);

    // Inject GV-3: windCoeff=1.86, windSpeed=-20 km/h, drafting=0.00
    static const uint8_t gv3[8] = { 0x32u, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0xBAu, 0x6Bu, 0x00u };
    send_rx_page(gv3);
    CuAssertIntEquals(tc, 2, (int)s_rc_evt_calls);
    CuAssertDblEquals(tc, 1.86, s_last_rc_evt.wind.wind_coefficient, 1e-5);
    CuAssertIntEquals(tc, -20, (int)s_last_rc_evt.wind.wind_speed_km);
    CuAssertDblEquals(tc, 0.00, s_last_rc_evt.wind.drafting_factor, 1e-6);
}

static void test_page_33_track_resistance_rx_and_tx(CuTest* tc)
{
    setup_fixture();

    irt_context_t ctx;
    memset(&ctx, 0, sizeof(ctx));
    drain_boot_diag(&ctx);

    // Inject GV-5: grade=+3.00% (0.03), crr=0.00400
    static const uint8_t gv5[8] = { 0x33u, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0x4Cu, 0x4Fu, 0x50u };
    send_rx_page(gv5);

    CuAssertIntEquals(tc, 1, (int)s_rc_evt_calls);
    CuAssertIntEquals(tc, TRACK_RESISTANCE_PAGE, (int)s_last_rc_evt.operation);
    CuAssertDblEquals(tc, 0.03, s_last_rc_evt.track.grade, 1e-5);
    CuAssertDblEquals(tc, 0.004, s_last_rc_evt.track.crr, 1e-6);

    // Request Page 0x33 via 0x46 -> exact echo of GV-5
    request_data_page(TRACK_RESISTANCE_PAGE);
    ant_fec_tx_send(&ctx);
    assert_tx_bytes(tc, gv5);

    // Request Page 0x47 via 0x46 -> exact GV-9 PASS payload
    ant_fec_tx_send(&ctx);
    static const uint8_t gv9_pass[8] = { 0x47u, 0x33u, 0x00u, 0x00u, 0xFFu, 0x4Cu, 0x4Fu, 0x50u };
    request_data_page(COMMAND_STATUS_PAGE);
    ant_fec_tx_send(&ctx);
    assert_tx_bytes(tc, gv9_pass);

    // Inject GV-6: grade=-5.50% (-0.055), crr=0.00700
    static const uint8_t gv6[8] = { 0x33u, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0xFAu, 0x4Bu, 0x8Cu };
    send_rx_page(gv6);
    CuAssertIntEquals(tc, 2, (int)s_rc_evt_calls);
    CuAssertDblEquals(tc, -0.055, s_last_rc_evt.track.grade, 1e-5);
    CuAssertDblEquals(tc, 0.007, s_last_rc_evt.track.crr, 1e-6);

    // Inject GV-7: invalid 0xFFFF / 0xFF -> defaults grade=0.0f, crr=0.004f
    static const uint8_t gv7[8] = { 0x33u, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0xFFu };
    send_rx_page(gv7);
    CuAssertIntEquals(tc, 3, (int)s_rc_evt_calls);
    CuAssertDblEquals(tc, 0.0, s_last_rc_evt.track.grade, 1e-6);
    CuAssertDblEquals(tc, 0.004, s_last_rc_evt.track.crr, 1e-6);
}

static void test_page_f2_negative_servo_offset_rx_and_tx(CuTest* tc)
{
    setup_fixture();

    irt_context_t ctx;
    memset(&ctx, 0, sizeof(ctx));
    drain_boot_diag(&ctx);

    // GV-11 RAM RX: servo_offset = -150, persist = 0 -> updates RAM, no flash store.
    static const uint8_t gv11_ram[8] = { 0xF2u, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0x6Au, 0x7Fu, 0x00u };
    send_page_f2(gv11_ram);
    CuAssertIntEquals(tc, -150, (int)s_profile.servo_offset);
    CuAssertIntEquals(tc, 0, (int)s_store_calls);

    // GV-11 Flash RX: servo_offset = -150, persist = 1 -> updates and persists once.
    s_profile.servo_offset = 0;
    static const uint8_t gv11_flash[8] = { 0xF2u, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0x6Au, 0xFFu, 0x00u };
    send_page_f2(gv11_flash);
    CuAssertIntEquals(tc, -150, (int)s_profile.servo_offset);
    CuAssertIntEquals(tc, 1, (int)s_store_calls);

    // Drag + RR update with GV-13 omit sentinel (0xFFFF, persist=1):
    // must preserve servo_offset == -150 AND still call user_profile_store()!
    static const uint8_t drag_rr_only[8] = { 0xF2u, 0x70u, 0x3Du, 0xAAu, 0x3Au, 0xFFu, 0xFFu, 0x00u };
    send_page_f2(drag_rr_only);
    CuAssertIntEquals(tc, -150, (int)s_profile.servo_offset);
    CuAssertIntEquals(tc, 2, (int)s_store_calls);

    // Out-of-range offset (-501, persist=1) must be ignored without storing.
    static const uint8_t oor_offset[8] = { 0xF2u, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0x0Bu, 0xFEu, 0x00u };
    send_page_f2(oor_offset);
    CuAssertIntEquals(tc, -150, (int)s_profile.servo_offset);
    CuAssertIntEquals(tc, 2, (int)s_store_calls);

    // Request Page 0xF2 via 0x46 -> assert exact GV-11 Device TX bytes.
    s_profile.settings = 0x00u;
    static const uint8_t gv11_tx[8] = { 0xF2u, 0x70u, 0x3Du, 0xAAu, 0x3Au, 0x6Au, 0xFFu, 0x00u };
    request_data_page(ANT_IRT_PAGE_SETTINGS);
    ant_fec_tx_send(&ctx);
    assert_tx_bytes(tc, gv11_tx);
}

static void test_page_f3_sentinel_checks_and_recovery(CuTest* tc)
{
    setup_fixture();

    s_profile.power_meter_ant_id = 0x1234u;
    s_profile.power_adjust_seconds = 3u;
    s_profile.power_average_seconds = 3u;
    s_profile.servo_smoothing_steps = 2u;
    s_profile.min_adjust_speed_mps = 4u;

    // Incoming 0xFF (PowerAdjustSeconds) and 0x7F (PowerAverageSeconds) with Persist=1:
    // must leave stored fields unchanged and must NOT persist.
    const uint8_t omit_ff_7f[8] = {
        ANT_IRT_PAGE_POWER_ADJUST,
        0x34u, 0x12u,
        0xFFu, // PowerAdjustSeconds omit sentinel
        0x7Fu, // PowerAverageSeconds legacy omit sentinel
        2u,
        4u,
        0xFFu  // Persist = 1
    };
    send_rx_page(omit_ff_7f);
    CuAssertIntEquals(tc, 3, (int)s_profile.power_adjust_seconds);
    CuAssertIntEquals(tc, 3, (int)s_profile.power_average_seconds);
    CuAssertIntEquals(tc, 0, (int)s_store_calls);
    CuAssertIntEquals(tc, 1, (int)s_bp_evt_calls);
    CuAssertIntEquals(tc, FEC_MSG_NEW_DEVICE_ID, (int)s_last_bp_state);
    CuAssertIntEquals(tc, 0x1234, (int)s_last_bp_data);

    // Incoming 0xFF for both fields with Persist=1: also ignored, no store.
    const uint8_t omit_ff_ff[8] = {
        ANT_IRT_PAGE_POWER_ADJUST,
        0x34u, 0x12u,
        0xFFu,
        0xFFu,
        2u,
        4u,
        0xFFu
    };
    send_rx_page(omit_ff_ff);
    CuAssertIntEquals(tc, 3, (int)s_profile.power_adjust_seconds);
    CuAssertIntEquals(tc, 3, (int)s_profile.power_average_seconds);
    CuAssertIntEquals(tc, 0, (int)s_store_calls);

    // Valid update (3 -> 5, 3 -> 4) with Persist=1 applies and persists once.
    const uint8_t valid_update[8] = {
        ANT_IRT_PAGE_POWER_ADJUST,
        0x34u, 0x12u,
        5u,
        4u,
        2u,
        4u,
        0xFFu
    };
    send_rx_page(valid_update);
    CuAssertIntEquals(tc, 5, (int)s_profile.power_adjust_seconds);
    CuAssertIntEquals(tc, 4, (int)s_profile.power_average_seconds);
    CuAssertIntEquals(tc, 1, (int)s_store_calls);

    // Recovery: stored 0xFF / 0x7F can now be overwritten by valid values (3 / 3).
    s_profile.power_adjust_seconds = 0xFFu;
    s_profile.power_average_seconds = 0x7Fu;
    const uint8_t recover_values[8] = {
        ANT_IRT_PAGE_POWER_ADJUST,
        0x34u, 0x12u,
        3u,
        3u,
        2u,
        4u,
        0xFFu
    };
    send_rx_page(recover_values);
    CuAssertIntEquals(tc, 3, (int)s_profile.power_adjust_seconds);
    CuAssertIntEquals(tc, 3, (int)s_profile.power_average_seconds);
    CuAssertIntEquals(tc, 2, (int)s_store_calls);

    // Recovery: stored 0xFF for power_average_seconds can also be overwritten.
    s_profile.power_average_seconds = 0xFFu;
    send_rx_page(recover_values);
    CuAssertIntEquals(tc, 3, (int)s_profile.power_average_seconds);
    CuAssertIntEquals(tc, 3, (int)s_store_calls);
}

static void test_encode_page_and_apply_set_servo(CuTest* tc)
{
    setup_fixture();

    s_profile.user_weight_kg = 7500u;     /* 75.00 kg */
    s_profile.total_weight_kg = 8500u;    /* bike = 10.00 kg -> 200 (0x00C8) in 0.05 kg */
    s_profile.wheel_size_mm = 2096u;
    s_profile.ca_drag = 0.0025f;
    s_profile.ca_rr = 12.345f;
    s_profile.servo_offset = -150;
    s_profile.power_meter_ant_id = 0x1234u;
    s_profile.power_adjust_seconds = 3u;
    s_profile.power_average_seconds = 4u;
    s_profile.servo_smoothing_steps = 2u;
    s_profile.min_adjust_speed_mps = 40u;

    irt_context_t ctx;
    memset(&ctx, 0, sizeof(ctx));
    ctx.servo_position = 1200u;
    ctx.resistance_level = 250u;
    ctx.accum_flywheel_ticks = 0x1234u;
    ctx.temp = 24.6f;
    ctx.power_meter_paired = true;
    ctx.battery_status.operating_time = 0x010203u;
    ctx.battery_status.fractional_volt = 0x80u;
    ctx.battery_status.coarse_volt = 0x08u;
    ctx.battery_status.status = 0x02u;
    ctx.battery_status.resolution = 1u;

    uint8_t page[8];
    CuAssertTrue(tc, ant_fec_encode_page(USER_CONFIGURATION_PAGE, &ctx, page));
    CuAssertIntEquals(tc, 0x37, (int)page[0]);
    CuAssertIntEquals(tc, 0x4C, (int)page[1]); /* 7500 = 0x1D4C */
    CuAssertIntEquals(tc, 0x1D, (int)page[2]);

    CuAssertTrue(tc, ant_fec_encode_page(ANT_PAGE_BATTERY_STATUS, &ctx, page));
    const uint8_t exp_bat[8] = { 0x52, 0xFF, 0x11, 0x03, 0x02, 0x01, 0x80, 0xA8 };
    for (int i = 0; i < 8; i++)
    {
        CuAssertIntEquals(tc, (int)exp_bat[i], (int)page[i]);
    }
    CuAssertTrue(tc, !ant_fec_encode_page(ANT_PAGE_BATTERY_STATUS, NULL, page));

    CuAssertTrue(tc, ant_fec_encode_page(ANT_IRT_PAGE_EXTRA_INFO, &ctx, page));
    CuAssertIntEquals(tc, 0xF1, (int)page[0]);
    CuAssertIntEquals(tc, 0xB0, (int)page[1]); /* 1200 = 0x04B0 */
    CuAssertIntEquals(tc, 0x04, (int)page[2]);
    CuAssertIntEquals(tc, 0xFA, (int)page[3]); /* 250 */
    CuAssertIntEquals(tc, 0x34, (int)page[5]);
    CuAssertIntEquals(tc, 0x12, (int)page[6]);
    CuAssertIntEquals(tc, 25 | 0x80, (int)page[7]); /* rounded 24.6 + PM paired */
    CuAssertTrue(tc, !ant_fec_encode_page(ANT_IRT_PAGE_EXTRA_INFO, NULL, page));

    CuAssertTrue(tc, ant_fec_encode_page(ANT_IRT_PAGE_SETTINGS, NULL, page));
    CuAssertIntEquals(tc, 0xF2, (int)page[0]);
    CuAssertTrue(tc, ant_fec_encode_page(ANT_IRT_PAGE_POWER_ADJUST, NULL, page));
    CuAssertIntEquals(tc, 0xF3, (int)page[0]);
    CuAssertTrue(tc, ant_fec_encode_page(ANT_IRT_PAGE_DIAGNOSTICS, NULL, page));
    CuAssertIntEquals(tc, 0xF4, (int)page[0]);
    CuAssertTrue(tc, ant_fec_encode_page(ANT_IRT_PAGE_MAG_CAL, NULL, page));
    CuAssertIntEquals(tc, 0xF5, (int)page[0]);
    CuAssertTrue(tc, !ant_fec_encode_page(0x99u, &ctx, page));

    /* ant_fec_apply_set_servo uses payload[3..4] (matching RC_EVT_SET_SERVO) */
    uint8_t servo_cmd[8] = { 0xF0, 0x61, 0xFF, 0x4C, 0x04, 0xFF, 0xFF, 0xFF }; /* 1100 = 0x044C */
    ant_fec_apply_set_servo(servo_cmd);
    CuAssertIntEquals(tc, 1, (int)s_rc_evt_calls);
    CuAssertIntEquals(tc, RESISTANCE_SET_SERVO_POS, (int)s_last_rc_evt.operation);
    CuAssertIntEquals(tc, 0x4C, (int)s_last_rc_evt.pBuffer[0]);
    CuAssertIntEquals(tc, 0x04, (int)s_last_rc_evt.pBuffer[1]);
}

static void test_ant_fec_coex_priority_config_and_fault_tolerance(CuTest* tc)
{
    ant_ble_evt_handlers_t handlers;
    memset(&handlers, 0, sizeof(handlers));

    s_app_error_calls = 0u;
    s_coex_set_calls = 0u;
    s_coex_channel = 0xFFu;
    s_coex_std_was_null = false;
    s_coex_adv_was_null = true;
    memset(s_coex_adv, 0xAA, sizeof(s_coex_adv));
    s_coex_ret = NRF_SUCCESS;

    /* Boot / advertising default: Normal ANT priority (0x01) so BLE adv is not preempted */
    ant_fec_tx_init(&handlers);

    CuAssertIntEquals(tc, 1, (int)s_coex_set_calls);
    CuAssertIntEquals(tc, ANT_FEC_TX_CHANNEL, (int)s_coex_channel);
    CuAssertTrue(tc, s_coex_std_was_null);
    CuAssertTrue(tc, !s_coex_adv_was_null);
    CuAssertIntEquals(tc, 0x01, (int)s_coex_adv[0]);
    CuAssertIntEquals(tc, 0x01, (int)s_coex_adv[1]);
    for (int i = 2; i < 8; i++)
    {
        CuAssertIntEquals(tc, 0x00, (int)s_coex_adv[i]);
    }
    CuAssertIntEquals(tc, 0, (int)s_app_error_calls);

    /* BLE connected: elevate ANT priority to High (0x02) to protect 4 Hz FE-C */
    ant_fec_coex_set_high_priority(true);
    CuAssertIntEquals(tc, 2, (int)s_coex_set_calls);
    CuAssertIntEquals(tc, 0x01, (int)s_coex_adv[0]);
    CuAssertIntEquals(tc, 0x02, (int)s_coex_adv[1]);
    CuAssertIntEquals(tc, 0, (int)s_app_error_calls);

    /* BLE disconnected: restore Normal priority (0x01) for fair advertising */
    ant_fec_coex_set_high_priority(false);
    CuAssertIntEquals(tc, 3, (int)s_coex_set_calls);
    CuAssertIntEquals(tc, 0x01, (int)s_coex_adv[0]);
    CuAssertIntEquals(tc, 0x01, (int)s_coex_adv[1]);
    CuAssertIntEquals(tc, 0, (int)s_app_error_calls);

    /* Non-NRF_SUCCESS from sd_ant_coex_config_set must never call APP_ERROR_CHECK */
    s_coex_ret = NRF_ERROR_INVALID_PARAM;
    ant_fec_coex_set_high_priority(true);
    CuAssertIntEquals(tc, 4, (int)s_coex_set_calls);
    CuAssertIntEquals(tc, 0, (int)s_app_error_calls);
    s_coex_ret = NRF_SUCCESS;
}

static void test_page_71_sequence_skips_0xff_on_wrap(CuTest* tc)
{
    ant_ble_evt_handlers_t handlers;
    memset(&handlers, 0, sizeof(handlers));
    handlers.on_set_resistance = stub_on_set_resistance;
    s_rc_evt_calls = 0u;
    s_tx_calls = 0u;
    ant_fec_tx_init(&handlers);

    /* First Target Power command (200 W = 800 = 0x0320): 0xFF -> 0x00 */
    ant_evt_t rx;
    memset(&rx, 0, sizeof(rx));
    rx.event = EVENT_RX;
    ANT_MESSAGE* p_mesg = (ANT_MESSAGE*)rx.evt_buffer;
    uint8_t p49[8] = { TARGET_POWER_PAGE, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x20, 0x03 };
    memcpy(p_mesg->ANT_MESSAGE_aucPayload, p49, 8u);
    ant_fec_rx_handle(&rx);

    /* Request Page 71 and verify sequence == 0 */
    uint8_t req71[8] = { ANT_PAGE_REQUEST_DATA, 0xFF, 0xFF, 0xFF, 0xFF, 0x01, COMMAND_STATUS_PAGE, 0x01 };
    memcpy(p_mesg->ANT_MESSAGE_aucPayload, req71, 8u);
    ant_fec_rx_handle(&rx);
    irt_context_t ctx;
    memset(&ctx, 0, sizeof(ctx));
    memset(s_last_tx, 0, sizeof(s_last_tx));
    for (int i = 0; i < 6 && s_last_tx[0] != COMMAND_STATUS_PAGE; i++)
    {
        ant_fec_tx_send(&ctx);
    }
    CuAssertIntEquals(tc, COMMAND_STATUS_PAGE, (int)s_last_tx[0]);
    CuAssertIntEquals(tc, 0x00, (int)s_last_tx[2]);

    /* Send 254 more commands: sequence should reach 0xFE (254) */
    memcpy(p_mesg->ANT_MESSAGE_aucPayload, p49, 8u);
    for (int i = 0; i < 254; i++)
    {
        ant_fec_rx_handle(&rx);
    }
    memcpy(p_mesg->ANT_MESSAGE_aucPayload, req71, 8u);
    ant_fec_rx_handle(&rx);
    memset(s_last_tx, 0, sizeof(s_last_tx));
    for (int i = 0; i < 6 && s_last_tx[0] != COMMAND_STATUS_PAGE; i++)
    {
        ant_fec_tx_send(&ctx);
    }
    CuAssertIntEquals(tc, COMMAND_STATUS_PAGE, (int)s_last_tx[0]);
    CuAssertIntEquals(tc, 0xFE, (int)s_last_tx[2]);

    /* One more command: must wrap 0xFE -> 0x00 (never 0xFF) */
    memcpy(p_mesg->ANT_MESSAGE_aucPayload, p49, 8u);
    ant_fec_rx_handle(&rx);
    memcpy(p_mesg->ANT_MESSAGE_aucPayload, req71, 8u);
    ant_fec_rx_handle(&rx);
    memset(s_last_tx, 0, sizeof(s_last_tx));
    for (int i = 0; i < 6 && s_last_tx[0] != COMMAND_STATUS_PAGE; i++)
    {
        ant_fec_tx_send(&ctx);
    }
    CuAssertIntEquals(tc, COMMAND_STATUS_PAGE, (int)s_last_tx[0]);
    CuAssertIntEquals(tc, 0x00, (int)s_last_tx[2]);
}

static void test_ant_channels_mask_and_settings(CuTest* tc)
{
    uint16_t next = 0x1234u;

    /* Wire/setting constants align with user_profile.h and irt_common.h */
    CuAssertIntEquals(tc, 34, (int)IRT_MSG_SUBPAGE_ANT_CHANNELS);
    CuAssertIntEquals(tc, 0x0004, (int)SETTING_ANT_CTRL_ENABLED);
    CuAssertIntEquals(tc, 0x0040, (int)SETTING_ANT_BIKE_SPEED_ENABLED);
    CuAssertTrue(tc, SETTING_IS_SET(0xFFFFu, SETTING_ANT_CTRL_ENABLED));
    CuAssertTrue(tc, SETTING_IS_SET(0xFFFFu, SETTING_ANT_BIKE_SPEED_ENABLED));
    CuAssertTrue(tc, irt_ant_sp_setting_enabled(0xFFFFu));
    CuAssertTrue(tc, irt_ant_ctrl_setting_enabled(0xFFFFu));

    /* Valid vs reserved-bit masks */
    CuAssertTrue(tc, irt_ant_channels_mask_is_valid(0x00u));
    CuAssertTrue(tc, irt_ant_channels_mask_is_valid(0x01u));
    CuAssertTrue(tc, irt_ant_channels_mask_is_valid(0x02u));
    CuAssertTrue(tc, irt_ant_channels_mask_is_valid(0x03u));
    CuAssertTrue(tc, !irt_ant_channels_mask_is_valid(0x04u));
    CuAssertTrue(tc, !irt_ant_channels_mask_is_valid(0x08u));
    CuAssertTrue(tc, !irt_ant_channels_mask_is_valid(0x80u));
    CuAssertTrue(tc, !irt_ant_channels_mask_is_valid(0xFFu));

    /* Preserve all bits outside 0x0044 on 0xFFFF */
    CuAssertTrue(tc, irt_ant_channels_apply_mask(0xFFFFu, 0x00u, &next));
    CuAssertIntEquals(tc, 0xFFBB, (int)next);
    CuAssertTrue(tc, !irt_ant_sp_setting_enabled(next));
    CuAssertTrue(tc, !irt_ant_ctrl_setting_enabled(next));

    CuAssertTrue(tc, irt_ant_channels_apply_mask(0xFFBBu, 0x01u, &next));
    CuAssertIntEquals(tc, 0xFFFB, (int)next);
    CuAssertTrue(tc, irt_ant_sp_setting_enabled(next));
    CuAssertTrue(tc, !irt_ant_ctrl_setting_enabled(next));

    CuAssertTrue(tc, irt_ant_channels_apply_mask(0xFFBBu, 0x02u, &next));
    CuAssertIntEquals(tc, 0xFFBF, (int)next);
    CuAssertTrue(tc, !irt_ant_sp_setting_enabled(next));
    CuAssertTrue(tc, irt_ant_ctrl_setting_enabled(next));

    /* Idempotent no-store when masked bits are unchanged */
    next = 0x1234u;
    CuAssertTrue(tc, !irt_ant_channels_apply_mask(0xFFFFu, 0x03u, &next));
    CuAssertIntEquals(tc, 0x1234, (int)next);

    /* Preserve all bits outside 0x0044 on 0x00AA (bits 1,3,5,7 set; bits 2,6 clear) */
    CuAssertTrue(tc, !irt_ant_channels_apply_mask(0x00AAu, 0x00u, &next));
    CuAssertTrue(tc, irt_ant_channels_apply_mask(0x00AAu, 0x01u, &next));
    CuAssertIntEquals(tc, 0x00EA, (int)next);
    CuAssertTrue(tc, irt_ant_channels_apply_mask(0x00AAu, 0x02u, &next));
    CuAssertIntEquals(tc, 0x00AE, (int)next);
    CuAssertTrue(tc, irt_ant_channels_apply_mask(0x00AAu, 0x03u, &next));
    CuAssertIntEquals(tc, 0x00EE, (int)next);

    /* Invalid mask rejected without touching output */
    next = 0x5678u;
    CuAssertTrue(tc, !irt_ant_channels_apply_mask(0x00AAu, 0x04u, &next));
    CuAssertTrue(tc, !irt_ant_channels_apply_mask(0x00AAu, 0x80u, &next));
    CuAssertTrue(tc, !irt_ant_channels_apply_mask(0x00AAu, 0xFFu, &next));
    CuAssertIntEquals(tc, 0x5678, (int)next);

    /* NULL output pointer is handled safely */
    CuAssertTrue(tc, irt_ant_channels_apply_mask(0xFFFFu, 0x00u, NULL));
    CuAssertTrue(tc, !irt_ant_channels_apply_mask(0xFFFFu, 0x03u, NULL));

    /* Page 0xF2 Byte 7 emits bits 2 and 6 from user_profile_t.settings */
    setup_fixture();
    s_profile.settings = 0x00EEu;
    uint8_t f2_page[8];
    CuAssertTrue(tc, ant_fec_encode_page(ANT_IRT_PAGE_SETTINGS, NULL, f2_page));
    CuAssertIntEquals(tc, 0xEE, (int)f2_page[7]);

    s_profile.settings = 0x00AAu;
    CuAssertTrue(tc, ant_fec_encode_page(ANT_IRT_PAGE_SETTINGS, NULL, f2_page));
    CuAssertIntEquals(tc, 0xAA, (int)f2_page[7]);

    /* Global ANT_ERROR_AS_WARN must NOT be broadened for ant_fec.c */
    CuAssertTrue(tc, ANT_ERROR_AS_WARN(NRF_ANT_ERROR_TRANSFER_BUSY));
    CuAssertTrue(tc, ANT_ERROR_AS_WARN(NRF_ANT_ERROR_TRANSFER_IN_PROGRESS));
    CuAssertTrue(tc, !ANT_ERROR_AS_WARN((NRF_ANT_ERROR_CHANNEL_IN_WRONG_STATE)));
    CuAssertTrue(tc, !ANT_ERROR_AS_WARN((NRF_ANT_ERROR_CHANNEL_NOT_OPENED)));
}

static void test_ble_cps_setting_helpers(CuTest* tc)
{
    uint16_t next = 0x1234u;

    /* Wire/setting constants align with user_profile.h and irt_common.h */
    CuAssertIntEquals(tc, 35, (int)IRT_MSG_SUBPAGE_BLE_CPS);
    CuAssertIntEquals(tc, 0x0002, (int)SETTING_BLE_CPS_ENABLED);
    CuAssertIntEquals(tc, 22, (int)PROFILE_VERSION);
    CuAssertTrue(tc, SETTING_IS_SET(0xFFFFu, SETTING_BLE_CPS_ENABLED));
    CuAssertTrue(tc, irt_ble_cps_setting_enabled(0xFFFFu));
    CuAssertTrue(tc, !irt_ble_cps_setting_enabled(0xFFFDu));

    /* Valid vs invalid values */
    CuAssertTrue(tc, irt_ble_cps_value_is_valid(0u));
    CuAssertTrue(tc, irt_ble_cps_value_is_valid(1u));
    CuAssertTrue(tc, !irt_ble_cps_value_is_valid(2u));
    CuAssertTrue(tc, !irt_ble_cps_value_is_valid(0xFFu));

    /* Preserve all other bits (including ANT Speed bit 6 & Remote bit 2) */
    CuAssertTrue(tc, irt_ble_cps_apply_setting(0xFFFFu, 0u, &next));
    CuAssertIntEquals(tc, 0xFFFD, (int)next);
    CuAssertTrue(tc, !irt_ble_cps_setting_enabled(next));
    CuAssertTrue(tc, irt_ant_sp_setting_enabled(next));
    CuAssertTrue(tc, irt_ant_ctrl_setting_enabled(next));

    CuAssertTrue(tc, irt_ble_cps_apply_setting(0xFFFDu, 1u, &next));
    CuAssertIntEquals(tc, 0xFFFF, (int)next);
    CuAssertTrue(tc, irt_ble_cps_setting_enabled(next));

    /* ANT channel mask 0x22 never clobbers BLE CPS bit 1 */
    CuAssertTrue(tc, irt_ant_channels_apply_mask(0xFFFDu, 0x00u, &next));
    CuAssertIntEquals(tc, 0xFFB9, (int)next);
    CuAssertTrue(tc, !irt_ble_cps_setting_enabled(next));
    CuAssertTrue(tc, irt_ble_cps_apply_setting(0xFFB9u, 1u, &next));
    CuAssertIntEquals(tc, 0xFFBB, (int)next);
    CuAssertTrue(tc, irt_ble_cps_setting_enabled(next));
    CuAssertTrue(tc, !irt_ant_sp_setting_enabled(next));
    CuAssertTrue(tc, !irt_ant_ctrl_setting_enabled(next));

    /* Idempotent no-store when unchanged */
    next = 0x5678u;
    CuAssertTrue(tc, !irt_ble_cps_apply_setting(0xFFFDu, 0u, &next));
    CuAssertTrue(tc, !irt_ble_cps_apply_setting(0xFFFFu, 1u, &next));
    CuAssertIntEquals(tc, 0x5678, (int)next);

    /* Invalid values rejected without touching output */
    CuAssertTrue(tc, !irt_ble_cps_apply_setting(0xFFFDu, 2u, &next));
    CuAssertTrue(tc, !irt_ble_cps_apply_setting(0xFFFDu, 0xFFu, &next));
    CuAssertIntEquals(tc, 0x5678, (int)next);

    /* NULL output pointer handled safely */
    CuAssertTrue(tc, irt_ble_cps_apply_setting(0xFFFFu, 0u, NULL));
    CuAssertTrue(tc, !irt_ble_cps_apply_setting(0xFFFDu, 0u, NULL));

    /* Page 0xF2 Byte 7 reflects bit 1 cleanly */
    setup_fixture();
    uint8_t f2_page[8];
    s_profile.settings = 0xFFFDu;
    CuAssertTrue(tc, ant_fec_encode_page(ANT_IRT_PAGE_SETTINGS, NULL, f2_page));
    CuAssertIntEquals(tc, 0xFD, (int)f2_page[7]);
    CuAssertTrue(tc, !irt_ble_cps_setting_enabled(f2_page[7]));

    s_profile.settings = 0xFFFFu;
    CuAssertTrue(tc, ant_fec_encode_page(ANT_IRT_PAGE_SETTINGS, NULL, f2_page));
    CuAssertIntEquals(tc, 0xFF, (int)f2_page[7]);
    CuAssertTrue(tc, irt_ble_cps_setting_enabled(f2_page[7]));
}

static void test_ant_aux_ch_fsm(CuTest* tc)
{
    uint8_t flags = 0u;

    /* Initial state: not ready, disable is a no-op */
    CuAssertTrue(tc, !ant_aux_ch_is_tx_ready(flags));
    CuAssertIntEquals(tc, (int)ANT_AUX_ACT_NONE, (int)ant_aux_ch_request(&flags, false));
    CuAssertIntEquals(tc, 0, (int)flags);

    /* Enable -> OPEN -> open OK -> ready */
    CuAssertIntEquals(tc, (int)ANT_AUX_ACT_OPEN, (int)ant_aux_ch_request(&flags, true));
    CuAssertTrue(tc, !ant_aux_ch_is_tx_ready(flags));
    ant_aux_ch_on_open_result(&flags, true, false, false);
    CuAssertTrue(tc, ant_aux_ch_is_tx_ready(flags));
    CuAssertIntEquals(tc, (int)ANT_AUX_ACT_NONE, (int)ant_aux_ch_request(&flags, true));

    /* Disable -> CLOSE -> close OK -> CLOSING (not ready) -> EVENT_CHANNEL_CLOSED -> idle */
    CuAssertIntEquals(tc, (int)ANT_AUX_ACT_CLOSE, (int)ant_aux_ch_request(&flags, false));
    CuAssertTrue(tc, !ant_aux_ch_is_tx_ready(flags));
    ant_aux_ch_on_close_result(&flags, true, false, false);
    CuAssertIntEquals(tc, (int)ANT_AUX_FLAG_CLOSING, (int)flags);
    CuAssertTrue(tc, !ant_aux_ch_is_tx_ready(flags));
    CuAssertIntEquals(tc, (int)ANT_AUX_ACT_NONE, (int)ant_aux_ch_request(&flags, false));
    CuAssertIntEquals(tc, (int)ANT_AUX_ACT_NONE, (int)ant_aux_ch_on_closed_event(&flags));
    CuAssertIntEquals(tc, 0, (int)flags);

    /* Rapid OFF -> ON toggle while CLOSING: defer OPEN until EVENT_CHANNEL_CLOSED */
    CuAssertIntEquals(tc, (int)ANT_AUX_ACT_OPEN, (int)ant_aux_ch_request(&flags, true));
    ant_aux_ch_on_open_result(&flags, true, false, false);
    CuAssertIntEquals(tc, (int)ANT_AUX_ACT_CLOSE, (int)ant_aux_ch_request(&flags, false));
    ant_aux_ch_on_close_result(&flags, true, false, false);
    CuAssertIntEquals(tc, (int)ANT_AUX_ACT_NONE, (int)ant_aux_ch_request(&flags, true));
    CuAssertIntEquals(tc, (int)(ANT_AUX_FLAG_DESIRED | ANT_AUX_FLAG_CLOSING), (int)flags);
    CuAssertTrue(tc, !ant_aux_ch_is_tx_ready(flags));
    CuAssertIntEquals(tc, (int)ANT_AUX_ACT_OPEN, (int)ant_aux_ch_on_closed_event(&flags));
    CuAssertIntEquals(tc, (int)ANT_AUX_FLAG_DESIRED, (int)flags);
    ant_aux_ch_on_open_result(&flags, true, false, false);
    CuAssertTrue(tc, ant_aux_ch_is_tx_ready(flags));

    /* Rapid OFF -> ON -> OFF while CLOSING: cancel deferred reopen */
    CuAssertIntEquals(tc, (int)ANT_AUX_ACT_CLOSE, (int)ant_aux_ch_request(&flags, false));
    ant_aux_ch_on_close_result(&flags, true, false, false);
    CuAssertIntEquals(tc, (int)ANT_AUX_ACT_NONE, (int)ant_aux_ch_request(&flags, true));
    CuAssertIntEquals(tc, (int)ANT_AUX_ACT_NONE, (int)ant_aux_ch_request(&flags, false));
    CuAssertIntEquals(tc, (int)ANT_AUX_ACT_NONE, (int)ant_aux_ch_on_closed_event(&flags));
    CuAssertIntEquals(tc, 0, (int)flags);

    /* ERR_CHANNEL_IN_WRONG_STATE reconciliation on open (hw_active true vs false) */
    CuAssertIntEquals(tc, (int)ANT_AUX_ACT_OPEN, (int)ant_aux_ch_request(&flags, true));
    ant_aux_ch_on_open_result(&flags, false, true, false);
    CuAssertTrue(tc, !ant_aux_ch_is_tx_ready(flags));
    /* Retryable on next enable */
    CuAssertIntEquals(tc, (int)ANT_AUX_ACT_OPEN, (int)ant_aux_ch_request(&flags, true));
    ant_aux_ch_on_open_result(&flags, false, true, true);
    CuAssertTrue(tc, ant_aux_ch_is_tx_ready(flags));

    /* Non-wrong-state open error clears OPEN and remains retryable */
    flags = ANT_AUX_FLAG_DESIRED;
    ant_aux_ch_on_open_result(&flags, false, false, true);
    CuAssertTrue(tc, !ant_aux_ch_is_tx_ready(flags));
    CuAssertIntEquals(tc, (int)ANT_AUX_ACT_OPEN, (int)ant_aux_ch_request(&flags, true));

    /* ERR_CHANNEL_IN_WRONG_STATE reconciliation on close (hw_closed false vs true) */
    flags = ANT_AUX_FLAG_DESIRED | ANT_AUX_FLAG_OPEN;
    CuAssertIntEquals(tc, (int)ANT_AUX_ACT_CLOSE, (int)ant_aux_ch_request(&flags, false));
    ant_aux_ch_on_close_result(&flags, false, true, false);
    CuAssertIntEquals(tc, (int)ANT_AUX_FLAG_OPEN, (int)flags);
    CuAssertIntEquals(tc, (int)ANT_AUX_ACT_CLOSE, (int)ant_aux_ch_request(&flags, false));
    ant_aux_ch_on_close_result(&flags, false, true, true);
    CuAssertIntEquals(tc, 0, (int)flags);

    /* Non-wrong-state close error leaves state unchanged */
    flags = ANT_AUX_FLAG_OPEN;
    ant_aux_ch_on_close_result(&flags, false, false, true);
    CuAssertIntEquals(tc, (int)ANT_AUX_FLAG_OPEN, (int)flags);

    /* Unexpected EVENT_CHANNEL_CLOSED while DESIRED requests immediate reopen */
    flags = ANT_AUX_FLAG_DESIRED | ANT_AUX_FLAG_OPEN;
    CuAssertIntEquals(tc, (int)ANT_AUX_ACT_OPEN, (int)ant_aux_ch_on_closed_event(&flags));
    CuAssertIntEquals(tc, (int)ANT_AUX_FLAG_DESIRED, (int)flags);

    /* NULL pointer safety */
    CuAssertIntEquals(tc, (int)ANT_AUX_ACT_NONE, (int)ant_aux_ch_request(NULL, true));
    CuAssertIntEquals(tc, (int)ANT_AUX_ACT_NONE, (int)ant_aux_ch_on_closed_event(NULL));
    ant_aux_ch_on_open_result(NULL, true, false, false);
    ant_aux_ch_on_close_result(NULL, true, false, false);
}

static void test_page_46_requests_page_52_live_and_parity(CuTest* tc)
{
    static const uint8_t pwa_req_52[8] = {
        ANT_PAGE_REQUEST_DATA, 0xFFu, 0xFFu, 0xFFu, 0xFFu,
        0x80u, ANT_PAGE_BATTERY_STATUS, 0x01u
    };
    static const uint8_t exp_ac01[8] = {
        0x52u, 0xFFu, 0x11u, 0x03u, 0x02u, 0x01u, 0x80u, 0xA8u
    };
    irt_context_t ctx;
    uint8_t encoded[8];
    uint32_t prev_calls;

    setup_fixture();
    memset(&ctx, 0, sizeof(ctx));
    ctx.battery_status.operating_time = 0x010203u;
    ctx.battery_status.fractional_volt = 0x80u;
    ctx.battery_status.coarse_volt = 0x08u;
    ctx.battery_status.status = 0x02u;
    ctx.battery_status.resolution = 1u;

    drain_boot_diag(&ctx);

    /* AC-01 & AC-03: immediate off-passive response matches BLE Admin encoder and no duplicate. */
    sync_off_passive_slot(tc, &ctx);
    CuAssertTrue(tc, ant_fec_encode_page(ANT_PAGE_BATTERY_STATUS, &ctx, encoded));
    send_rx_page(pwa_req_52);
    s_last_tx[0] = 0u;
    prev_calls = s_tx_calls;
    ant_fec_tx_send(&ctx);
    CuAssertIntEquals(tc, (int)(prev_calls + 1u), (int)s_tx_calls);
    assert_tx_bytes(tc, exp_ac01);
    assert_tx_bytes(tc, encoded);
    s_last_tx[0] = 0u;
    ant_fec_tx_send(&ctx);
    CuAssertTrue(tc, s_last_tx[0] != ANT_PAGE_BATTERY_STATUS);

    /* AC-02: live mutation from BAT_LOW -> BAT_OK reflected on subsequent request. */
    sync_off_passive_slot(tc, &ctx);
    ctx.battery_status.operating_time = 0x040506u;
    ctx.battery_status.fractional_volt = 0x40u;
    ctx.battery_status.coarse_volt = 0x07u;
    ctx.battery_status.status = BAT_LOW;
    ctx.battery_status.resolution = 1u;
    CuAssertTrue(tc, ant_fec_encode_page(ANT_PAGE_BATTERY_STATUS, &ctx, encoded));
    send_rx_page(pwa_req_52);
    s_last_tx[0] = 0u;
    ant_fec_tx_send(&ctx);
    assert_tx_bytes(tc, encoded);
    s_last_tx[0] = 0u;
    ant_fec_tx_send(&ctx);
    CuAssertTrue(tc, s_last_tx[0] != ANT_PAGE_BATTERY_STATUS);

    sync_off_passive_slot(tc, &ctx);
    ctx.battery_status.operating_time = 0x040507u;
    ctx.battery_status.fractional_volt = 0x99u;
    ctx.battery_status.coarse_volt = 0x07u;
    ctx.battery_status.status = BAT_OK;
    ctx.battery_status.resolution = 1u;
    CuAssertTrue(tc, ant_fec_encode_page(ANT_PAGE_BATTERY_STATUS, &ctx, encoded));
    send_rx_page(pwa_req_52);
    s_last_tx[0] = 0u;
    ant_fec_tx_send(&ctx);
    assert_tx_bytes(tc, encoded);
    s_last_tx[0] = 0u;
    ant_fec_tx_send(&ctx);
    CuAssertTrue(tc, s_last_tx[0] != ANT_PAGE_BATTERY_STATUS);

    /* EC-08: zero-init state -> byte 7 == 0x00. */
    memset(&ctx, 0, sizeof(ctx));
    sync_off_passive_slot(tc, &ctx);
    CuAssertTrue(tc, ant_fec_encode_page(ANT_PAGE_BATTERY_STATUS, &ctx, encoded));
    send_rx_page(pwa_req_52);
    s_last_tx[0] = 0u;
    ant_fec_tx_send(&ctx);
    CuAssertIntEquals(tc, 0x00, (int)s_last_tx[7]);
    assert_tx_bytes(tc, encoded);
    s_last_tx[0] = 0u;
    ant_fec_tx_send(&ctx);
    CuAssertTrue(tc, s_last_tx[0] != ANT_PAGE_BATTERY_STATUS);

    /* EC-08: BAT_INVALID with coarse=0, res=0 -> byte 7 == 0x70. */
    ctx.battery_status.status = BAT_INVALID;
    ctx.battery_status.coarse_volt = 0u;
    ctx.battery_status.resolution = 0u;
    sync_off_passive_slot(tc, &ctx);
    CuAssertTrue(tc, ant_fec_encode_page(ANT_PAGE_BATTERY_STATUS, &ctx, encoded));
    send_rx_page(pwa_req_52);
    s_last_tx[0] = 0u;
    ant_fec_tx_send(&ctx);
    CuAssertIntEquals(tc, 0x70, (int)s_last_tx[7]);
    assert_tx_bytes(tc, encoded);
    s_last_tx[0] = 0u;
    ant_fec_tx_send(&ctx);
    CuAssertTrue(tc, s_last_tx[0] != ANT_PAGE_BATTERY_STATUS);

    /* EC-08: BAT_INVALID with coarse=8, res=1 -> byte 7 == 0xF8. */
    ctx.battery_status.status = BAT_INVALID;
    ctx.battery_status.coarse_volt = 8u;
    ctx.battery_status.resolution = 1u;
    sync_off_passive_slot(tc, &ctx);
    CuAssertTrue(tc, ant_fec_encode_page(ANT_PAGE_BATTERY_STATUS, &ctx, encoded));
    send_rx_page(pwa_req_52);
    s_last_tx[0] = 0u;
    ant_fec_tx_send(&ctx);
    CuAssertIntEquals(tc, 0xF8, (int)s_last_tx[7]);
    assert_tx_bytes(tc, encoded);
    s_last_tx[0] = 0u;
    ant_fec_tx_send(&ctx);
    CuAssertTrue(tc, s_last_tx[0] != ANT_PAGE_BATTERY_STATUS);
}

static void test_page_46_battery_status_passive_and_neighbors(CuTest* tc)
{
    irt_context_t ctx;
    uint8_t encoded[8];
    int hits[4];
    int hit_count = 0;
    int gaps[3];
    int k_gap8 = -1;
    uint32_t prev_calls;

    setup_fixture();
    memset(&ctx, 0, sizeof(ctx));
    ctx.battery_status.operating_time = 0x112233u;
    ctx.battery_status.fractional_volt = 0x55u;
    ctx.battery_status.coarse_volt = 0x07u;
    ctx.battery_status.status = BAT_OK;
    ctx.battery_status.resolution = 1u;
    CuAssertTrue(tc, ant_fec_encode_page(ANT_PAGE_BATTERY_STATUS, &ctx, encoded));

    drain_boot_diag(&ctx);

    /* AC-05: exactly 3 passive 0x52 hits across 130 ticks with cyclic gaps {61, 61, 8}. */
    for (int i = 0; i < 130; i++)
    {
        s_last_tx[0] = 0u;
        ant_fec_tx_send(&ctx);
        if (s_last_tx[0] == ANT_PAGE_BATTERY_STATUS)
        {
            if (hit_count < 4)
            {
                hits[hit_count] = i;
            }
            hit_count++;
        }
    }
    CuAssertIntEquals(tc, 3, hit_count);
    for (int i = 0; i < 3; i++)
    {
        gaps[i] = (hits[(i + 1) % 3] - hits[i] + 130) % 130;
        if (gaps[i] == 8)
        {
            k_gap8 = i;
        }
    }
    CuAssertTrue(tc, k_gap8 >= 0);
    CuAssertIntEquals(tc, 61, gaps[(k_gap8 + 1) % 3]);
    CuAssertIntEquals(tc, 61, gaps[(k_gap8 + 2) % 3]);

    /* EC-06: advance hits[(k+1)%3] + 61 ticks to land cleanly on count == 61. */
    int advance = hits[(k_gap8 + 1) % 3] + 61;
    for (int i = 0; i < advance; i++)
    {
        ant_fec_tx_send(&ctx);
    }
    request_data_page(ANT_PAGE_BATTERY_STATUS);

    /* Tick 1: on-demand 0x52 pauses count at 61. */
    s_last_tx[0] = 0u;
    prev_calls = s_tx_calls;
    ant_fec_tx_send(&ctx);
    CuAssertIntEquals(tc, (int)(prev_calls + 1u), (int)s_tx_calls);
    assert_tx_bytes(tc, encoded);

    /* Tick 2: passive 0x52 executes at count == 61. */
    s_last_tx[0] = 0u;
    prev_calls = s_tx_calls;
    ant_fec_tx_send(&ctx);
    CuAssertIntEquals(tc, (int)(prev_calls + 1u), (int)s_tx_calls);
    assert_tx_bytes(tc, encoded);

    /* Tick 3: normal telemetry, no duplicate 0x52. */
    s_last_tx[0] = 0u;
    prev_calls = s_tx_calls;
    ant_fec_tx_send(&ctx);
    CuAssertIntEquals(tc, (int)(prev_calls + 1u), (int)s_tx_calls);
    CuAssertTrue(tc, s_last_tx[0] != ANT_PAGE_BATTERY_STATUS);

    /* AC-05: neighboring requested pages (0x37, 0x50, 0x51, 0xF3, 0xF4) dispatch cleanly. */
    request_data_page(USER_CONFIGURATION_PAGE);
    s_last_tx[0] = 0u;
    ant_fec_tx_send(&ctx);
    CuAssertIntEquals(tc, USER_CONFIGURATION_PAGE, (int)s_last_tx[0]);

    s_common_tx_calls = 0u;
    s_last_common_page = NULL;
    request_data_page(ANT_COMMON_PAGE_80);
    ant_fec_tx_send(&ctx);
    CuAssertIntEquals(tc, 1, (int)s_common_tx_calls);
    CuAssertPtrEquals(tc, ant_manufacturer_page, (void*)s_last_common_page);

    s_common_tx_calls = 0u;
    s_last_common_page = NULL;
    request_data_page(ANT_COMMON_PAGE_81);
    ant_fec_tx_send(&ctx);
    CuAssertIntEquals(tc, 1, (int)s_common_tx_calls);
    CuAssertPtrEquals(tc, ant_product_page, (void*)s_last_common_page);

    /* Yield tick after 3 consecutive request responses. */
    ant_fec_tx_send(&ctx);

    request_data_page(ANT_IRT_PAGE_POWER_ADJUST);
    s_last_tx[0] = 0u;
    ant_fec_tx_send(&ctx);
    CuAssertIntEquals(tc, ANT_IRT_PAGE_POWER_ADJUST, (int)s_last_tx[0]);

    request_data_page(ANT_IRT_PAGE_DIAGNOSTICS);
    s_last_tx[0] = 0u;
    ant_fec_tx_send(&ctx);
    CuAssertIntEquals(tc, ANT_IRT_PAGE_DIAGNOSTICS, (int)s_last_tx[0]);
}

static void test_page_52_tx_error_retry_eviction_and_null_ctx(CuTest* tc)
{
    irt_context_t ctx;
    uint32_t prev_calls;

    setup_fixture();
    memset(&ctx, 0, sizeof(ctx));
    ctx.battery_status.operating_time = 0x010203u;
    ctx.battery_status.fractional_volt = 0x80u;
    ctx.battery_status.coarse_volt = 0x08u;
    ctx.battery_status.status = BAT_GOOD;
    ctx.battery_status.resolution = 1u;
    drain_boot_diag(&ctx);

    /* (a) Transient error retries and succeeds on 3rd attempt (no APP_ERROR_CHECK, no fallthrough). */
    sync_off_passive_slot(tc, &ctx);
    request_data_page(ANT_PAGE_BATTERY_STATUS);
    s_tx_ret = NRF_ANT_ERROR_TRANSFER_BUSY;
    for (int i = 0; i < 2; i++)
    {
        s_last_tx[0] = 0u;
        prev_calls = s_tx_calls;
        ant_fec_tx_send(&ctx);
        CuAssertIntEquals(tc, (int)(prev_calls + 1u), (int)s_tx_calls);
        CuAssertIntEquals(tc, ANT_PAGE_BATTERY_STATUS, (int)s_last_tx[0]);
        CuAssertIntEquals(tc, 0, (int)s_app_error_calls);
    }
    s_tx_ret = NRF_SUCCESS;
    s_last_tx[0] = 0u;
    prev_calls = s_tx_calls;
    ant_fec_tx_send(&ctx);
    CuAssertIntEquals(tc, (int)(prev_calls + 1u), (int)s_tx_calls);
    CuAssertIntEquals(tc, ANT_PAGE_BATTERY_STATUS, (int)s_last_tx[0]);
    CuAssertIntEquals(tc, 0, (int)s_app_error_calls);
    /* Ticks 4 & 5 (past yield tick): popped, normal telemetry. */
    s_last_tx[0] = 0u;
    ant_fec_tx_send(&ctx);
    CuAssertTrue(tc, s_last_tx[0] != ANT_PAGE_BATTERY_STATUS);
    s_last_tx[0] = 0u;
    ant_fec_tx_send(&ctx);
    CuAssertTrue(tc, s_last_tx[0] != ANT_PAGE_BATTERY_STATUS);

    /* (b) 3 consecutive transient failures evict cleanly. */
    sync_off_passive_slot(tc, &ctx);
    request_data_page(ANT_PAGE_BATTERY_STATUS);
    s_tx_ret = NRF_ANT_ERROR_TRANSFER_BUSY;
    for (int i = 0; i < 3; i++)
    {
        s_last_tx[0] = 0u;
        prev_calls = s_tx_calls;
        ant_fec_tx_send(&ctx);
        CuAssertIntEquals(tc, (int)(prev_calls + 1u), (int)s_tx_calls);
        CuAssertIntEquals(tc, ANT_PAGE_BATTERY_STATUS, (int)s_last_tx[0]);
        CuAssertIntEquals(tc, 0, (int)s_app_error_calls);
    }
    s_tx_ret = NRF_SUCCESS;
    s_last_tx[0] = 0u;
    ant_fec_tx_send(&ctx);
    CuAssertTrue(tc, s_last_tx[0] != ANT_PAGE_BATTERY_STATUS);
    s_last_tx[0] = 0u;
    ant_fec_tx_send(&ctx);
    CuAssertTrue(tc, s_last_tx[0] != ANT_PAGE_BATTERY_STATUS);

    /* (c) NULL context passed 3x never dereferences or falls through, and evicts on 3rd attempt. */
    sync_off_passive_slot(tc, &ctx);
    request_data_page(ANT_PAGE_BATTERY_STATUS);
    s_tx_calls = 0u;
    ant_fec_tx_send(NULL);
    ant_fec_tx_send(NULL);
    ant_fec_tx_send(NULL);
    CuAssertIntEquals(tc, 0, (int)s_tx_calls);
    CuAssertIntEquals(tc, 0, (int)s_app_error_calls);
    /* Never call a 4th NULL (tick 4 yields to passive telemetry). */
    s_last_tx[0] = 0u;
    ant_fec_tx_send(&ctx);
    CuAssertTrue(tc, s_last_tx[0] != ANT_PAGE_BATTERY_STATUS);
    s_last_tx[0] = 0u;
    ant_fec_tx_send(&ctx);
    CuAssertTrue(tc, s_last_tx[0] != ANT_PAGE_BATTERY_STATUS);

    s_tx_ret = NRF_SUCCESS;
}

static void test_ant_erg_diag_slot_sharing_and_page_requests(CuTest* tc)
{
    irt_context_t ctx;
    uint8_t encoded[8];
    uint8_t slot_pages[8];
    int slot_count = 0;
    uint16_t next_settings = 0u;

    CuAssertIntEquals(tc, 108, (int)sizeof(user_profile_t));
    CuAssertIntEquals(tc, 38, (int)IRT_MSG_SUBPAGE_ANT_ERG_DIAG);
    CuAssertIntEquals(tc, 32, (int)SETTING_ANT_ERG_DIAG_ENABLED);
    CuAssertIntEquals(tc, 0x0020, (int)IRT_SETTINGS_ANT_ERG_DIAG_BIT);
    CuAssertTrue(tc, !SETTING_IS_SET(0x0080u, SETTING_ANT_ERG_DIAG_ENABLED));
    CuAssertTrue(tc, SETTING_IS_SET(0x00A0u, SETTING_ANT_ERG_DIAG_ENABLED));
    CuAssertTrue(tc, !irt_ant_erg_diag_setting_enabled(0x0080u));
    CuAssertTrue(tc, irt_ant_erg_diag_setting_enabled(0x00A0u));

    /* Setting helper preserves all unrelated bits and rejects > 1 */
    CuAssertTrue(tc, irt_ant_erg_diag_value_is_valid(0u));
    CuAssertTrue(tc, irt_ant_erg_diag_value_is_valid(1u));
    CuAssertTrue(tc, !irt_ant_erg_diag_value_is_valid(2u));
    CuAssertTrue(tc, !irt_ant_erg_diag_value_is_valid(0xFFu));
    CuAssertTrue(tc, irt_ant_erg_diag_apply_setting(0x00C6u, 1u, &next_settings));
    CuAssertIntEquals(tc, 0x00E6, (int)next_settings);
    CuAssertTrue(tc, !irt_ant_erg_diag_apply_setting(0x00E6u, 1u, &next_settings));
    CuAssertTrue(tc, irt_ant_erg_diag_apply_setting(0x00E6u, 0u, &next_settings));
    CuAssertIntEquals(tc, 0x00C6, (int)next_settings);
    CuAssertTrue(tc, !irt_ant_erg_diag_apply_setting(0x00C6u, 2u, &next_settings));

    /* 1. ant_fec_encode_page supports 0xF6, 0xF7, and exposes bit 5 in Page 0xF2 byte 7 */
    setup_fixture();
    memset(&ctx, 0, sizeof(ctx));
    CuAssertTrue(tc, ant_fec_encode_page(ANT_IRT_PAGE_ERG_DIAG_F6, &ctx, encoded));
    CuAssertIntEquals(tc, 0, memcmp(encoded, s_stub_f6, 8u));
    CuAssertTrue(tc, ant_fec_encode_page(ANT_IRT_PAGE_ERG_DIAG_F7, &ctx, encoded));
    CuAssertIntEquals(tc, 0, memcmp(encoded, s_stub_f7, 8u));

    /* Page 0xF2 byte 7 readback reflects bit 5 (0x20) cleanly when OFF vs ON */
    s_profile.settings = 0x0080u;
    CuAssertTrue(tc, ant_fec_encode_page(ANT_IRT_PAGE_SETTINGS, &ctx, encoded));
    CuAssertIntEquals(tc, 0x00, (int)(encoded[7] & 0x20u));
    s_profile.settings = (uint16_t)(0x0080u | SETTING_ANT_ERG_DIAG_ENABLED);
    CuAssertTrue(tc, ant_fec_encode_page(ANT_IRT_PAGE_SETTINGS, &ctx, encoded));
    CuAssertIntEquals(tc, 0x20, (int)(encoded[7] & 0x20u));

    /* 2. When SETTING_ANT_ERG_DIAG_ENABLED is OFF, Page 17 slot never emits 0xF6 or 0xF7 */
    setup_fixture();
    drain_boot_diag(&ctx);
    int p17_off = 0, f6_off = 0, f7_off = 0;
    for (int i = 0; i < 64; i++)
    {
        s_last_tx[0] = 0u;
        ant_fec_tx_send(&ctx);
        if (s_last_tx[0] == GENERAL_SETTINGS_PAGE) p17_off++;
        if (s_last_tx[0] == ANT_IRT_PAGE_ERG_DIAG_F6) f6_off++;
        if (s_last_tx[0] == ANT_IRT_PAGE_ERG_DIAG_F7) f7_off++;
    }
    CuAssertTrue(tc, p17_off >= 7);
    CuAssertIntEquals(tc, 0, f6_off);
    CuAssertIntEquals(tc, 0, f7_off);

    /* 3. When SETTING_ANT_ERG_DIAG_ENABLED is ON, Page 17 slots emit 17, F6, 17, F7 repeating */
    setup_fixture();
    s_profile.settings = (uint16_t)(0x0080u | SETTING_ANT_ERG_DIAG_ENABLED);
    drain_boot_diag(&ctx);

    for (int i = 0; i < 80 && slot_count < 8; i++)
    {
        s_last_tx[0] = 0u;
        ant_fec_tx_send(&ctx);
        if (s_last_tx[0] == GENERAL_SETTINGS_PAGE ||
            s_last_tx[0] == ANT_IRT_PAGE_ERG_DIAG_F6 ||
            s_last_tx[0] == ANT_IRT_PAGE_ERG_DIAG_F7)
        {
            slot_pages[slot_count++] = s_last_tx[0];
        }
    }
    CuAssertIntEquals(tc, 8, slot_count);
    const uint8_t expected_seq[8] = {
        GENERAL_SETTINGS_PAGE, ANT_IRT_PAGE_ERG_DIAG_F6,
        GENERAL_SETTINGS_PAGE, ANT_IRT_PAGE_ERG_DIAG_F7,
        GENERAL_SETTINGS_PAGE, ANT_IRT_PAGE_ERG_DIAG_F6,
        GENERAL_SETTINGS_PAGE, ANT_IRT_PAGE_ERG_DIAG_F7
    };
    for (int i = 0; i < 8; i++)
    {
        CuAssertIntEquals(tc, (int)expected_seq[i], (int)slot_pages[i]);
    }

    /* 4. Page 70 (0x46) on-demand requests for 0xF6 and 0xF7 transmit cleanly */
    setup_fixture();
    drain_boot_diag(&ctx);
    request_data_page(ANT_IRT_PAGE_ERG_DIAG_F6);
    s_last_tx[0] = 0u;
    ant_fec_tx_send(&ctx);
    CuAssertIntEquals(tc, 0, memcmp(s_last_tx, s_stub_f6, 8u));

    request_data_page(ANT_IRT_PAGE_ERG_DIAG_F7);
    s_last_tx[0] = 0u;
    ant_fec_tx_send(&ctx);
    CuAssertIntEquals(tc, 0, memcmp(s_last_tx, s_stub_f7, 8u));
}

int main(void)
{
    CuString* output = CuStringNew();
    CuSuite*  suite  = CuSuiteNew();

    SUITE_ADD_TEST(suite, test_user_profile_abi_108_bytes);
    SUITE_ADD_TEST(suite, test_page_f2_ignores_byte7_and_does_not_store);
    SUITE_ADD_TEST(suite, test_page_f2_updates_valid_fields_without_mutating_settings);
    SUITE_ADD_TEST(suite, test_page_46_requests_page_f5);
    SUITE_ADD_TEST(suite, test_irt_settings_decode_servo_offset);
    SUITE_ADD_TEST(suite, test_fec_decode_wind_and_track);
    SUITE_ADD_TEST(suite, test_page_46_uninitialized_sim_and_capabilities);
    SUITE_ADD_TEST(suite, test_page_32_wind_resistance_rx_and_tx);
    SUITE_ADD_TEST(suite, test_page_33_track_resistance_rx_and_tx);
    SUITE_ADD_TEST(suite, test_page_f2_negative_servo_offset_rx_and_tx);
    SUITE_ADD_TEST(suite, test_page_f3_sentinel_checks_and_recovery);
    SUITE_ADD_TEST(suite, test_encode_page_and_apply_set_servo);
    SUITE_ADD_TEST(suite, test_ant_fec_coex_priority_config_and_fault_tolerance);
    SUITE_ADD_TEST(suite, test_page_71_sequence_skips_0xff_on_wrap);
    SUITE_ADD_TEST(suite, test_ant_channels_mask_and_settings);
    SUITE_ADD_TEST(suite, test_ble_cps_setting_helpers);
    SUITE_ADD_TEST(suite, test_ant_aux_ch_fsm);
    SUITE_ADD_TEST(suite, test_page_46_requests_page_52_live_and_parity);
    SUITE_ADD_TEST(suite, test_page_46_battery_status_passive_and_neighbors);
    SUITE_ADD_TEST(suite, test_page_52_tx_error_retry_eviction_and_null_ctx);
    SUITE_ADD_TEST(suite, test_ant_erg_diag_slot_sharing_and_page_requests);

    CuSuiteRun(suite);
    CuSuiteSummary(suite, output);
    CuSuiteDetails(suite, output);
    printf("%s\n", output->buffer);

    return (suite->failCount > 0) ? 1 : 0;
}
