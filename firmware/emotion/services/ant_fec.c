    /* Copyright (c) 2016 Inside Ride Technologies, LLC. All Rights Reserved.
*/

#include <stdbool.h>
#include <stdint.h>
#include <string.h>
#include "ant_fec.h"
#include "ble_ant.h"
#include "ant_stack_handler_types.h"
#include "ant_parameters.h"
#include "ant_interface.h"
#include "ant_error.h"
#include "app_error.h"
#include "app_util.h"
#include "nordic_common.h"
#include "irt_common.h"
#include "user_profile.h"
#include "resistance.h"
#include "simulation.h"
#include "ant_bike_power.h"
#include "fec_req_queue.h"
#include "boot_diag.h"
#include "magnet.h"
#include "irt_settings_codec.h"
#include "calibration.h"
#include "debug.h"

/**@brief Debug logging for module.
 *
 */
#ifdef ENABLE_DEBUG_LOG
#define FE_LOG debug_log
#else
#define FE_LOG(...)
#endif // ENABLE_DEBUG_LOG

#define ANT_FEC_CHANNEL_TYPE          0x10                                          /**< Channel Type TX. */
#define ANT_FEC_DEVICE_TYPE           0x11                                          /**< Channel ID device type. */
#define ANT_FEC_TRANS_TYPE            0x05 	                                        /**< Transmission Type. */
#define ANT_FEC_MSG_PERIOD            0x2000                                     	/**< Message Periods, decimal 8192 (~4.00Hz) data is transmitted every 8192/32768 seconds. */
#define ANT_FEC_EXT_ASSIGN            0	                                            /**< ANT Ext Assign. */

#define HR_DATA_SOURCE 				0	
#define DISTANCE_TRAVELED_ENABLED	1	
#define EQUIPMENT_TYPE				25
#define CADENCE_INVALID				0xFF
#define HEARTRATE_INVALID			0xFF
#define INCLINE_INVALID				0x7FFF
#define RESISTANCE_INVALID			0xFF
#define GEAR_RATIO_INVALID          0x00

#define DEFAULT_BIKE_WEIGHT_KG		1000ul 										// Default weight 10kg as per FE-C spec.

// Battery Status page.
#define ANT_BAT_ID_INDEX		 	 2
#define ANT_BAT_TIME_LSB_INDEX	 	 3
#define ANT_BAT_TIME_INDEX	 	 	 4
#define ANT_BAT_TIME_MSB_INDEX	 	 5
#define ANT_BAT_FRAC_VOLT_INDEX	 	 6
#define ANT_BAT_DESC_INDEX	 	 	 7

/**@ brief	Macro to set the value of FE State bit field (nibble) from irt_context_t. 	
				fe_state 			// bits 0-2 
				lap_toggle 			// bit 3 
 */
#define FESTATE_CONTEXT(context) \
		(context->fe_state | (context->lap_toggle << 3))			

/**@ brief	Macro to set the value of FE capabilities bit field (nibble) from irt_context_t.
		HR_DATA_SOURCE  						// bits 0-1
		DISTANCE_TRAVELED_ENABLED 				// bit 2
		virtual_speed_flag   					// bit 3
 */
#define CAPABILITIES_CONTEXT(context) \
		(HR_DATA_SOURCE | \
		(DISTANCE_TRAVELED_ENABLED << 2) | \
		(context->virtual_speed_flag << 3))   	

//
// Deduplicating ring buffer for FE-C data page requests.
//
static fec_req_queue_t m_request_queue;

static ant_ble_evt_handlers_t* mp_evt_handlers;
static user_profile_t* mp_user_profile;
static uint8_t m_p17_subslot = 0u;

#define FEC_PAGE50_DEFAULT_INIT {                      \
    .DataPageNumber = WIND_RESISTANCE_PAGE,            \
    .Reserved = { 0xFFu, 0xFFu, 0xFFu, 0xFFu },        \
    .WindResistanceCoeff = 0xFFu,                      \
    .WindSpeed = 0xFFu,                                \
    .DraftingFactor = 0xFFu                            \
}

#define FEC_PAGE51_DEFAULT_INIT {                      \
    .DataPageNumber = TRACK_RESISTANCE_PAGE,           \
    .Reserved = { 0xFFu, 0xFFu, 0xFFu, 0xFFu },        \
    .GradeLSB = 0xFFu,                                 \
    .GradeMSB = 0xFFu,                                 \
    .CoeffRollingResistance = 0xFFu                    \
}

#define FEC_PAGE71_DEFAULT_INIT {                      \
    .DataPageNumber = COMMAND_STATUS_PAGE,             \
    .LastReceivedCommandID = 0xFFu,                    \
    .Sequence = 0xFFu,                                 \
    .CommandStatus = FE_COMMAND_UNINITIALIZED,         \
    .Data = { 0xFFu, 0xFFu, 0xFFu, 0xFFu }             \
}

static const FEC_Page50 m_page50_default = FEC_PAGE50_DEFAULT_INIT;
static const FEC_Page51 m_page51_default = FEC_PAGE51_DEFAULT_INIT;
static const FEC_Page71 m_last_command_default = FEC_PAGE71_DEFAULT_INIT;

// Hold on to these pages to respond with when requested.
static FEC_Page50 m_page50 = FEC_PAGE50_DEFAULT_INIT;
static FEC_Page51 m_page51 = FEC_PAGE51_DEFAULT_INIT;

// Manages state for the last command received.
static FEC_Page71 m_last_command = FEC_PAGE71_DEFAULT_INIT;

/**@brief	Converts speed in mps as float into a dword.
 */
static uint16_t speed_mps_to_int16(float f) {
	// Speed is sent in 0.001 m/s, removing the decimal point to represent int.
	uint16_t i = (uint16_t)(f * 1000.0f);
	return i;
}

/**@brief	Converts wheel cicrumference in mm i.e. (2107) or 2.107m into
 *          a byte for wheel diameter 0.01m and 1/2 a byte diameter offset (0-10mm).
 *          The return value is the offset (0-10mm), the diameter_cm parameter
 *          is referenced and updated with the calculated value.
 */
static uint8_t calc_wheel_diameter(uint16_t circ_mm, uint8_t* diameter_cm) {
    uint8_t diameter_offset_mm = 0;
    // Calculate diameter from circumference.
    float diameter = ((float)circ_mm / 31.4f); 
    // Truncate to 0.01m without decimnal, but essential it's the cm.
    *diameter_cm = (uint8_t)diameter; 
    
    // Calculate remainder, 0-10 mm.
    diameter_offset_mm = (uint8_t)((diameter - (*diameter_cm)) * 10.0f);
    
    return diameter_offset_mm;
}

/**@brief	Converts two part wheel diameter into cicrumference in mm.
 */
static uint16_t calc_wheel_circ(uint8_t diameter_cm, uint8_t diameter_offset_mm) {  
    //NOTE: from the Garmin Edge 520, this does not appear to be sent correctly.
    // Diameter comes in cm, convert to millimeters.
    float circ = 0.0f;
    int16_t diameter = diameter_cm * 10;
     
    if (diameter_offset_mm != 0xF)
    {
        // Add offset in millimeters.
        diameter += diameter_offset_mm;
    }
    
    // Calculate circumference from PI.
    circ = (float)diameter * 3.14f; 

    return (uint16_t)(circ + 0.5f);
}

/**@brief   Helper method that parses wind resistance simulation.
 *
 */
static void wind_resistance_get(FEC_Page50* p_page, resistance_wind_t* p_wind)
{
    irt_fec_decode_wind_resistance(p_page->WindResistanceCoeff,
                                   p_page->WindSpeed,
                                   p_page->DraftingFactor,
                                   &p_wind->wind_coefficient,
                                   &p_wind->wind_speed_km,
                                   &p_wind->drafting_factor);
}

/**@brief   Helper method that parses simulation track grade.
 *          The grade of the simulated track is set as a percentage of vertical displacement to horizontal displacement. Fitness equipment shall assume the default grade of 0% (flat track) if the open display sets the grade field to invalid (0xFF). Fitness equipment that is capable of adjusting the *           incline directly (e.g. treadmills) should apply the grade simulation parameter in this way. Other fitness equipment that is not capable of adjusting the incline (e.g. stationary bikes or trainers) shall use the grade field to calculate gravitational resistance to apply to the user.
 *
 *          The grade (slope) field is interpreted as a decimal value with units of 0.01% and an offset of -200.00%.
 */
static float track_grade_get(uint8_t* buffer)
{
    return irt_fec_decode_track_grade(buffer[0], buffer[1]);
}

/**@brief   Helper method to parse the coefficient of rolling resistance. 
 *
 */
static float track_crr_get(uint8_t buffer)
{
    float crr = DEFAULT_CRR;
    
    if (buffer != 0xFF) // Indicates invalid.
    {
        crr = (float)(buffer * 0.00005f);
    }

    return crr;
}

/**@brief 	Builds and transmits General FE Data page (Page 16) from irt_context_t.
 */
static uint32_t GeneralFEDataPage_Send(irt_context_t* context)
{
	static FEC_Page16 page = { 
        .DataPageNumber = GENERAL_FE_DATA_PAGE, 
        .EquipmentType = EQUIPMENT_TYPE }; 

	uint16_t speed_int = speed_mps_to_int16(context->instant_speed_mps);
	
	page.ElapsedTime = context->elapsed_time;
	page.Distance = context->distance_m;
	page.SpeedLSB = LOW_BYTE(speed_int);
	page.SpeedMSB = HIGH_BYTE(speed_int);
	page.HeartRate = HEARTRATE_INVALID;
	page.Capabilities = CAPABILITIES_CONTEXT(context); 
	page.FEState = FESTATE_CONTEXT(context);
	
	return sd_ant_broadcast_message_tx(ANT_FEC_TX_CHANNEL, TX_BUFFER_SIZE, 
		(uint8_t*)&page);
}

/**@brief   Builds and transmits General Settings page (Page 17) from irt_context_t.
 */ 
static uint32_t GeneralSettingsPage_Send(irt_context_t* context) 
{
	static FEC_Page17 page = { 
        .DataPageNumber = GENERAL_SETTINGS_PAGE, 
        .Reserved[0] = 0xFF, 
        .Reserved[1] = 0xFF, 
        .Incline = INCLINE_INVALID };
    
	page.CycleLength = (uint8_t)(mp_user_profile->wheel_size_mm / 10);	// Convert wheel centimeters.
    page.ResistanceLevelFEC = resistance_pct_get(context->servo_position);
    //FE_LOG("[FE]:resistance: %i == [%.2x]\r\n",context->servo_position, page.ResistanceLevelFEC);
	page.Capabilities = CAPABILITIES_CONTEXT(context);
	page.FEState = FESTATE_CONTEXT(context);
	
	return sd_ant_broadcast_message_tx(ANT_FEC_TX_CHANNEL, TX_BUFFER_SIZE, 
		(uint8_t*)&page);    
}

static uint32_t SpecificTrainerDataPage_Send(irt_context_t* context) 
{
	static uint8_t event_count = 0;
	static uint16_t accumulated_power = 0;
	static FEC_Page25 page = { 
        .DataPageNumber = SPECIFIC_TRAINER_PAGE,
        .InstantCadence = CADENCE_INVALID };

    int16_t watts = context->instant_power;
    uint16_t fec_watts = 0u;
    if (watts > 0)
    {
        fec_watts = (watts > 4094) ? 4094u : (uint16_t)watts;
    }

	// Increment static fields.
	accumulated_power += fec_watts;
	
	// Update the page.
	page.UpdateEventCount = event_count++;
	page.AccumulatedPowerLSB = LOW_BYTE(accumulated_power);
	page.AccumulatedPowerMSB = HIGH_BYTE(accumulated_power);
	/* 1.5 bytes used for instantaneous power.  Full 8 bits for byte LSB
	   only 4 bits (0-3) used for the MSB. */
	page.InstantPowerLSB = LOW_BYTE(fec_watts);
	page.InstantPowerMSB = HIGH_BYTE(fec_watts) & 0x0F;
	
	/* MSB (bit 3) reserved, 3 bits used for calibration required flags */
	page.TrainerStatusBit = 
		context->bike_power_calibration_required | 			// bit 0
		(context->resistance_calibration_required << 1) |	// bit 1
		(context->user_configuration_required << 2) |		// bit 2
		(0 << 3);											// bit 3 - reserved 
	page.Flags = context->target_power_limits;
	page.FEState = FESTATE_CONTEXT(context);
	
	return sd_ant_broadcast_message_tx(ANT_FEC_TX_CHANNEL, TX_BUFFER_SIZE, 
		(uint8_t*)&page);   
}

static uint32_t FECapabilitiesDataPage_Send()
{
    static FEC_Page54 page = {
        .DataPageNumber = FE_CAPABILITIES_PAGE,
        .Reserved = { 0xFFu, 0xFFu, 0xFFu, 0xFFu },
        .FECapabilities = FE_CAPABILITIES_BIT_FIELD
    };
    
    // TODO: Calculate maximum resistance for the current speed.
    page.MaxResistanceLSB = 0xFF;
    page.MaxResistanceMSB = 0xFF;
    
	return sd_ant_broadcast_message_tx(ANT_FEC_TX_CHANNEL, TX_BUFFER_SIZE, 
		(uint8_t*)&page);       
}

static void encode_extra_info_page(const irt_context_t* context, uint8_t tx_buffer[TX_BUFFER_SIZE])
{
    uint16_t flywheel = context->accum_flywheel_ticks;

    tx_buffer[PAGE_NUMBER_INDEX]            = ANT_IRT_PAGE_EXTRA_INFO;
    tx_buffer[EXTRA_INFO_SERVO_POS_LSB]     = LOW_BYTE(context->servo_position);
    tx_buffer[EXTRA_INFO_SERVO_POS_MSB]     = HIGH_BYTE(context->servo_position);
    tx_buffer[EXTRA_INFO_TARGET_LSB]        = LOW_BYTE(context->resistance_level);
    tx_buffer[EXTRA_INFO_TARGET_MSB]        = encode_resistance_level(context);
    tx_buffer[EXTRA_INFO_FLYWHEEL_REVS_LSB] = LOW_BYTE(flywheel);
    tx_buffer[EXTRA_INFO_FLYWHEEL_REVS_MSB] = HIGH_BYTE(flywheel);
    float temp_c = context->temp;
    uint8_t temp_byte;
    if (!(temp_c > 0.0f))
    {
        temp_byte = 0u;
    }
    else if (temp_c >= 127.0f)
    {
        temp_byte = 127u;
    }
    else
    {
        temp_byte = (uint8_t)(temp_c + 0.5f);
    }
    // Use MSB to indicate if power meter is paired.
    tx_buffer[EXTRA_INFO_TEMP]              = temp_byte |
                                              (context->power_meter_paired ? 0x80u : 0x00u);
}

static uint32_t ManufacturerSpecificPage_Send(irt_context_t* context)
{
	uint8_t tx_buffer[TX_BUFFER_SIZE];
	encode_extra_info_page(context, tx_buffer);
	return sd_ant_broadcast_message_tx(ANT_FEC_TX_CHANNEL, TX_BUFFER_SIZE, tx_buffer);
}

/**@brief   Encodes FE User Configuration page (0x37) from user profile into 8-byte buffer.
 */
static bool encode_user_config_page(uint8_t out[TX_BUFFER_SIZE])
{
    if (mp_user_profile == NULL)
    {
        return false;
    }

    FEC_Page55 page55;
    memset(&page55, 0, sizeof(page55));
    page55.DataPageNumber = USER_CONFIGURATION_PAGE;

    // Calculate bike weight as total weight - user weight, since bike weight isn't stored directly.
    uint16_t user_weight = mp_user_profile->user_weight_kg;
    uint16_t bike_weight = 0;

    // If user weight is invalid, set bike to default.
    if (user_weight == 0xFFFF)
    {
        bike_weight = DEFAULT_BIKE_WEIGHT_KG;
        user_weight = (mp_user_profile->total_weight_kg - bike_weight);
    }
    else
    {
        bike_weight = (mp_user_profile->total_weight_kg - user_weight);
    }

    // Unit for bike weight is 0.05kg, 0x0FFF == 50kg; divide by 5 for wire units.
    bike_weight = (uint16_t)(bike_weight / 5u);

    page55.BikeWeightMSB = (uint8_t)((bike_weight >> 4) & 0x0FF);
    page55.BikeWeightLSN = (uint8_t)(bike_weight & 0x000F);

    page55.UserWeightLSB = LOW_BYTE(user_weight);
    page55.UserWeightMSB = HIGH_BYTE(user_weight);

    uint8_t diameter_cm = 0u;
    page55.WheelDiameterOffset = 0xF & calc_wheel_diameter(
            mp_user_profile->wheel_size_mm, &diameter_cm);
    page55.WheelDiameter = diameter_cm;

    page55.GearRatio = 0x00; // invalid.

    memcpy(out, &page55, TX_BUFFER_SIZE);
    return true;
}

static uint32_t UserConfigurationPage_Send(void)
{
    uint8_t tx_buffer[TX_BUFFER_SIZE];
    (void)encode_user_config_page(tx_buffer);
    return sd_ant_broadcast_message_tx(ANT_FEC_TX_CHANNEL, TX_BUFFER_SIZE, tx_buffer);
}

/**@brief	Encodes IRT settings page (0xF2) into 8-byte buffer.
 */
static bool encode_irt_settings_page(uint8_t out[TX_BUFFER_SIZE])
{
    if (mp_user_profile == NULL)
    {
        return false;
    }

    uint16_t drag = (uint16_t) (mp_user_profile->ca_drag * 1000000.0f);
    uint16_t rr = (uint16_t) (mp_user_profile->ca_rr * 1000.0f);
    uint16_t servo_offset_u16 = (uint16_t)mp_user_profile->servo_offset;

    FEC_IRTSettingsPage page = {
        .DataPageNumber = ANT_IRT_PAGE_SETTINGS,
        .DragLSB = LOW_BYTE(drag),
        .DragMSB = HIGH_BYTE(drag),
        .RRLSB = LOW_BYTE(rr),
        .RRMSB = HIGH_BYTE(rr),
        .ServoOffsetLSB = LOW_BYTE(servo_offset_u16),
        .ServoOffsetMSB = HIGH_BYTE(servo_offset_u16),
        .Settings = (uint8_t)mp_user_profile->settings // truncated to 1 byte.
    };

    memcpy(out, &page, TX_BUFFER_SIZE);
    return true;
}

/**@brief	Sends manufacturer specific page containing settings.
 */
static uint32_t IRTSettingsPage_Send(void)
{
    uint8_t tx_buffer[TX_BUFFER_SIZE];
    (void)encode_irt_settings_page(tx_buffer);
    return sd_ant_broadcast_message_tx(ANT_FEC_TX_CHANNEL, TX_BUFFER_SIZE, tx_buffer);
}

/**@brief	Encodes IRT power adjustment settings page (0xF3) into 8-byte buffer.
 */
static bool encode_irt_power_adjust_page(uint8_t out[TX_BUFFER_SIZE])
{
    if (mp_user_profile == NULL)
    {
        return false;
    }

    FEC_IRTSettingsPowerAdjustPage page = {
        .DataPageNumber = ANT_IRT_PAGE_POWER_ADJUST,
        .PowerAdjustSeconds = mp_user_profile->power_adjust_seconds,
        .PowerAverageSeconds = mp_user_profile->power_average_seconds,
        .ServoSmoothingSteps = mp_user_profile->servo_smoothing_steps,
        .MinAdjustSpeedMps = mp_user_profile->min_adjust_speed_mps,
        .Reserved = 0x7F,
        .Persist = true
    };

    uint16_t connected_power_meter_id = ant_bp_power_meter_id_get();

    if (connected_power_meter_id > 0)  // connected
    {
        page.PowerMeterIdLSB = LOW_BYTE(connected_power_meter_id);
        page.PowerMeterIdMSB = HIGH_BYTE(connected_power_meter_id);
    }
    else
    {
        page.PowerMeterIdLSB = LOW_BYTE(mp_user_profile->power_meter_ant_id);
        page.PowerMeterIdMSB = HIGH_BYTE(mp_user_profile->power_meter_ant_id);
    }

    memcpy(out, &page, TX_BUFFER_SIZE);
    return true;
}

/**@brief	Sends manufacturer specific page containing power adjustment settings.
 */
static uint32_t IRTSettingsPowerAdjustSend(void)
{
    uint8_t tx_buffer[TX_BUFFER_SIZE];
    (void)encode_irt_power_adjust_page(tx_buffer);
    return sd_ant_broadcast_message_tx(ANT_FEC_TX_CHANNEL, TX_BUFFER_SIZE, tx_buffer);
}

/**@brief	Sends manufacturer specific page containing boot/error diagnostics (0xF4).
 */
static uint32_t IRTDiagnosticsPage_Send(void)
{
    uint8_t tx_buffer[TX_BUFFER_SIZE];
    boot_diag_fill_page_f4(tx_buffer);
    return sd_ant_broadcast_message_tx(ANT_FEC_TX_CHANNEL, TX_BUFFER_SIZE, tx_buffer);
}

/**@brief	Sends manufacturer specific page containing magnet calibration factors (0xF5).
 */
static uint32_t IRTMagCalPage_Send(void)
{
    uint8_t tx_buffer[TX_BUFFER_SIZE];
    magnet_fill_page_f5(tx_buffer);
    return sd_ant_broadcast_message_tx(ANT_FEC_TX_CHANNEL, TX_BUFFER_SIZE, tx_buffer);
}

/**@brief	Sends manufacturer specific ERG diagnostics page 0xF6 (ERG/PM loop state).
 */
static uint32_t IRTErgDiagF6Page_Send(void)
{
    uint8_t tx_buffer[TX_BUFFER_SIZE];
    resistance_fill_page_f6(tx_buffer);
    return sd_ant_broadcast_message_tx(ANT_FEC_TX_CHANNEL, TX_BUFFER_SIZE, tx_buffer);
}

/**@brief	Sends manufacturer specific ERG diagnostics page 0xF7 (actuation & thermal context).
 */
static uint32_t IRTErgDiagF7Page_Send(void)
{
    uint8_t tx_buffer[TX_BUFFER_SIZE];
    resistance_fill_page_f7(tx_buffer);
    return sd_ant_broadcast_message_tx(ANT_FEC_TX_CHANNEL, TX_BUFFER_SIZE, tx_buffer);
}

static void encode_battery_status_page(irt_battery_status_t status, uint8_t tx_buffer[TX_BUFFER_SIZE])
{
    tx_buffer[PAGE_NUMBER_INDEX]        = ANT_PAGE_BATTERY_STATUS;
    tx_buffer[1]                        = 0xFF;
    tx_buffer[ANT_BAT_ID_INDEX]         = 0b00010001; // bits 0:3 = Number of batteries, 4:7 = Identifier.
    tx_buffer[ANT_BAT_TIME_LSB_INDEX]   = (uint8_t)status.operating_time;
    tx_buffer[ANT_BAT_TIME_INDEX]       = (status.operating_time & 0x0000FF00) >> 8;
    tx_buffer[ANT_BAT_TIME_MSB_INDEX]   = (status.operating_time & 0x00FF0000) >> 16;
    tx_buffer[ANT_BAT_FRAC_VOLT_INDEX]  = status.fractional_volt;
    tx_buffer[ANT_BAT_DESC_INDEX]       = status.coarse_volt |
                                          status.status << 4 |
                                          status.resolution << 7;
}

/**@brief   Sends current battery status (every 61 messages by spec.)
 */
static uint32_t BatteryStatusSend(irt_battery_status_t status)
{
	uint8_t tx_buffer[TX_BUFFER_SIZE];
	encode_battery_status_page(status, tx_buffer);
	return sd_ant_broadcast_message_tx(ANT_FEC_TX_CHANNEL, TX_BUFFER_SIZE, tx_buffer);
}

bool ant_fec_encode_page(uint8_t page_id, const irt_context_t * p_ctx, uint8_t out[TX_BUFFER_SIZE])
{
    if (out == NULL)
    {
        return false;
    }

    switch (page_id)
    {
        case USER_CONFIGURATION_PAGE:
            return encode_user_config_page(out);

        case ANT_PAGE_BATTERY_STATUS:
            if (p_ctx == NULL)
            {
                return false;
            }
            encode_battery_status_page(p_ctx->battery_status, out);
            return true;

        case ANT_IRT_PAGE_EXTRA_INFO:
            if (p_ctx == NULL)
            {
                return false;
            }
            encode_extra_info_page(p_ctx, out);
            return true;

        case ANT_IRT_PAGE_SETTINGS:
            return encode_irt_settings_page(out);

        case ANT_IRT_PAGE_POWER_ADJUST:
            return encode_irt_power_adjust_page(out);

        case ANT_IRT_PAGE_DIAGNOSTICS:
            boot_diag_fill_page_f4(out);
            return true;

        case ANT_IRT_PAGE_MAG_CAL:
            magnet_fill_page_f5(out);
            return true;

        case ANT_IRT_PAGE_ERG_DIAG_F6:
            resistance_fill_page_f6(out);
            return true;

        case ANT_IRT_PAGE_ERG_DIAG_F7:
            resistance_fill_page_f7(out);
            return true;

        default:
            return false;
    }
}

/**@brief	Processes pages responsible for setting resistance modes and 
 *          raises the event to change resistance.
 */
static void HandleResistancePages(uint8_t* buffer)
{
	rc_evt_t resistance_evt; 
    memset(&resistance_evt, 0, sizeof(rc_evt_t));

    // TODO: refactor and remove resistance_evt to just share page 71 (Last command).
    // Operation is the page number, which is the first byte.
    memset(m_last_command.Data, 0xFF, sizeof(m_last_command.Data));
    resistance_evt.operation = buffer[0]; 

    switch (resistance_evt.operation) 
    {
        case BASIC_RESISTANCE_PAGE:
            // Decode 0.5% increments, range 0 - 100%.
            resistance_evt.total_resistance = (float)(buffer[7] / 200.0f);
            // Store total resistance.
            m_last_command.Data[3] = buffer[7];
            FE_LOG("[FE] total_resistance: %.2f\r\n", 
                resistance_evt.total_resistance);
            break;
            
        case TARGET_POWER_PAGE:
            // Decode 0.25w increments, range 0 - 4000 watts.
            resistance_evt.target_power = uint16_decode(&buffer[6]) / 4;
            // Store target power.
            m_last_command.Data[2] = buffer[6];
            m_last_command.Data[3] = buffer[7];
            
            FE_LOG("[FE] target_power: %i\r\n",resistance_evt.target_power);            
            break;
        
        case WIND_RESISTANCE_PAGE:
            // Make a copy of the page.
            memcpy(&m_page50, buffer, sizeof(FEC_Page50));
            m_last_command.Data[1] = m_page50.WindResistanceCoeff;
            m_last_command.Data[2] = m_page50.WindSpeed;
            m_last_command.Data[3] = m_page50.DraftingFactor;    
            
            wind_resistance_get(&m_page50, &resistance_evt.wind);
            
            FE_LOG("[FE] wind_resistance \r\n");
            break;
        
        case TRACK_RESISTANCE_PAGE:
            // Make a copy of the page.
            memcpy(&m_page51, buffer, sizeof(FEC_Page51));
            m_last_command.Data[1] = m_page51.GradeLSB;
            m_last_command.Data[2] = m_page51.GradeMSB;
            m_last_command.Data[3] = m_page51.CoeffRollingResistance;    
            
            // Parse the grade.
            resistance_evt.track.grade = track_grade_get((uint8_t*)&m_page51.GradeLSB); 
            
            // Parse crr.
            resistance_evt.track.crr = track_crr_get(m_page51.CoeffRollingResistance);
            
            FE_LOG("[FE] track_resistance: %i\r\n",m_page51.GradeLSB | m_page51.GradeMSB << 8);
            // FE_LOG("[FE] track_resistance, grade:%.4f, crr:%.5f \r\n",
            //     resistance_evt.track.grade, resistance_evt.track.crr);
            break;
            
        default:
            FE_LOG("[FE]:resistance message [%.2x][%.2x][%.2x][%.2x][%.2x][%.2x][%.2x][%.2x][%.2x]\r\n",
                buffer[0],
                buffer[1],
                buffer[2],
                buffer[3],
                buffer[4],
                buffer[5],
                buffer[6],
                buffer[7],
                buffer[8]);        
            break;   
    };

    m_last_command.LastReceivedCommandID = resistance_evt.operation;
    if (m_last_command.Sequence >= 0xFEu)
    {
        m_last_command.Sequence = 0u;
    }
    else
    {
        m_last_command.Sequence++;
    }
    m_last_command.CommandStatus = FE_COMMAND_PENDING;
                
    mp_evt_handlers->on_set_resistance(resistance_evt);
    
    // TODO: There is an opportunity here to handle errors more gracefully.
    // If we didn't fail on previous call, assume a pass.
    m_last_command.CommandStatus = FE_COMMAND_PASS;
    
    // Queue a response to go out with last command.
    // This is not in the ANT+ FE-C spec, client is supposed to ask for it.
    // queue_request(COMMAND_STATUS_PAGE);
}

/**@brief   Parses standard ANT+ FE-C Calibration Request page (0x01).
 *
 */
static void HandleCalibrationRequestPage(uint8_t* buffer)
{
    calibration_rx_action_e action = calibration_decode_page1_request(buffer);
    if (action != CAL_RX_NONE && mp_evt_handlers != NULL && mp_evt_handlers->on_request_calibration != NULL)
    {
        mp_evt_handlers->on_request_calibration((uint8_t)action, false);
    }
}

/**@brief   Parses IRT vendor calibration command on Page 0xF0 (0x68).
 *
 */
static void HandleIRTCalibrationCommand(uint8_t* buffer)
{
    bool skip_warmup = false;
    calibration_rx_action_e action = calibration_decode_irt_command(buffer, &skip_warmup);
    if (action != CAL_RX_NONE && mp_evt_handlers != NULL && mp_evt_handlers->on_request_calibration != NULL)
    {
        mp_evt_handlers->on_request_calibration((uint8_t)action, skip_warmup);
    }
}

/**@brief   Parses user configuration and applies to the user profile.
 * 
 */
static void HandleUserConfigurationPage(const uint8_t* buffer)
{
    bool dirty = false; 
    FEC_Page55 page55;
    uint16_t bike_weight;
    uint16_t user_weight;
    uint16_t total_weight;
    uint16_t wheel_size;
    
    FE_LOG("[FE] user configuration received: [%.2x][%.2x][%.2x][%.2x][%.2x][%.2x][%.2x][%.2x]\r\n",
        buffer[0],
        buffer[1],
        buffer[2],
        buffer[3],
        buffer[4],
        buffer[5],
        buffer[6],
        buffer[7]);
        
    // Copy into page 55 structure.
    memcpy(&page55, buffer, sizeof(FEC_Page55));
    
    // Parse user weight.
    user_weight = uint16_decode((const uint8_t*)&page55.UserWeightLSB);
    FE_LOG("[FE] User Weight Set to:%i\r\n", user_weight);

    if (user_weight != 0xFFFF /*invalid*/) 
    {
        // Wire value is 1.5 bytes.  Unit for bike weight is 0.05kg, 0x0FFF == 50kg, 
        // Calculate value from wire, multiply by * 5.
        // Store as 1/100kg, i.e. 6.7kg is stored as 670. 
        bike_weight = 5 * (page55.BikeWeightLSN | 
            (uint16_t)(page55.BikeWeightMSB << 4));
        FE_LOG("[FE] Bike Weight Set to:%i\r\n", bike_weight);
        
        total_weight = user_weight + bike_weight;
        
        if (mp_user_profile->total_weight_kg != total_weight) {
            mp_user_profile->total_weight_kg = total_weight;
            mp_user_profile->user_weight_kg = user_weight;  
            dirty = true;
        }
    }

    if (page55.WheelDiameter != 0xFF /*invalid*/) 
    {
        wheel_size = calc_wheel_circ(page55.WheelDiameter, page55.WheelDiameterOffset);    
        FE_LOG("[FE] Bike Wheel Size to:%i\r\n", wheel_size);
        
        // Determine if this represents a change to the user profile.
        if (mp_user_profile->wheel_size_mm != wheel_size) {
                mp_user_profile->wheel_size_mm = wheel_size;
            dirty = true;
        }
    }
    
    // If there were changes to the profile.
    if (dirty) 
    {
        // Signal to the user profile module to update persistent storage.
        user_profile_store();
    }
}


/**@brief   Parses IRT specific settings and applies to the user profile.
 * 
 */
static void HandleIRTSettingsPage(const uint8_t* buffer) {
    FEC_IRTSettingsPage page;
    bool dirty = false;
    bool persist = true;  // Flag whether to persist to flash or not.
    float ca_drag = 0.0f;
    float ca_rr = 0.0f;
    int16_t servo_offset = 0;
    
    FE_LOG("[FE] IRT settings received: [%.2x][%.2x][%.2x][%.2x][%.2x][%.2x][%.2x][%.2x]\r\n",
        buffer[0],
        buffer[1],
        buffer[2],
        buffer[3],
        buffer[4],
        buffer[5],
        buffer[6],
        buffer[7]);
        
    // Copy into page structure.
    memcpy(&page, buffer, sizeof(FEC_IRTSettingsPage));
    
    if (page.DragMSB != 0xFF && page.DragLSB != 0xFF /*invalid*/)
    {
        ca_drag = (float)(page.DragMSB << 8 | page.DragLSB) / 1000000.0f;
        
        if (ca_drag != mp_user_profile->ca_drag) 
        {
            mp_user_profile->ca_drag = ca_drag;
            dirty = true;             
        }        
    } 

    if (page.RRMSB != 0xFF && page.RRLSB != 0xFF /*invalid*/)
    {
        ca_rr = (float)(page.RRMSB << 8 | page.RRLSB) / 1000.0f;

        if (ca_rr != mp_user_profile->ca_rr)
        {
            mp_user_profile->ca_rr = ca_rr;
            dirty = true;
        }
    }
    
    // Decode signed 15-bit servo_offset and bit-15 persist flag.
    // persist is always populated even when servo_offset carries the omit sentinel.
    if (irt_settings_decode_servo_offset(page.ServoOffsetLSB,
                                         page.ServoOffsetMSB,
                                         &persist,
                                         &servo_offset) &&
        mp_user_profile->servo_offset != servo_offset)
    {
        mp_user_profile->servo_offset = servo_offset;
        dirty = true;
    }
    
    // Byte 7 (page.Settings) is ignored on write: legacy broadcast/feature flags
    // are retired; user_profile_t.settings is preserved for the 108-byte flash ABI.
    
    if (dirty && persist)
    {
        // Signal to the user profile module to update persistent storage.
        user_profile_store();
    }    
    else 
    {
        FE_LOG("[FE]:Flagged not to persist IRT Settings changes.\r\n");
    }
}

/**@brief   Parses IRT specific settings for power adjust and applies to the user profile.
 * 
 */
static void HandleIRTPowerAdjustPage(const uint8_t* buffer) {
    FEC_IRTSettingsPowerAdjustPage page;
    bool dirty = false;

    // Copy into page structure.
    memcpy(&page, buffer, sizeof(FEC_IRTSettingsPowerAdjustPage));

    uint16_t power_meter_id = page.PowerMeterIdMSB << 8 | page.PowerMeterIdLSB;

    mp_evt_handlers->bp_evt_handler(FEC_MSG_NEW_DEVICE_ID, power_meter_id);

    if ( mp_user_profile->power_meter_ant_id != power_meter_id ) 
    {
        mp_user_profile->power_meter_ant_id = power_meter_id;
        dirty = true;
    }

    if ( page.PowerAdjustSeconds != 0xFFu &&
         mp_user_profile->power_adjust_seconds != page.PowerAdjustSeconds )
    {
        mp_user_profile->power_adjust_seconds = page.PowerAdjustSeconds;
        dirty = true;
    }

    if ( page.PowerAverageSeconds != 0xFFu &&
         page.PowerAverageSeconds != 0x7Fu &&
         mp_user_profile->power_average_seconds != page.PowerAverageSeconds )
    {
        mp_user_profile->power_average_seconds = page.PowerAverageSeconds;
        dirty = true;
    }

    if ( mp_user_profile->servo_smoothing_steps != page.ServoSmoothingSteps )
    {
        mp_user_profile->servo_smoothing_steps = page.ServoSmoothingSteps;
        dirty = true;
    }    

    if ( mp_user_profile->min_adjust_speed_mps != page.MinAdjustSpeedMps )
    {
        mp_user_profile->min_adjust_speed_mps = page.MinAdjustSpeedMps;
        dirty = true;
    }    

    FE_LOG("[FE] IRT Power Adjust received, power meter id: %i, adjust: %i, average: %i, smoothing: %i, min adjust speed(mps): %i\r\n",
        power_meter_id,
        page.PowerAdjustSeconds,
        page.PowerAverageSeconds,
        page.ServoSmoothingSteps,
        page.MinAdjustSpeedMps
    );

    if (dirty && page.Persist)
    {
        user_profile_store();
    }
}

/**@brief   Shared applicators reused by BLE IRT Admin Service.
 */
void ant_fec_apply_user_config(const uint8_t buffer[TX_BUFFER_SIZE])
{
    if (buffer != NULL && mp_user_profile != NULL)
    {
        HandleUserConfigurationPage(buffer);
    }
}

void ant_fec_apply_irt_settings(const uint8_t buffer[TX_BUFFER_SIZE])
{
    if (buffer != NULL && mp_user_profile != NULL)
    {
        HandleIRTSettingsPage(buffer);
    }
}

void ant_fec_apply_power_adjust(const uint8_t buffer[TX_BUFFER_SIZE])
{
    if (buffer != NULL && mp_user_profile != NULL)
    {
        HandleIRTPowerAdjustPage(buffer);
    }
}

void ant_fec_apply_set_servo(uint8_t payload[TX_BUFFER_SIZE])
{
    if (payload == NULL || mp_evt_handlers == NULL || mp_evt_handlers->on_set_resistance == NULL)
    {
        return;
    }

    rc_evt_t evt;
    memset(&evt, 0, sizeof(evt));
    evt.operation = RESISTANCE_SET_SERVO_POS;
    evt.pBuffer   = &payload[3]; /* 2-byte little-endian servo position in 0xF0 0x61 payload */
    mp_evt_handlers->on_set_resistance(evt);
}

/**@brief   Raises the set resistance event.
 */
static void HandleSetServo(ant_evt_t * p_ant_evt) {
    ANT_MESSAGE* p_mesg = (ANT_MESSAGE*)p_ant_evt->evt_buffer;
    ant_fec_apply_set_servo(p_mesg->ANT_MESSAGE_aucPayload);
}

/**@brief   Checks if there are requested pages queued to send.
 *          If so, sends the requested page.
 */
static bool dequeue_request(const irt_context_t * p_power_meas)
{
    uint8_t page_number = 0;
    uint32_t err_code;

    if (!fec_req_queue_peek(&m_request_queue, &page_number))
    {
        // No message to send (empty or yielding 1 tick to telemetry).
        return false;
    }

    switch (page_number)
    {
        case ANT_COMMON_PAGE_80:
            err_code = ant_common_page_transmit(ANT_FEC_TX_CHANNEL, ant_manufacturer_page);
            break;

        case ANT_COMMON_PAGE_81:
            err_code = ant_common_page_transmit(ANT_FEC_TX_CHANNEL, ant_product_page);
            break;

        case ANT_PAGE_BATTERY_STATUS:
            err_code = (p_power_meas == NULL)
                ? NRF_ERROR_NULL
                : BatteryStatusSend(p_power_meas->battery_status);
            break;

        case FE_CAPABILITIES_PAGE:
            err_code = FECapabilitiesDataPage_Send();
            break;

        case USER_CONFIGURATION_PAGE:
            err_code = UserConfigurationPage_Send();
            break;

        case WIND_RESISTANCE_PAGE:
            err_code = sd_ant_broadcast_message_tx(ANT_FEC_TX_CHANNEL, TX_BUFFER_SIZE,
                (uint8_t*)&m_page50);
            break;

        case TRACK_RESISTANCE_PAGE:
            err_code = sd_ant_broadcast_message_tx(ANT_FEC_TX_CHANNEL, TX_BUFFER_SIZE,
                (uint8_t*)&m_page51);
            break;

        case COMMAND_STATUS_PAGE:
            err_code = sd_ant_broadcast_message_tx(ANT_FEC_TX_CHANNEL, TX_BUFFER_SIZE,
                (uint8_t*)&m_last_command);
            break;

        case ANT_IRT_PAGE_SETTINGS:
            err_code = IRTSettingsPage_Send();
            break;

        case ANT_IRT_PAGE_POWER_ADJUST:
            err_code = IRTSettingsPowerAdjustSend();
            break;

        case ANT_IRT_PAGE_DIAGNOSTICS:
            err_code = IRTDiagnosticsPage_Send();
            break;

        case ANT_IRT_PAGE_MAG_CAL:
            err_code = IRTMagCalPage_Send();
            break;

        case ANT_IRT_PAGE_ERG_DIAG_F6:
            err_code = IRTErgDiagF6Page_Send();
            break;

        case ANT_IRT_PAGE_ERG_DIAG_F7:
            err_code = IRTErgDiagF7Page_Send();
            break;

        default:
            FE_LOG("[FE] dequeue_request, unrecognized page:%i.\r\n",
                page_number);
            fec_req_queue_complete(&m_request_queue, true);
            return false;
    }

    if (err_code != NRF_SUCCESS)
    {
        FE_LOG("[FE] dequeue_request, page:%i tx err:0x%lx.\r\n",
            page_number, (unsigned long)err_code);
    }

    fec_req_queue_complete(&m_request_queue, err_code == NRF_SUCCESS);
    return true;
}

/**@brief	Initialize the ANT+ FE-C profile and register callbacks.
 */
void ant_fec_tx_init(ant_ble_evt_handlers_t * evt_handlers)
{
    uint32_t err_code;

	// Assign callback for when resistance message is processed.	
    mp_evt_handlers = evt_handlers;

    // Reset cached simulation and command-status pages to valid defaults.
    m_page50 = m_page50_default;
    m_page51 = m_page51_default;
    m_last_command = m_last_command_default;
    m_p17_subslot = 0u;

    // Initialize the request queue and enqueue 2 immediate boot diagnostic broadcasts.
    fec_req_queue_init(&m_request_queue);
    fec_req_queue_enqueue(&m_request_queue, ANT_IRT_PAGE_DIAGNOSTICS, 2u);

    // Get a pointer to the user profile object.
    mp_user_profile = user_profile_get();


    // Configure ANT channel.
    err_code = sd_ant_channel_assign(ANT_FEC_TX_CHANNEL,
                                     ANT_FEC_CHANNEL_TYPE,
                                     ANTPLUS_NETWORK_NUMBER,
                                     ANT_FEC_EXT_ASSIGN);
    APP_ERROR_CHECK(err_code);

    err_code = sd_ant_channel_id_set(ANT_FEC_TX_CHANNEL,
                                     ANT_DEVICE_NUMBER,
                                     ANT_FEC_DEVICE_TYPE,
                                     ANT_FEC_TRANS_TYPE);
    APP_ERROR_CHECK(err_code);
    
    err_code = sd_ant_channel_radio_freq_set(ANT_FEC_TX_CHANNEL, ANTPLUS_RF_FREQ);
    APP_ERROR_CHECK(err_code);
    
    err_code = sd_ant_channel_period_set(ANT_FEC_TX_CHANNEL, ANT_FEC_MSG_PERIOD);
    APP_ERROR_CHECK(err_code);

    // Start at Normal ANT priority (1) while BLE is advertising so S310 interleaves
    // ANT+ channels, power-meter LP search, and BLE advertising fairly. ble_ant.c
    // elevates ANT to High (2) while a BLE connection is active to protect 4 Hz FE-C.
    ant_fec_coex_set_high_priority(false);
}

void ant_fec_coex_set_high_priority(bool enable)
{
    // S310 aucAdvCoexConfig: Byte0=0x01 (enable priority override),
    // Byte1=0x01 (normal/default) when advertising or 0x02 (high) while BLE connected
    // (leaves BLE supervision-timeout recovery [3 = critical] intact).
    // Best-effort only: never APP_ERROR_CHECK so an unexpected S310 rejection cannot reboot-loop.
    uint8_t adv_coex[8] = { 0x01u, enable ? 0x02u : 0x01u, 0u, 0u, 0u, 0u, 0u, 0u };
    uint32_t err_code = sd_ant_coex_config_set(ANT_FEC_TX_CHANNEL, NULL, adv_coex);
    if (err_code != NRF_SUCCESS)
    {
        FE_LOG("[FE] sd_ant_coex_config_set(%u) err: 0x%lx\r\n",
               enable ? 1u : 0u,
               (unsigned long)err_code);
    }
}

/**@brief   Queues a message to send the Power Meter adjust page
 *          which includes a flag as to whether a power meter is 
 *          connected or not.
 */
void ant_fec_power_adjust_send(void)
{
    fec_req_queue_enqueue(&m_request_queue, ANT_IRT_PAGE_POWER_ADJUST, 1);
}

/**@brief	Opens the ANT+ channel.
 */
void ant_fec_tx_start(void)
{
	// Open the channel.
    uint32_t err_code = sd_ant_channel_open(ANT_FEC_TX_CHANNEL);
    APP_ERROR_CHECK(err_code);    	
}

/**@brief	Send appropriate message during calibration.
 */
void ant_fec_calibration_send(irt_context_t * p_power_meas)
{
    calibration_tx_state_t tx_state;
    uint8_t tx_buffer[TX_BUFFER_SIZE];

    calibration_tx_state_get(&tx_state);

    if (tx_state.state == CAL_STATE_RESPONDING)
    {
        calibration_encode_page1_response(&tx_state, tx_buffer);
        uint32_t err_code = sd_ant_broadcast_message_tx(ANT_FEC_TX_CHANNEL, TX_BUFFER_SIZE, tx_buffer);
        if (err_code != NRF_SUCCESS && !ANT_ERROR_AS_WARN(err_code))
        {
            FE_LOG("[FE] cal page 1 tx err: 0x%lx\r\n", (unsigned long)err_code);
        }
        calibration_on_response_sent();
    }
    else if (tx_state.state != CAL_STATE_IDLE)
    {
        if (calibration_should_send_page2())
        {
            calibration_encode_page2(&tx_state, tx_buffer);
            uint32_t err_code = sd_ant_broadcast_message_tx(ANT_FEC_TX_CHANNEL, TX_BUFFER_SIZE, tx_buffer);
            if (err_code != NRF_SUCCESS && !ANT_ERROR_AS_WARN(err_code))
            {
                FE_LOG("[FE] cal page 2 tx err: 0x%lx\r\n", (unsigned long)err_code);
            }
        }
        else
        {
            GeneralFEDataPage_Send(p_power_meas);
        }
    }
}

/**@brief	Send appropriate message based on current event count.
 */
void ant_fec_tx_send(irt_context_t * p_power_meas)
{
    static uint8_t count = 0; 
    
    // TOOD: conslodate where we send the broadcast message, single call
    // the rest of this code should just get a handle to the page to send.
    // This way we can centralize error handling, etc...
    
    // Check to see if we have any pending data page requests.
    // If so that message is sent, so return for this cycle.
    if (dequeue_request(p_power_meas))
        return;
    
    // xor , then flip ~, and with a bunch of 00s
    /* Binary patterns that match last 2 bits (*):
        0   0000 *
        1   0001 **
        2   0010 ***
        3   0011 -
        4   0100 *
        5   0101 **
        6   0110 ***
        7   0111 --
        
        Message Pattern:
        16 26 25 17  16 26 25 255 .{64 messages}. 80 80 .{64 messages}. 81 81
    */
    if (count == 128 || count == 129)
    {
        // Send this page twice consecutively.
        ant_common_page_transmit(ANT_FEC_TX_CHANNEL, ant_product_page);
    }
    else if (count == 64 || count == 65)
    {
        // Send this page twice consecutively.
        ant_common_page_transmit(ANT_FEC_TX_CHANNEL, ant_manufacturer_page);
    }
    else if (count % 61 == 0) 
    {
        // Send battery status every 61 messages.
        BatteryStatusSend(p_power_meas->battery_status);
    }
    else if (count == 125)
    {
        // Send boot/error diagnostics once per ~32.5 s superframe.
        IRTDiagnosticsPage_Send();
    }
    else if (  (~(0b10 ^ count) & 3) == 3  )
    {
        // Message sequence 2 & 6: Page 25.
        SpecificTrainerDataPage_Send(p_power_meas);
    }
    else if (  (~(0b111 ^ count) & 7) == 7  )
    {
        // Message sequence 7: Manufacturer specific page, IRT Extra Info.
        ManufacturerSpecificPage_Send(p_power_meas);
    }       
    else if (  (~(0b11 ^ count) & 3) == 3  )
    {
        // Message sequence 3: Page 17, or shared 17 / F6 / 17 / F7 when ERG diag is enabled.
        if (mp_user_profile != NULL &&
            SETTING_IS_SET(mp_user_profile->settings, SETTING_ANT_ERG_DIAG_ENABLED))
        {
            uint8_t slot = m_p17_subslot;
            m_p17_subslot = (uint8_t)((m_p17_subslot + 1u) & 0x03u);
            if (slot == 1u)
            {
                IRTErgDiagF6Page_Send();
            }
            else if (slot == 3u)
            {
                IRTErgDiagF7Page_Send();
            }
            else
            {
                GeneralSettingsPage_Send(p_power_meas);
            }
        }
        else
        {
            GeneralSettingsPage_Send(p_power_meas);
        }
    }     
    else 
    {
        // Default message, page 16.
        GeneralFEDataPage_Send(p_power_meas);    
    }
    
    // Reset after two complete, or increment.
    if (count == 129)
        count = 0;
    else 
        count++;
}

/**@brief	Handle messages sent from ANT+ FE-C display.
 */
void ant_fec_rx_handle(ant_evt_t * p_ant_evt)
{
    ANT_MESSAGE* p_mesg = (ANT_MESSAGE*)p_ant_evt->evt_buffer;

	// Deal with all messages sent from the FE-C display such as resistance 
	// control and calibration.
	// Only interested in BURST events right now for processing resistance control.
    if (p_ant_evt->event == EVENT_RX)
	{
		// TODO: remove these hard coded array position values and create defines.
		switch (p_mesg->ANT_MESSAGE_aucPayload[0])  // Switch on the page number.
		{
            case CALIBRATION_REQUEST_PAGE:
                HandleCalibrationRequestPage(p_mesg->ANT_MESSAGE_aucPayload);
                break;
                
            case BASIC_RESISTANCE_PAGE:
            case TARGET_POWER_PAGE:
            case WIND_RESISTANCE_PAGE:
            case TRACK_RESISTANCE_PAGE:           
                if (!calibration_is_active())
                {
                    HandleResistancePages(p_mesg->ANT_MESSAGE_aucPayload);
                }
                break;

            case USER_CONFIGURATION_PAGE:
                HandleUserConfigurationPage(p_mesg->ANT_MESSAGE_aucPayload);
                break;
            
			case ANT_PAGE_REQUEST_DATA:
				FE_LOG("[FE]:requesting data page: [%.2x]\r\n", 
                    p_mesg->ANT_MESSAGE_aucPayload[6]);
                
                // Add this to the request queue (validates command_type, page, and tx_count).
                if (!fec_req_queue_enqueue_page70(&m_request_queue, p_mesg->ANT_MESSAGE_aucPayload))
                {
                    FE_LOG("[FE] request ignored/dropped: page=0x%.2x cmd=0x%.2x\r\n",
                        p_mesg->ANT_MESSAGE_aucPayload[6],
                        p_mesg->ANT_MESSAGE_aucPayload[7]);
                }
				break;           
                
            case ANT_IRT_PAGE_SETTINGS:
                HandleIRTSettingsPage(p_mesg->ANT_MESSAGE_aucPayload);
                break; 

            case ANT_IRT_PAGE_POWER_ADJUST:
                HandleIRTPowerAdjustPage(p_mesg->ANT_MESSAGE_aucPayload);
                break;

			case WF_ANT_RESPONSE_PAGE_ID:
                // Determine the "command".
                switch (p_mesg->ANT_MESSAGE_aucPayload[1])  // 2nd byte in payload is the command.
                {
                    case ANT_BP_ENABLE_DFU_COMMAND:	// Invoke device firmware update mode.
                        mp_evt_handlers->on_enable_dfu_mode();
                        break;

                    case TOGGLE_BG_SCANNING_COMMAND:
                        mp_evt_handlers->on_toggle_bg_scanning();
                        break;

                    case ANT_BP_MOVE_SERVO_COMMAND: // Move the servo to a specific position.
                        if (!calibration_is_active())
                        {
                            HandleSetServo(p_ant_evt);
                        }
                        break;

                    case BLINK_LED_COMMAND:
                        mp_evt_handlers->on_blink_led();
                        break;

                    case SET_PARAMETER_COMMAND:
                        mp_evt_handlers->on_set_parameter(p_mesg->ANT_MESSAGE_aucPayload);
                        break;

                    case IRT_CALIBRATION_COMMAND:
                        HandleIRTCalibrationCommand(p_mesg->ANT_MESSAGE_aucPayload);
                        break;

                    default:
                        break;
                }            
                break;
            
			default:
				FE_LOG("[FE]:unrecognized message [%.2x][%.2x][%.2x][%.2x][%.2x][%.2x][%.2x][%.2x][%.2x]\r\n",
						p_mesg->ANT_MESSAGE_aucPayload[0],
						p_mesg->ANT_MESSAGE_aucPayload[1],
						p_mesg->ANT_MESSAGE_aucPayload[2],
						p_mesg->ANT_MESSAGE_aucPayload[3],
						p_mesg->ANT_MESSAGE_aucPayload[4],
						p_mesg->ANT_MESSAGE_aucPayload[5],
						p_mesg->ANT_MESSAGE_aucPayload[6],
						p_mesg->ANT_MESSAGE_aucPayload[7],
						p_mesg->ANT_MESSAGE_aucPayload[8]);
				break;
		}
	}  
}
