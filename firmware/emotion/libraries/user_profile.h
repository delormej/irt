/*
*******************************************************************************
*
* By Jason De Lorme <jason@insideride.com>
* http://www.insideride.com
*
* This module is responsible for calculating power based on rider profile 
* e.g. weight, current speed and resistance.
*
********************************************************************************/

#ifndef __USER_PROFILE_H__
#define __USER_PROFILE_H__

#include <stdint.h>
#include <float.h>
#include "irt_common.h"
#include "magnet.h"

#define PROFILE_VERSION					22u	            // Current version of the profile.

// Legacy bits 0, 3, 4 (ACL_SLEEP, ANT_BP, ANT_FEC) remain retired/reserved;
// bits 1, 2, 5, and 6 control optional BLE CPS, auxiliary ANT+ channels, and ANT+ ERG diagnostics
// while preserving the 108-byte flash ABI (all exposed in Page 0xF2 byte 7).
#define SETTING_BLE_CPS_ENABLED			2UL				// Bit 1 (0x0002): BLE Cycling Power Service (0x1818) enabled.
#define SETTING_ANT_CTRL_ENABLED		4UL				// Bit 2 (0x0004): ANT+ Remote Control (Ch 2) enabled.
#define SETTING_ANT_ERG_DIAG_ENABLED	32UL			// Bit 5 (0x0020): Share ANT+ FE-C Page 17 slot with ERG diag 0xF6/0xF7 (reclaimed from retired EXTRA_INFO).
#define SETTING_ANT_BIKE_SPEED_ENABLED	64UL			// Bit 6 (0x0040): ANT+ Bike Speed (Ch 3) enabled.
#define SETTING_ANT_TR_PAUSE_ENABLED	128UL			// ANT+ Command via button to pause Trainer Road.
#define SETTING_INVALID					65535UL			// Max for 16 bit settings.

/**@brief	Helper macro for determining if a setting is flagged.
 */
#define SETTING_IS_SET(SETTINGS, SETTING) \
	((SETTINGS & SETTING) == SETTING_VALUE(SETTING))

/**@brief	Helper to get the value independent of whether we persist.
 */
#define SETTING_VALUE(SETTING) \
	(SETTING & 0x7FFF)

#define DEFAULT_POWER_ADJUST_SECONDS	3
#define DEFAULT_POWER_AVERAGE_SECONDS	3
#define DEFAULT_SMOOTHING_STEPS			4		

/**@brief	Structure used to for storing/reading user profile.
 * 			Must be at least PSTORAGE_MIN_BLOCK_SIZE (i.e. 16 bytes) in size and should be word aligned (16 bits).
 */
typedef struct user_profile_s {
	uint8_t		version;					// Version of the profile for future compatibility purposes.
	uint8_t		reserved;					// Padding (word alignment size is 16 bits).
	uint16_t	settings;					// Bitmask of feature/settings to turn on/off.
	uint16_t	total_weight_kg;			// Stored in int format 1/100, e.g. 8181 = 81.81kg
	uint16_t	wheel_size_mm;				// Circumference of wheel size in millimeters, e.g. 2070 is 2.07 meters.
	uint8_t		reserved_ca[4];				// Retired ca_slope / ca_intercept (kept for 108-byte flash ABI).
	uint16_t	ca_temp;					// need Temperature recorded when calibration was set.  See: Bicycling Science (1% drop in Crr proportional to 1 degree change in temp).
	uint16_t	ca_reserved;				// Placeholder for another calibration value if necessary.
	int16_t		servo_offset;				// Calibration offset for servo position.
	servo_positions_t servo_positions;		// Servo positions (size should be 21 bytes)
	float		ca_drag;					// Calibration co-efficient of drag which produces the "curve" from a coastdown.
	float		ca_rr;						// Co-efficient of rolling resistance.
	mag_calibration_factors_t ca_mag_factors; // Magnet calibration factors.
    uint16_t	user_weight_kg;			    // Stored in int format 1/100, unit 0.01kg, range: 0 - 655.34kg.
	uint16_t	power_meter_ant_id;			// Device Id of power meter to pair to.
	uint8_t		power_adjust_seconds;		// In erg/sim mode, attempt to adjust power every n seconds. 
	uint8_t		power_average_seconds;		// In erg/sim mode, window size (in seconds) for averaging power and speed.
	uint8_t		servo_smoothing_steps;		// In sim mode, slow the servo down for a more realistic feel or not.        
	uint8_t		min_adjust_speed_mps;		// Stored in 1/10, i.e. 4.1mps = 41.  In erg/sim mode, minimum speed when we no longer adjust resistance (prevents erging out).
	uint8_t		reserved_2[9];				// Forcing 16 bit block size alignment.
} user_profile_t;

typedef char user_profile_size_check[(sizeof(user_profile_t) == 108u) ? 1 : -1];

/**@brief Returns a pointer to the user profile object. */
user_profile_t* user_profile_get(void);

/**@brief Stores user profile in persistent storage on the device. */
uint32_t user_profile_store(void);

#endif // __USER_PROFILE_H__
