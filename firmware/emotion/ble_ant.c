/****************************************************************************** 
 * Copyright (c) 2013 Inside Ride Technologies, LLC. All Rights Reserved.
 *
 * @file  	ble_ant.c
 * @brief		This file contains all implementation details specific to 
 *					initializing the BLE and ANT stacks.
 */

#include <stdint.h>
#include <string.h>
#include "ble_ant.h"
#include "nordic_common.h"
#include "nrf.h"
#include "nrf_soc.h"
#include "nrf51_bitfields.h"
#include "ant_stack_handler_types.h"
#include "ble_stack_handler_types.h"
#include "app_error.h"
#include "app_timer.h"
#include "ant_parameters.h"
#include "ant_interface.h"
#include "pstorage.h"
#include "ble.h"
#include "ble_hci.h"
#include "ble_srv_common.h"
#include "ble_advdata.h"
#include "ble_conn_params.h"
#include "irt_peripheral.h"
#include "ant_bike_power.h"
#include "ant_bike_speed.h"
#include "ant_bg_scanner.h"
#include "ant_fec.h"
#include "user_profile.h"
#include "irt_ant_channels.h"
#include "ble_dis.h"
#include "ble_cps.h"
#include "ble_ftms.h"
#include "ble_irt_admin.h"
#include "ble_gap.h"
#include "calibration.h"
#include "boot_diag.h"
#include "raw_stream.h"
#include "app_util.h"
#include "debug.h"

/* Ensure DEVICE_NAME fits as Short Local Name in 31-byte advdata when
 * BLE_NUS_ENABLED occupies SCAN_RSP (24/31 B FTMS-only, 26/31 B with CPS).
 * In standard builds (BLE_NUS_ENABLED unset), advdata omits the local name
 * (14/31 B FTMS-only, 16/31 B with CPS) and SCAN_RSP carries the Complete
 * Local Name ("E-Motion <ANT_DEVICE_NUMBER>", <= 16/31 B). S310 v2.0.1
 * sd_ble_gap_adv_data_set() rejects duplicating Local Name in both packets
 * with NRF_ERROR_INVALID_DATA. */
STATIC_ASSERT(sizeof(DEVICE_NAME) - 1u <= 13u);
STATIC_ASSERT(BLE_FTMS_SPIN_DOWN_TARGET_MMPS == CALIBRATION_TARGET_SPEED_MMPS);

/* Gives the option to compile without BLE, which saves a huge amount of
 * program space (7+kb).
 */
#define BLE_ENABLED

#if defined(BLE_NUS_ENABLED)
#include "ble_nus.h"
#endif

#if defined(S310_V2)
#define IS_SRVC_CHANGED_CHARACT_PRESENT 1                                            /**< Include Service Changed (0x2A05) so iOS/macOS do not stale-cache GATT when optional CPS (0x1818) is toggled. */
#endif

#define APP_ADV_INTERVAL                113                                          /**< Advertising interval in 0.625 ms units (70.625 ms, prime/coprime to 250 ms ANT+ FE-C/CTRL and 247.74 ms Speed). */
#define APP_ADV_TIMEOUT_IN_SECONDS      BLE_GAP_ADV_TIMEOUT_GENERAL_UNLIMITED        /**< Unlimited advertising while awake; 5-minute hardware WDT enters SYSTEMOFF when idle. */
#define APP_BLE_TX_POWER_DBM            4                                            /**< +4 dBm BLE TX power to overcome floor/chassis attenuation during pairing. */

#define SECOND_10_MS_UNITS              100                                          /**< Definition of 1 second, when 1 unit is 10 ms. */
#define MIN_CONN_INTERVAL               MSEC_TO_UNITS(105, UNIT_1_25_MS)             /**< Minimum acceptable connection interval (105 ms), avoids 250 ms ANT+ FE-C harmonics. */
#define MAX_CONN_INTERVAL               MSEC_TO_UNITS(120, UNIT_1_25_MS)             /**< Maximum acceptable connection interval (120 ms), Apple ADG compliant & harmonic-free. */
#define SLAVE_LATENCY                   2                                            /**< Slave latency (allows skipping up to 2 idle BLE events; <= 360 ms central write latency). */
#define CONN_SUP_TIMEOUT                (4 * SECOND_10_MS_UNITS)                     /**< Connection supervisory timeout (4 seconds), Supervision Timeout uses 10 ms units. */

#define FIRST_CONN_PARAMS_UPDATE_DELAY  APP_TIMER_TICKS(15000, APP_TIMER_PRESCALER)  /**< Wait 15 s after connect so GATT discovery and FTMS setup complete at the central's fast initial interval. */
#define NEXT_CONN_PARAMS_UPDATE_DELAY   APP_TIMER_TICKS(30000, APP_TIMER_PRESCALER)  /**< Time between each call to sd_ble_gap_conn_param_update after the first (30 seconds). */
#define MAX_CONN_PARAMS_UPDATE_COUNT    3                                            /**< Number of attempts before giving up the connection parameter negotiation. */

#define SEC_PARAM_TIMEOUT               30                                           /**< Timeout for Pairing Request or Security Request (in seconds). */
#define SEC_PARAM_BOND                  0                                            /**< Do not bond: FTMS/CPS require no encryption and keys are not persisted across sleep/reboot. */
#define SEC_PARAM_MITM                  0                                            /**< Man In The Middle protection not required. */
#define SEC_PARAM_IO_CAPABILITIES       BLE_GAP_IO_CAPS_NONE                         /**< No I/O capabilities. */
#define SEC_PARAM_OOB                   0                                            /**< Out Of Band data not available. */
#define SEC_PARAM_MIN_KEY_SIZE          7                                            /**< Minimum encryption key size. */
#define SEC_PARAM_MAX_KEY_SIZE          16                                           /**< Maximum encryption key size. */

#define DEAD_BEEF                       0xDEADBEEF                                   /**< Value used as error code on stack dump, can be used to identify stack location on stack unwind. */

static uint16_t m_conn_handle = BLE_CONN_HANDLE_INVALID; /**< Handle of the current connection. */
static ble_cps_t m_cps; /**< Structure used to identify the cycling power service. */
static ble_ftms_t m_ftms; /**< Structure used to identify the fitness machine service. */
static ble_irt_admin_t m_irt_admin; /**< Structure used to identify the IRT Admin service. */
static const irt_context_t * mp_ctx = NULL;
static ant_ble_evt_handlers_t * mp_ant_ble_evt_handlers;
static bool m_ble_cps_enabled = false;
static bool m_ble_cps_registered = false;
static uint8_t m_1hz_div = 0u;
static uint8_t m_ftms_cal_stage = (uint8_t)BLE_FTMS_CAL_STAGE_IDLE;
static bool m_ftms_cal_terminal_sent = false;
static uint8_t m_ftms_cal_pending_status = 0u;
static bool m_admin_cal_rsp_sent = false;
static uint8_t m_admin_cal_state = (uint8_t)CAL_STATE_IDLE;
static volatile uint8_t m_pending_dfu_ticks = 0u;
static volatile uint8_t m_pending_sleep_ticks = 0u;

ble_state_e irt_ble_ant_state = DISCONNECTED;

/**@brief Debug logging for module.
 *
 */
#ifdef ENABLE_DEBUG_LOG
#define BA_LOG printf
#else
#define BA_LOG(...)
#endif // ENABLE_DEBUG_LOG

#if defined(BLE_ENABLED)	// Bluetooth enabled?

#if defined(BLE_NUS_ENABLED)
static ble_nus_t m_nus;				// BLE UART service for debugging purposes.

static void uart_data_handler(ble_nus_t * p_nus, uint8_t * data, uint16_t length)
{
	mp_ant_ble_evt_handlers->on_ble_uart(data, length);
}
#endif



/**@brief	Checks to see if this BLE error could be treated as a warning.
 */
#define BLE_ERROR_AS_WARN(ERR) \
		(ERR ==  NRF_ERROR_INVALID_STATE || \
			ERR == BLE_ERROR_NO_TX_BUFFERS || \
			ERR == BLE_ERROR_INVALID_CONN_HANDLE || \
			ERR == NRF_ERROR_BUSY)

/**@brief	Combined with above macro, checks the BLE error to see if we can resolve.
 */
#define BLE_ERROR_CHECK(ERR)							\
do														\
{														\
	if (ERR != NRF_SUCCESS)								\
	{													\
		if (ERR == BLE_ERROR_GATTS_SYS_ATTR_MISSING)	\
		{												\
			sys_attr_missing_set();						\
		}												\
		else if (!BLE_ERROR_AS_WARN(ERR))				\
		{												\
			APP_ERROR_CHECK(ERR);						\
		}												\
	}													\
} while(0)

#endif // BLE_ENABLED
/**@brief Assert macro callback function.
 *
 * @details This function will be called in case of an assert in the SoftDevice.
 *
 * @warning This handler is an example only and does not fit a final product. You need to analyze 
 *          how your product is supposed to react in case of Assert.
 * @warning On assert from the SoftDevice, the system can only recover on reset.
 *
 * @param[in]   line_num   Line number of the failing ASSERT call.
 * @param[in]   file_name  File name of the failing ASSERT call.
 */
void assert_nrf_callback(uint16_t line_num, const uint8_t * p_file_name) {
	app_error_handler(DEAD_BEEF, line_num, p_file_name);
}

#if defined(BLE_ENABLED)
/**@brief	Checks to see if the error is a BLE_ERROR_GATTS_SYS_ATTR_MISSING,
 * 			if so respond to resolve.
 */
static void sys_attr_missing_set()
{
	if (m_conn_handle == BLE_CONN_HANDLE_INVALID)
	{
		return;
	}
	BA_LOG("[BA]:cycling_power_send sd_ble_gatts_sys_attr_set\r\n");
	uint32_t err_code = sd_ble_gatts_sys_attr_set(m_conn_handle, NULL, 0);
	if (err_code != NRF_SUCCESS && !BLE_ERROR_AS_WARN(err_code))
	{
		APP_ERROR_CHECK(err_code);
	}
}

/**@brief GAP initialization.
 *
 * @details This function shall be used to setup all the necessary GAP (Generic Access Profile)
 *          parameters of the device. It also sets the permissions and appearance.
 */
static void gap_params_init(void) {
	uint32_t err_code;
	ble_gap_conn_params_t gap_conn_params;
	ble_gap_conn_sec_mode_t sec_mode;
	char device_name[16]; /* "E-Motion 65535" + NUL = 15 bytes max */

	BLE_GAP_CONN_SEC_MODE_SET_OPEN(&sec_mode);

	sprintf(device_name, "%s %u",
			DEVICE_NAME, (unsigned int)ANT_DEVICE_NUMBER);
	err_code = sd_ble_gap_device_name_set(&sec_mode,
			(uint8_t const*) device_name, strlen(device_name));
	APP_ERROR_CHECK(err_code);

	err_code = sd_ble_gap_appearance_set(BLE_APPEARANCE_GENERIC_CYCLING);
	APP_ERROR_CHECK(err_code);

	err_code = sd_ble_gap_tx_power_set(APP_BLE_TX_POWER_DBM);
	APP_ERROR_CHECK(err_code);

	memset(&gap_conn_params, 0, sizeof(gap_conn_params));

	gap_conn_params.min_conn_interval = MIN_CONN_INTERVAL;
	gap_conn_params.max_conn_interval = MAX_CONN_INTERVAL;
	gap_conn_params.slave_latency = SLAVE_LATENCY;
	gap_conn_params.conn_sup_timeout = CONN_SUP_TIMEOUT;

	err_code = sd_ble_gap_ppcp_set(&gap_conn_params);
	APP_ERROR_CHECK(err_code);
}

/**@brief Encode and install BLE advertising and scan response data.
 *
 * @details Primary advdata carries Flags, Complete 16-bit Service UUIDs
 *          (FTMS 0x1826 first, optional CPS 0x1818 second when enabled &
 *          registered), and FTMS Indoor Bike Service Data (14 B FTMS-only /
 *          16 B with CPS).
 *          When BLE_NUS_ENABLED is not set, advdata omits the local name and
 *          SCAN_RSP carries the Complete Local Name ("E-Motion <ANT_DEVICE_NUMBER>",
 *          <= 16/31 B) so active scanners/pickers distinguish multiple rollers
 *          in range without violating S310's prohibition on duplicating the
 *          local name in both advdata and scanrsp (NRF_ERROR_INVALID_DATA).
 *          When BLE_NUS_ENABLED is set, SCAN_RSP carries the 128-bit NUS UUID
 *          and advdata carries the Short Local Name ("E-Motion").
 */
static void advertising_set_data(bool check_err) {
	uint32_t err_code;
	ble_advdata_t advdata;
	ble_advdata_t scanrsp;
	ble_advdata_t * p_scanrsp = NULL;
	uint8_t flags = BLE_GAP_ADV_FLAGS_LE_ONLY_GENERAL_DISC_MODE;
	uint8_t ftms_service_data[BLE_FTMS_ADV_SERVICE_DATA_LEN] = {
			BLE_FTMS_ADV_FLAG_AVAILABLE,
			BLE_FTMS_ADV_TYPE_INDOOR_BIKE_LSB,
			BLE_FTMS_ADV_TYPE_INDOOR_BIKE_MSB
	};
	ble_advdata_service_data_t ftms_sd;

	ble_uuid_t adv_uuids[2] = {
			{ BLE_UUID_FTMS_SERVICE, BLE_UUID_TYPE_BLE },
			{ BLE_UUID_CYCLING_POWER_SERVICE, BLE_UUID_TYPE_BLE }
	};
	uint8_t adv_uuid_cnt = (m_ble_cps_enabled && m_ble_cps_registered) ? 2u : 1u;

	ftms_sd.service_uuid = BLE_UUID_FTMS_SERVICE;
	ftms_sd.data.size    = sizeof(ftms_service_data);
	ftms_sd.data.p_data  = ftms_service_data;

	memset(&advdata, 0, sizeof(advdata));
	memset(&scanrsp, 0, sizeof(scanrsp));
	advdata.include_appearance = false;
	advdata.flags.size = sizeof(flags);
	advdata.flags.p_data = &flags;
	advdata.uuids_complete.uuid_cnt = adv_uuid_cnt;
	advdata.uuids_complete.p_uuids = adv_uuids;
	advdata.service_data_count = 1;
	advdata.p_service_data_array = &ftms_sd;

#if defined(BLE_NUS_ENABLED)
	advdata.name_type = BLE_ADVDATA_SHORT_NAME;
	advdata.short_name_len = sizeof(DEVICE_NAME) - 1u;
	ble_uuid_t nus_uuid = { BLE_UUID_NUS_SERVICE, m_nus.uuid_type };
	scanrsp.uuids_complete.uuid_cnt = 1;
	scanrsp.uuids_complete.p_uuids  = &nus_uuid;
	p_scanrsp = &scanrsp;
#else
	advdata.name_type = BLE_ADVDATA_NO_NAME;
	scanrsp.name_type = BLE_ADVDATA_FULL_NAME;
	p_scanrsp = &scanrsp;
#endif

	err_code = ble_advdata_set(&advdata, p_scanrsp);
	if (check_err)
	{
		APP_ERROR_CHECK(err_code);
	}
	else if (err_code != NRF_SUCCESS)
	{
		BA_LOG("[BA]:advertising_set_data err: 0x%08lx\r\n", (unsigned long)err_code);
	}
}

static void advertising_init(void) {
	advertising_set_data(true);
}

static void ble_dis_service_init() {
	uint32_t err_code;
	ble_dis_init_t dis_init;
	irt_device_info_t device_info;
	char sw_revision[12];	// Max "15.15.255" + NUL = 10 bytes
	char serial_str[12];	// Fixed 10-digit decimal ASCII (%010lu) + NUL
	char hw_rev_str[6];		// Zero-padded >=2-digit decimal ASCII (%02u) + NUL

	// Initialize Device Information Service
	memset(&dis_init, 0, sizeof(dis_init));

	SET_DEVICE_INFO(&device_info);
	IRT_SW_REV_TO_CHAR(&device_info.sw_revision, sw_revision);
	sprintf(serial_str, "%010lu", (unsigned long)device_info.serial_num);
	sprintf(hw_rev_str, "%02u", (unsigned int)device_info.hw_revision);

	ble_srv_ascii_to_utf8(&dis_init.manufact_name_str,
			device_info.manufacturer_name);
	ble_srv_ascii_to_utf8(&dis_init.fw_rev_str, sw_revision);

	dis_init.model_num_str.length = sizeof(device_info.model);
	dis_init.model_num_str.p_str = (uint8_t *) &device_info.model;

	ble_srv_ascii_to_utf8(&dis_init.serial_num_str, serial_str);
	ble_srv_ascii_to_utf8(&dis_init.hw_rev_str, hw_rev_str);

	BLE_GAP_CONN_SEC_MODE_SET_OPEN(&dis_init.dis_attr_md.read_perm);
	BLE_GAP_CONN_SEC_MODE_SET_NO_ACCESS(&dis_init.dis_attr_md.write_perm);

	err_code = ble_dis_init(&dis_init);
	APP_ERROR_CHECK(err_code);
}

static void ble_nus_service_init() {
#if defined(BLE_NUS_ENABLED)
	uint32_t err_code;
	ble_nus_init_t nus_init;

	memset(&nus_init, 0, sizeof nus_init);
	nus_init.data_handler = uart_data_handler;

	err_code = ble_nus_init(&m_nus, &nus_init);
	APP_ERROR_CHECK(err_code);

	BA_LOG("[BA]:ble_nus_service_init Initializing debug BLE.\r\n");

	// Enable the logging to BLE.
	// debug_ble_init(&m_nus);
#endif
}

//
// Initialize Cycling Power Service
//
static void ble_cps_service_init() {
	uint32_t err_code;
	ble_cps_init_t cps_init;

	uint8_t sensor_location = BLE_CPS_SENSOR_LOCATION_REAR_WHEEL;

	memset(&cps_init, 0, sizeof(cps_init));

	cps_init.p_sensor_location = &sensor_location;
	//
	// NOTE on TORQUE:
	// We don't use accumulated torque in BLE as the torque # we calc is based on complete
	// wheel rev, for BLE we need to adjust the event time back to the last complete wheel
	// rev which throws off accumulated torque, it would have to be recalculated.
	//
	cps_init.feature = BLE_CPS_FEATURE_WHEEL_REV_BIT; // | BLE_CPS_FEATURE_ACCUMULATED_TORQUE_BIT
	cps_init.use_cycling_power_control_point = false;

	// Here the sec level for the Cycling Power Service can be changed/increased.
	// TODO: all of this could be put into the ble_cps_init function, no need because
	// we're never going to change the permission level, it's as defined in the
	// bluetooth specification for the service.
	BLE_GAP_CONN_SEC_MODE_SET_OPEN(&cps_init.cps_sl_attr_md.read_perm);
	BLE_GAP_CONN_SEC_MODE_SET_NO_ACCESS(&cps_init.cps_sl_attr_md.write_perm);
	BLE_GAP_CONN_SEC_MODE_SET_OPEN(&cps_init.cps_cpf_attr_md.read_perm);
	BLE_GAP_CONN_SEC_MODE_SET_NO_ACCESS(&cps_init.cps_cpf_attr_md.write_perm);
	BLE_GAP_CONN_SEC_MODE_SET_OPEN(&cps_init.cps_cpm_attr_md.read_perm);
	BLE_GAP_CONN_SEC_MODE_SET_NO_ACCESS(&cps_init.cps_cpm_attr_md.write_perm);

	err_code = ble_cps_init(&m_cps, &cps_init);
	APP_ERROR_CHECK(err_code);
	m_ble_cps_registered = true;
}

static void ble_ftms_service_init(void) {
	uint32_t err_code;
	ble_ftms_init_t ftms_init;

	memset(&ftms_init, 0, sizeof(ftms_init));
	ftms_init.evt_handler = mp_ant_ble_evt_handlers->on_ftms_command;
	ftms_init.is_calibration_active = calibration_is_active;
	ftms_init.is_paused = mp_ant_ble_evt_handlers->is_paused;

	err_code = ble_ftms_init(&m_ftms, &ftms_init);
	APP_ERROR_CHECK(err_code);
}

static bool admin_encode_page(uint8_t page_id, uint8_t out[BLE_IRT_ADMIN_CMD_LEN])
{
	if (page_id == ANT_IRT_PAGE_DIAGNOSTICS_EXT)
	{
		if (out == NULL)
		{
			return false;
		}
		boot_diag_fill_page_fa(out);
		return true;
	}
	return ant_fec_encode_page(page_id, mp_ctx, out);
}

static void admin_move_servo(uint8_t page[BLE_IRT_ADMIN_CMD_LEN])
{
	if (mp_ant_ble_evt_handlers != NULL &&
	    mp_ant_ble_evt_handlers->is_paused != NULL &&
	    mp_ant_ble_evt_handlers->is_paused())
	{
		return;
	}
	ant_fec_apply_set_servo(page);
	uint8_t lvl = resistance_pct_get(resistance_target_position()) / 2u;
	if (lvl > (uint8_t)BLE_FTMS_RES_MAX)
	{
		lvl = (uint8_t)BLE_FTMS_RES_MAX;
	}
	ble_ant_ftms_notify_resistance(lvl);
}

static void admin_enter_dfu(void)
{
	/* Wait 4 ticks (750..1000 ms on 4 Hz timer) so ACK_OK flushes at 105-120 ms conn interval before reset. */
	m_pending_sleep_ticks = 0u;
	m_pending_dfu_ticks = 4u;
	__asm__ volatile("" ::: "memory");
}

static void admin_toggle_bg_scan(void)
{
	if (mp_ant_ble_evt_handlers != NULL && mp_ant_ble_evt_handlers->on_toggle_bg_scanning != NULL)
	{
		mp_ant_ble_evt_handlers->on_toggle_bg_scanning();
	}
}

static void admin_blink_led(void)
{
	if (mp_ant_ble_evt_handlers != NULL && mp_ant_ble_evt_handlers->on_blink_led != NULL)
	{
		mp_ant_ble_evt_handlers->on_blink_led();
	}
}

static void admin_set_parameter(uint8_t page[BLE_IRT_ADMIN_CMD_LEN])
{
	if (page != NULL && page[IRT_MSG_PAGE2_SUBPAGE_INDEX] == IRT_MSG_SUBPAGE_SLEEP)
	{
		/* Wait 4 ticks (750..1000 ms on 4 Hz timer) so ACK_OK flushes at 105-120 ms conn interval before SYSTEMOFF. */
		m_pending_sleep_ticks = 4u;
		__asm__ volatile("" ::: "memory");
		return;
	}
	if (mp_ant_ble_evt_handlers != NULL && mp_ant_ble_evt_handlers->on_set_parameter != NULL)
	{
		mp_ant_ble_evt_handlers->on_set_parameter(page);
	}
}

static void admin_request_calibration(uint8_t action, bool skip_warmup)
{
	if (mp_ant_ble_evt_handlers != NULL && mp_ant_ble_evt_handlers->on_request_calibration != NULL)
	{
		mp_ant_ble_evt_handlers->on_request_calibration(action, skip_warmup);
	}
}

static void admin_raw_stream_stop(void)
{
	if (mp_ant_ble_evt_handlers != NULL && mp_ant_ble_evt_handlers->on_raw_stream_stop != NULL)
	{
		mp_ant_ble_evt_handlers->on_raw_stream_stop();
	}
}

static const ble_irt_admin_ops_t m_irt_admin_ops = {
	.is_calibration_active  = calibration_is_active,
	.encode_page            = admin_encode_page,
	.on_apply_user_config   = ant_fec_apply_user_config,
	.on_apply_irt_settings  = ant_fec_apply_irt_settings,
	.on_apply_power_adjust  = ant_fec_apply_power_adjust,
	.on_move_servo          = admin_move_servo,
	.on_enter_dfu           = admin_enter_dfu,
	.on_toggle_bg_scan      = admin_toggle_bg_scan,
	.on_blink_led           = admin_blink_led,
	.on_set_parameter       = admin_set_parameter,
	.on_request_calibration = admin_request_calibration,
	.on_raw_stream_stop     = admin_raw_stream_stop
};

static void ble_irt_admin_service_init(void) {
	uint32_t err_code = ble_irt_admin_init(&m_irt_admin, &m_irt_admin_ops);
	APP_ERROR_CHECK(err_code);
}
#endif // BLE_ENABLED

/**@brief Initialize services that will be used by the application.
 *
 * @details Initialize the Heart Rate and Device Information services.
 */
static void services_init() {

#if defined(BLE_ENABLED)
	ble_dis_service_init();			// Discovery Service
	ble_nus_service_init();			// Debug Info Service (BLE_UART)
	ble_ftms_service_init();		// Fitness Machine Service (0x1826)
	ble_irt_admin_service_init();	// IRT Admin Service (e8990001-...)
	if (m_ble_cps_enabled)
	{
		ble_cps_service_init();		// Optional Cycling Power Service (0x1818)
	}
#endif

	// Initialize ANT+ FE-C transmit channel.
	ant_fec_tx_init(mp_ant_ble_evt_handlers);

	// Initialize the ANT+ remote control service.
	ant_ctrl_tx_init(ANT_CTRL_CHANNEL,
			mp_ant_ble_evt_handlers->on_ant_ctrl_command);

	// Initialize the ANT+ speed channel.
	ant_sp_tx_init();
}

#if defined(BLE_ENABLED)
/**@brief Connection Parameters Module handler.
 *
 * @details Logs negotiation failures without disconnecting so centrals that
 *          prefer their own connection interval stay connected mid-ride.
 *
 * @param[in]   p_evt   Event received from the Connection Parameters Module.
 */
static void on_conn_params_evt(ble_conn_params_evt_t * p_evt)
{
	switch (p_evt->evt_type)
	{
		case BLE_CONN_PARAMS_EVT_FAILED:
			BA_LOG("[BA]:on_conn_params_evt BLE_CONN_PARAMS_EVT_FAILED, keeping link.\r\n");
			break;

		default:
			break;
	}
}

static void ble_sec_params_send() {
	uint32_t err_code;
	ble_gap_sec_params_t sec_params; // Security requirements for this application.

	sec_params.timeout = SEC_PARAM_TIMEOUT;
	sec_params.bond = SEC_PARAM_BOND;
	sec_params.mitm = SEC_PARAM_MITM;
	sec_params.io_caps = SEC_PARAM_IO_CAPABILITIES;
	sec_params.oob = SEC_PARAM_OOB;
	sec_params.min_key_size = SEC_PARAM_MIN_KEY_SIZE;

	sec_params.max_key_size = SEC_PARAM_MAX_KEY_SIZE;

	err_code = sd_ble_gap_sec_params_reply(m_conn_handle,
	BLE_GAP_SEC_STATUS_SUCCESS, &sec_params);

	APP_ERROR_CHECK(err_code);
}

/**@brief Connection Parameters module error handler.
 *
 * @param[in]   nrf_error   Error code containing information about what went wrong.
 */
static void conn_params_error_handler(uint32_t nrf_error) {
	(void)nrf_error;
	BA_LOG("[BA]:conn_params_error_handler err: 0x%08lx\r\n", (unsigned long)nrf_error);
}


/**@brief Initialize the Connection Parameters module.
 */
static void conn_params_init(void) {
	uint32_t err_code;
	ble_conn_params_init_t cp_init;

	memset(&cp_init, 0, sizeof(cp_init));

	cp_init.p_conn_params = NULL;
	cp_init.first_conn_params_update_delay = FIRST_CONN_PARAMS_UPDATE_DELAY;
	cp_init.next_conn_params_update_delay = NEXT_CONN_PARAMS_UPDATE_DELAY;
	cp_init.max_conn_params_update_count = MAX_CONN_PARAMS_UPDATE_COUNT;
	cp_init.start_on_notify_cccd_handle = BLE_GATT_HANDLE_INVALID;
	cp_init.disconnect_on_fail = false;
	cp_init.evt_handler = on_conn_params_evt;
	cp_init.error_handler = conn_params_error_handler;

	err_code = ble_conn_params_init(&cp_init);
	APP_ERROR_CHECK(err_code);
}
#endif // BLE_ENABLED

/**@brief Application's TOP LEVEL Stack ANT event handler.
 *
 * @param[in]   p_ant_evt   Event received from the stack.
 */
static void on_ant_evt(ant_evt_t * p_ant_evt) {	
	switch (p_ant_evt->channel) 
	{
		case ANT_BG_SCAN_CHANNEL:
			ant_bg_scanner_rx_handle(p_ant_evt);
			break;

		case ANT_FEC_TX_CHANNEL:
			ant_fec_rx_handle(p_ant_evt);                
			break;
		
		case ANT_BP_RX_CHANNEL:
			ant_bp_rx_handle(p_ant_evt);
			break;
	
		case ANT_CTRL_CHANNEL:
			ant_ctrl_rx_handle(p_ant_evt);
			break;

		case ANT_SP_TX_CHANNEL:
			ant_sp_rx_handle(p_ant_evt);
			break;
	
		default:
			break;
	}
}

#if defined(BLE_ENABLED)
/**@brief Application's Stack BLE event handler.
 *
 * @param[in]   p_ble_evt   Bluetooth stack event.
 */
static void on_ble_evt(ble_evt_t * p_ble_evt)
{
	uint32_t err_code;
    static ble_gap_evt_auth_status_t m_auth_status;
    ble_gap_enc_info_t *             p_enc_info;

	switch (p_ble_evt->header.evt_id)
	{
		case BLE_GAP_EVT_CONNECTED:
			m_conn_handle = p_ble_evt->evt.gap_evt.conn_handle;
			irt_ble_ant_state = CONNECTED;
			m_ftms_cal_stage = (uint8_t)BLE_FTMS_CAL_STAGE_IDLE;
			m_ftms_cal_terminal_sent = false;
			m_ftms_cal_pending_status = 0u;
			m_admin_cal_rsp_sent = false;
			m_admin_cal_state = (uint8_t)CAL_STATE_IDLE;
			sys_attr_missing_set();
			ant_fec_coex_set_high_priority(true);
			mp_ant_ble_evt_handlers->on_ble_connected();
			break;

		case BLE_GAP_EVT_DISCONNECTED:
			m_conn_handle = BLE_CONN_HANDLE_INVALID;
			irt_ble_ant_state = DISCONNECTED;
			m_ftms_cal_stage = (uint8_t)BLE_FTMS_CAL_STAGE_IDLE;
			m_ftms_cal_terminal_sent = false;
			m_ftms_cal_pending_status = 0u;
			m_admin_cal_rsp_sent = false;
			m_admin_cal_state = (uint8_t)CAL_STATE_IDLE;
			ant_fec_coex_set_high_priority(false);
			mp_ant_ble_evt_handlers->on_ble_disconnected();
			break;

		case BLE_GAP_EVT_SEC_PARAMS_REQUEST:
			ble_sec_params_send();
			break;

		case BLE_GAP_EVT_TIMEOUT:
			if (p_ble_evt->evt.gap_evt.params.timeout.src
					== BLE_GAP_TIMEOUT_SRC_ADVERTISEMENT)
			{
				irt_ble_ant_state = DISCONNECTED;
				mp_ant_ble_evt_handlers->on_ble_timeout();
			}
			break;

		case BLE_GATTS_EVT_SYS_ATTR_MISSING:
			sys_attr_missing_set();
			break;

		case BLE_GAP_EVT_AUTH_STATUS:
            m_auth_status = p_ble_evt->evt.gap_evt.params.auth_status;
            break;

        case BLE_GAP_EVT_SEC_INFO_REQUEST:
            p_enc_info = &m_auth_status.periph_keys.enc_info;
            if (p_enc_info->div == p_ble_evt->evt.gap_evt.params.sec_info_request.div)
            {
                err_code = sd_ble_gap_sec_info_reply(m_conn_handle, p_enc_info, NULL);
                APP_ERROR_CHECK(err_code);
            }
            else
            {
                // No keys found for this device
                err_code = sd_ble_gap_sec_info_reply(m_conn_handle, NULL, NULL);
                APP_ERROR_CHECK(err_code);
            }
            break;

		default:
			break;
	}
}

/**@brief Dispatches a stack event to all modules with a stack BLE event handler.
 *
 * @details This function is called from the Stack event interrupt handler after a stack BLE
 *          event has been received.
 *
 * @param[in]   p_ble_evt   Stack Bluetooth event.
 */
static void ble_evt_dispatch(ble_evt_t * p_ble_evt)
{
	ble_conn_params_on_ble_evt(p_ble_evt);
	if (m_ble_cps_registered)
	{
		ble_cps_on_ble_evt(&m_cps, p_ble_evt);
	}
	ble_ftms_on_ble_evt(&m_ftms, p_ble_evt);
	ble_irt_admin_on_ble_evt(&m_irt_admin, p_ble_evt);
#if defined(BLE_NUS_ENABLED)
	ble_nus_on_ble_evt(&m_nus, p_ble_evt);
#endif		
	on_ble_evt(p_ble_evt);
}
#endif // BLE_ENABLED

/**@brief BLE + ANT stack initialization.
 *
 * @details Initializes the SoftDevice callbacks for BLE and ANT messages..
 */
static void ble_ant_stack_init(void)
{
	uint32_t err_code;

#if defined(S310_V2)
    // Initialize BLE stack
    ble_enable_params_t ble_enable_params;
    memset(&ble_enable_params, 0, sizeof(ble_enable_params));
    ble_enable_params.gatts_enable_params.service_changed = IS_SRVC_CHANGED_CHARACT_PRESENT;
    err_code = sd_ble_enable(&ble_enable_params);
    APP_ERROR_CHECK(err_code);
#endif


#if defined(BLE_ENABLED)
	// Subscribe for BLE events.
	err_code = softdevice_ble_evt_handler_set(ble_evt_dispatch);
	APP_ERROR_CHECK(err_code);
#endif //BLE_ENABLED

	// Subscribe for ANT events.
	err_code = softdevice_ant_evt_handler_set(on_ant_evt);
	APP_ERROR_CHECK(err_code);
}

void ble_ant_set_context(const irt_context_t * p_ctx)
{
	mp_ctx = p_ctx;
}

void ble_ant_process_pending_dfu(void)
{
#if defined(BLE_ENABLED)
	uint8_t dfu_ticks = m_pending_dfu_ticks;
	if (dfu_ticks > 0u)
	{
		dfu_ticks--;
		m_pending_dfu_ticks = dfu_ticks;
		__asm__ volatile("" ::: "memory");
		if (dfu_ticks == 0u &&
		    mp_ant_ble_evt_handlers != NULL &&
		    mp_ant_ble_evt_handlers->on_enable_dfu_mode != NULL)
		{
			mp_ant_ble_evt_handlers->on_enable_dfu_mode();
		}
		return;
	}

	uint8_t sleep_ticks = m_pending_sleep_ticks;
	if (sleep_ticks > 0u)
	{
		sleep_ticks--;
		m_pending_sleep_ticks = sleep_ticks;
		__asm__ volatile("" ::: "memory");
		if (sleep_ticks == 0u &&
		    mp_ant_ble_evt_handlers != NULL &&
		    mp_ant_ble_evt_handlers->on_set_parameter != NULL)
		{
			uint8_t sleep_page[TX_BUFFER_SIZE] = {
				WF_ANT_RESPONSE_PAGE_ID, SET_PARAMETER_COMMAND, IRT_MSG_SUBPAGE_SLEEP,
				0xFFu, 0xFFu, 0xFFu, 0xFFu, 0xFFu
			};
			mp_ant_ble_evt_handlers->on_set_parameter(sleep_page);
		}
	}
#endif
}

#if defined(BLE_ENABLED)
static bool tick_1hz(void)
{
	if (++m_1hz_div >= 4u)
	{
		m_1hz_div = 0u;
		return true;
	}
	return false;
}

static bool is_transient_ble_tx_err(uint32_t err_code)
{
	return (err_code == NRF_ERROR_BUSY) || (err_code == BLE_ERROR_NO_TX_BUFFERS);
}

static uint8_t to_ftms_cal_stage(calibration_state_e state)
{
	switch (state)
	{
		case CAL_STATE_WARMUP:
		case CAL_STATE_ACCEL:
			return (uint8_t)BLE_FTMS_CAL_STAGE_REQUESTED;

		case CAL_STATE_COAST_READY:
		case CAL_STATE_COASTING:
			return (uint8_t)BLE_FTMS_CAL_STAGE_STOP_PEDALING;

		case CAL_STATE_RESPONDING:
			return (uint8_t)BLE_FTMS_CAL_STAGE_RESPONDING;

		case CAL_STATE_IDLE:
		default:
			return (uint8_t)BLE_FTMS_CAL_STAGE_IDLE;
	}
}

static uint32_t ftms_notify_spindown_err(uint8_t status)
{
	uint8_t buf[BLE_FTMS_STATUS_MAX_LEN];
	uint8_t len = ble_ftms_encode_status_spindown(status, buf);
	return ble_ftms_status_send(&m_ftms, buf, len);
}

static void sync_ftms_spindown_status(uint8_t cal_stage, bool cal_success)
{
	uint8_t status = ble_ftms_spindown_transition(&m_ftms_cal_stage,
	                                              &m_ftms_cal_terminal_sent,
	                                              cal_stage,
	                                              cal_success);
	if (status != 0u)
	{
		m_ftms_cal_pending_status = status;
	}
	if (m_ftms_cal_pending_status != 0u)
	{
		uint32_t err_code = ftms_notify_spindown_err(m_ftms_cal_pending_status);
		if (!is_transient_ble_tx_err(err_code))
		{
			m_ftms_cal_pending_status = 0u;
		}
	}
}

static void admin_notify_extra_info(const irt_context_t * p_ctx)
{
	if (ble_irt_admin_is_notify_enabled(&m_irt_admin))
	{
		uint8_t page[TX_BUFFER_SIZE];
		if (ant_fec_encode_page(ANT_IRT_PAGE_EXTRA_INFO, p_ctx, page))
		{
			(void)ble_irt_admin_notify_data_page(&m_irt_admin, page);
		}
	}
}

static void admin_notify_erg_diag(void)
{
	if (m_conn_handle != BLE_CONN_HANDLE_INVALID &&
	    ble_irt_admin_is_notify_enabled(&m_irt_admin))
	{
		uint8_t page[TX_BUFFER_SIZE];
		resistance_fill_page_f6(page);
		(void)ble_irt_admin_notify_data_page(&m_irt_admin, page);
		resistance_fill_page_f7(page);
		(void)ble_irt_admin_notify_data_page(&m_irt_admin, page);
	}
}
#endif // BLE_ENABLED

void ble_ant_erg_diag_poll(void)
{
#if defined(BLE_ENABLED)
	if (resistance_diag_consume_dirty())
	{
		admin_notify_erg_diag();
	}
#endif
}

bool ble_ant_admin_is_notify_enabled(void)
{
#if defined(BLE_ENABLED)
	return (m_conn_handle != BLE_CONN_HANDLE_INVALID) &&
	       ble_irt_admin_is_notify_enabled(&m_irt_admin);
#else
	return false;
#endif
}

bool ble_ant_is_quiet_subtick(void)
{
#if defined(BLE_ENABLED)
	return raw_stream_is_quiet_subtick(m_1hz_div);
#else
	return false;
#endif
}

uint32_t ble_ant_admin_notify_raw(const uint8_t * p_data, uint16_t len)
{
#if defined(BLE_ENABLED)
	return ble_irt_admin_notify_raw(&m_irt_admin, p_data, len);
#else
	(void)p_data;
	(void)len;
	return NRF_ERROR_INVALID_STATE;
#endif
}

void ble_ant_ftms_ibd_send_1hz(irt_context_t * p_cps_meas)
{
#if defined(BLE_ENABLED)
	if (m_conn_handle != BLE_CONN_HANDLE_INVALID)
	{
		(void)ble_ftms_indoor_bike_data_send(&m_ftms, p_cps_meas,
			resistance_pct_get(p_cps_meas->servo_position));
	}
#else
	(void)p_cps_meas;
#endif
}

void ble_ant_calibration_ble_send(irt_context_t * p_ctx)
{
#if defined(BLE_ENABLED)
	calibration_tx_state_t tx_state;
	calibration_tx_state_get(&tx_state);

	/* 10C: Edge-triggered FTMS 0x2ADA Op 0x14 (runs before calibration_on_response_sent()). */
	sync_ftms_spindown_status(to_ftms_cal_stage(tx_state.state), tx_state.success);

	/* 10D: Cal Response (0x01) on CAL_STATE_RESPONDING (once, retrying transient TX errors). */
	if (tx_state.state == CAL_STATE_RESPONDING)
	{
		if (!m_admin_cal_rsp_sent && ble_irt_admin_is_notify_enabled(&m_irt_admin))
		{
			uint8_t page[TX_BUFFER_SIZE];
			calibration_encode_page1_response(&tx_state, page);
			uint32_t err_code = ble_irt_admin_notify_data_page(&m_irt_admin, page);
			if (!is_transient_ble_tx_err(err_code))
			{
				m_admin_cal_rsp_sent = true;
			}
		}
	}
	else
	{
		m_admin_cal_rsp_sent = false;
	}

	bool is_1hz = tick_1hz();

	/* 16: Admin Cal Progress (0x02) immediately on state transition OR on 1 Hz cadence. */
	if ((tx_state.state != CAL_STATE_IDLE) &&
	    (tx_state.state != CAL_STATE_RESPONDING))
	{
		bool state_changed = ((uint8_t)tx_state.state != m_admin_cal_state);
		if ((state_changed || is_1hz) &&
		    (m_conn_handle != BLE_CONN_HANDLE_INVALID) &&
		    ble_irt_admin_is_notify_enabled(&m_irt_admin))
		{
			uint8_t page[TX_BUFFER_SIZE];
			calibration_encode_page2(&tx_state, page);
			uint32_t err_code = ble_irt_admin_notify_data_page(&m_irt_admin, page);
			if (!is_transient_ble_tx_err(err_code))
			{
				m_admin_cal_state = (uint8_t)tx_state.state;
			}
		}
	}
	else
	{
		m_admin_cal_state = (uint8_t)tx_state.state;
	}

	/* Shared 1 Hz divider: live 0x2AD2 speed (no CPS spikes) + Admin 0xF1. */
	if (is_1hz && m_conn_handle != BLE_CONN_HANDLE_INVALID)
	{
		ble_ant_ftms_ibd_send_1hz(p_ctx);
		admin_notify_extra_info(p_ctx);
	}
#else
	(void)p_ctx;
#endif
}

void ble_ant_ftms_spindown_idle_sync(void)
{
#if defined(BLE_ENABLED)
	m_admin_cal_rsp_sent = false;
	m_admin_cal_state = (uint8_t)CAL_STATE_IDLE;
	if ((m_ftms_cal_stage != (uint8_t)BLE_FTMS_CAL_STAGE_IDLE) ||
	    (m_ftms_cal_pending_status != 0u))
	{
		sync_ftms_spindown_status((uint8_t)BLE_FTMS_CAL_STAGE_IDLE, false);
	}
#endif
}

void ble_ant_ftms_notify_spindown(uint8_t status)
{
#if defined(BLE_ENABLED)
	(void)ftms_notify_spindown_err(status);
#else
	(void)status;
#endif
}

//
// Sends ble & ant data messages.
//
void cycling_power_send(irt_context_t * p_cps_meas)
{
#if defined(BLE_ENABLED)
	// Send BLE power, FTMS Indoor Bike Data, and Admin 0xF1 on sub-tick 0 (1 Hz),
	// and stagger Admin 0xF6/0xF7 onto sub-tick 2 (1 Hz, +500 ms) to minimize peak S310 TX burst.
	if (tick_1hz())
	{
		// Send ble message only if connected.
		if (m_conn_handle != BLE_CONN_HANDLE_INVALID)
		{
			if (m_ble_cps_enabled && m_ble_cps_registered)
			{
				uint32_t err_code = ble_cps_cycling_power_measurement_send(&m_cps, p_cps_meas);
				BLE_ERROR_CHECK(err_code);
			}

			ble_ant_ftms_ibd_send_1hz(p_cps_meas);
			admin_notify_extra_info(p_cps_meas);
		}
	}
	else if (m_1hz_div == 2u)
	{
		if (m_conn_handle != BLE_CONN_HANDLE_INVALID)
		{
			(void)resistance_diag_consume_dirty();
			admin_notify_erg_diag();
		}
	}
#else
	(void)p_cps_meas;
#endif //BLE_ENABLED
}

void ble_ant_ftms_notify_resistance(uint8_t level_0_100)
{
#if defined(BLE_ENABLED)
	uint8_t buf[BLE_FTMS_STATUS_MAX_LEN];
	uint8_t len = ble_ftms_encode_status_resistance(level_0_100, buf);
	(void)ble_ftms_status_send(&m_ftms, buf, len);
#else
	(void)level_0_100;
#endif
}

void ble_ant_ftms_notify_target_power(int16_t watts)
{
#if defined(BLE_ENABLED)
	uint8_t buf[BLE_FTMS_STATUS_MAX_LEN];
	uint8_t len = ble_ftms_encode_status_power(watts, buf);
	(void)ble_ftms_status_send(&m_ftms, buf, len);
#else
	(void)watts;
#endif
}

void ble_ant_ftms_notify_sim(float wind_mps, float grade, float crr, float cw)
{
#if defined(BLE_ENABLED)
	uint8_t buf[BLE_FTMS_STATUS_MAX_LEN];
	uint8_t len = ble_ftms_encode_status_sim(wind_mps, grade, crr, cw, buf);
	(void)ble_ftms_status_send(&m_ftms, buf, len);
#else
	(void)wind_mps;
	(void)grade;
	(void)crr;
	(void)cw;
#endif
}

void ble_ant_ftms_notify_stop_pause(uint8_t param)
{
#if defined(BLE_ENABLED)
	uint8_t buf[BLE_FTMS_STATUS_MAX_LEN];
	uint8_t len = ble_ftms_encode_status_stop_pause(param, buf);
	(void)ble_ftms_status_send(&m_ftms, buf, len);
#else
	(void)param;
#endif
}

void ble_ant_ftms_notify_start_resume(void)
{
#if defined(BLE_ENABLED)
	uint8_t buf[BLE_FTMS_STATUS_MAX_LEN];
	uint8_t len = ble_ftms_encode_status_simple(BLE_FTMS_STATUS_STARTED_OR_RESUMED, buf);
	(void)ble_ftms_status_send(&m_ftms, buf, len);
#endif
}

void ble_ant_ftms_notify_reset(void)
{
#if defined(BLE_ENABLED)
	uint8_t buf[BLE_FTMS_STATUS_MAX_LEN];
	uint8_t len = ble_ftms_encode_status_simple(BLE_FTMS_STATUS_RESET, buf);
	(void)ble_ftms_status_send(&m_ftms, buf, len);
#endif
}

//
// Sends manufacturer and product pages.
//
uint32_t ant_common_page_transmit(uint8_t ant_channel, uint8_t* common_page)
{
	return sd_ant_broadcast_message_tx(ant_channel,
										TX_BUFFER_SIZE,
										common_page);
}

// Encodes the resistance mode into the 2 most significant bits.
uint8_t encode_resistance_level(const irt_context_t * p_power_meas)
{
	uint8_t target_msb;
	uint8_t mode;

	// Subtract 64 (0x40) from mode to use only 2 bits.
	// Modes only go from 0x40 - 0x45 or so.
	mode = p_power_meas->resistance_mode - 64u;

	// Grab the most significant bits of the resistance level.
	target_msb = HIGH_BYTE(p_power_meas->resistance_level);

	// Use the 2 most significant bits for the mode and stuff them in the
	// highest 2 bits.  Level should never need to use these 2 bits.
	target_msb |= mode << 6;

	return target_msb;
}

void ble_ant_init(ant_ble_evt_handlers_t * ant_ble_evt_handlers)
{
	// Event pointers.
	mp_ant_ble_evt_handlers = ant_ble_evt_handlers;

	// Initialize the product page.
	ant_product_page[0] = ANT_COMMON_PAGE_81;
	ant_product_page[1] = BP_PAGE_RESERVE_BYTE;
	ant_product_page[2] = SW_REVISION_BLD;
	ant_product_page[3] = (SW_REVISION_MAJ << 4) | SW_REVISION_MIN;
	memcpy((uint8_t*)&(ant_product_page[4]), (uint32_t*)&(SERIAL_NUMBER), sizeof(uint32_t));

	// Initialize the manufacturer's page.
	ant_manufacturer_page[0] = ANT_COMMON_PAGE_80;
	ant_manufacturer_page[1] = BP_PAGE_RESERVE_BYTE;
	ant_manufacturer_page[2] = BP_PAGE_RESERVE_BYTE;
	ant_manufacturer_page[3] = HW_REVISION;
	ant_manufacturer_page[4] = LOW_BYTE(MANUFACTURER_ID);
	ant_manufacturer_page[5] = HIGH_BYTE(MANUFACTURER_ID);
	ant_manufacturer_page[6] = LOW_BYTE(MODEL_NUMBER);
	ant_manufacturer_page[7] = HIGH_BYTE(MODEL_NUMBER);

	// Initialize S310 SoftDevice
	ble_ant_stack_init();

#if defined(BLE_ENABLED)
	// Load persisted BLE CPS preference before registering GATT services and advdata.
	m_ble_cps_enabled = irt_ble_cps_setting_enabled(user_profile_get()->settings);
	m_ble_cps_registered = false;

	// Initialize Bluetooth stack parameters
	gap_params_init();
#endif // BLE_ENABLED

	// Initialize other services.
	services_init();

#if defined(BLE_ENABLED)
	advertising_init();
	conn_params_init();
#endif
}

void ble_ant_set_cps_enabled(bool enabled)
{
#if defined(BLE_ENABLED)
	bool newly_registered = false;
	m_ble_cps_enabled = enabled;
	if (enabled && !m_ble_cps_registered)
	{
		// Lazily append optional CPS at the end of the GATT table without shifting
		// existing DIS/FTMS/IRT Admin handles.
		ble_cps_service_init();
		newly_registered = true;
	}
	if (newly_registered && m_conn_handle != BLE_CONN_HANDLE_INVALID)
	{
		uint32_t err_code = sd_ble_gatts_service_changed(
				m_conn_handle, m_cps.service_handle, BLE_GATTC_HANDLE_END);
		if (err_code != NRF_SUCCESS)
		{
			BA_LOG("[BA]:service_changed err: 0x%08lx\r\n", (unsigned long)err_code);
		}
	}
	advertising_set_data(false);
#else
	(void)enabled;
#endif
}

/**@brief Start advertising.
 */
void ble_advertising_start(void) {
#if defined(BLE_ENABLED)
	uint32_t err_code;
	ble_gap_adv_params_t adv_params;// Parameters to be passed to the stack when starting advertising. */

	// Refresh advertising payload so any BLE CPS toggle made while connected takes effect.
	advertising_set_data(false);

	// Initialize advertising parameters (used when starting advertising)
	memset(&adv_params, 0, sizeof(ble_gap_adv_params_t));

	adv_params.type = BLE_GAP_ADV_TYPE_ADV_IND;
	adv_params.p_peer_addr = NULL;					// Undirected advertisement
	adv_params.fp = BLE_GAP_ADV_FP_ANY;
	adv_params.interval = APP_ADV_INTERVAL;
	adv_params.timeout = APP_ADV_TIMEOUT_IN_SECONDS;

	err_code = sd_ble_gap_adv_start(&adv_params);
	APP_ERROR_CHECK(err_code);

	irt_ble_ant_state = ADVERTISING;
	mp_ant_ble_evt_handlers->on_ble_advertising();
#endif // BLE_ENABLED
}

void ble_ant_start() {
	uint32_t err_code;
	
	// Start execution
#if defined(BLE_ENABLED)
	ble_advertising_start();
#endif // BLE_ENABLED

	// Assign network address.
    err_code = sd_ant_network_address_set(ANTPLUS_NETWORK_NUMBER, (uint8_t *)m_ant_network_key);
    APP_ERROR_CHECK(err_code);
	
	// Open the ANT channel for transmitting FE-C.
	ant_fec_tx_start();

	// Reconcile optional auxiliary ANT+ channels from persisted user_profile_t.settings.
	uint16_t settings = user_profile_get()->settings;
	ant_sp_set_enabled(irt_ant_sp_setting_enabled(settings));
	ant_ctrl_set_enabled(irt_ant_ctrl_setting_enabled(settings));
}
