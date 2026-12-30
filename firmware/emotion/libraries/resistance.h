/*
*******************************************************************************
* 
* By Jason De Lorme <jjdelorme@yahoo.com>
* http://www.roadacious.com
*
********************************************************************************/

#ifndef __RESISTANCE_H__
#define __RESISTANCE_H__

#include <stdint.h>
#include <float.h>
#include "irt_common.h"
#include "user_profile.h"

#define RESISTANCE_LEVELS 		resistance_level_count() 	// Number of resistance levels available.
#define ERG_ADJUST_MINOR		1U							// Percent watts to adjust increment /decrement for minor step
#define ERG_ADJUST_MAJOR		10U							// Percent watts to adjust increment /decrement for major step
#define ERG_ADJUST_MIN			50U							// Erg doesn't go below this watt level.
#define DEFAULT_ERG_WATTS				175u				// Default erg target_watts when not otherwise set.

/**@brief Resistance modes and control opcodes. */
typedef enum 
{
    // FE-C specific control page opcodes.
    RESISTANCE_SET_BASIC        = 0x30,
    RESISTANCE_SET_TARGET_POWER = 0x31,
    RESISTANCE_SET_FE_WIND      = 0x32,
    RESISTANCE_SET_TRACK        = 0x33,

    // Active resistance modes.
    // WIRE ABI: Page 0xF1 encodes (mode - 64u) into the top 2 bits of byte 4
    // (byte 6 of 10-byte BLE Admin envelope; ble_ant.c:encode_resistance_level),
    // decoded by CLI and PWA:
    //   0 = PERCENT (0x40), 1 = STANDARD (0x41), 2 = ERG (0x42), 3 = SIM (0x43).
    // Do NOT renumber these values.
	RESISTANCE_SET_PERCENT 		= 0x40,
	RESISTANCE_SET_STANDARD		= 0x41,
	RESISTANCE_SET_ERG			= 0x42,
	RESISTANCE_SET_SIM			= 0x43,

    // Direct servo position command (0xF0 0x61).
	RESISTANCE_SET_SERVO_POS 	= 0x5B
} resistance_mode_t;

/**@brief       Parameters for simulated wind resistance.
 */
typedef struct {
    float       wind_coefficient;               // Product of front surface area, drag coeff and air density.
    int8_t      wind_speed_km;                  // -127 - 127 km/h
    float       drafting_factor;                // Simulated drafting scale factor 0 - 1.00.        
} resistance_wind_t;

/**@brief       Parameters for simulated track resistance.
 */
typedef struct {
   float        grade;                          // Grade of simulated track (-200% - +200%).
   float        crr;                            // Coefficient of rolling resistance. 
} resistance_track_t;

/**@brief 		Resistance control event payload.
 * 				TODO: this belongs in a separate module responsible for decoding
 * 				resistance control messages.
 */
typedef struct
{
	resistance_mode_t 	operation;				// Operation to perform or mode to set for resistance.
	union {
        uint8_t*		    pBuffer; 				// Pointer to values required for the operation.
        float               total_resistance;       // Percentage of maximum resistance to be applied 0 - 100% in basic resistance mode.
        uint16_t            target_power;           // Erg Target power for a trainer operating in target power mode.
        resistance_wind_t   wind;                   // Simulated wind resistance factors.
        resistance_track_t  track;                  // Simulated track resistance factors.
    };    
} rc_evt_t;

/**@brief Set resistance event handler type. */
typedef void(*rc_evt_handler_t) (rc_evt_t rc_evt);

/**@brief Factors used when calculating simulation forces. */
typedef struct
{
	resistance_mode_t mode;
	float             crr;
	float 		      c;
	float 		      wind_speed_mps;
    float             drafting_factor;
	float 		      grade;
	int16_t 	      erg_watts;
	int16_t 	      unadjusted_erg_watts;	// Unadjusted, original erg target.
	uint8_t 	      level;
	uint8_t		      adjust_pct;				// Tracks a percentage of adjustment 0-254%
    target_power_e    power_limit;              // Tracks whether we're going too slow/fast to meet erg / sim target.
} irt_resistance_state_t;

/**@brief	Initializes the resistance module which controls the servo.
 *
 */
irt_resistance_state_t* resistance_init(uint32_t servo_pin_number, 
    user_profile_t* p_user_profile, irt_context_t* p_current_state);


/**@brief		Gets the current user friendly magnet position, 
 * 				integrating any servo offset.
 */
uint16_t resistance_servo_position();

/**@brief		Gets the current target user friendly magnet position,
 * 				integrating any servo offset.
 */
uint16_t resistance_target_position(void);

/**@brief		Gets the current resistance state object.
 *
 */
irt_resistance_state_t* resistance_state_get(void);

/**@brief		Sets the position of the servo.
 *
 */
void resistance_position_set(uint16_t position, uint8_t smooth_steps);

/**@brief		Validates the values of positions are in range.
 *
 */
bool resistance_positions_validate(servo_positions_t* positions);

/**@brief		Sets the resistance to a specific level by moving the servo to the 
 *					corresponding position.
 *
 *@note			Levels 0-9 allowable.
 */
void resistance_level_set(uint8_t level);

/**@brief		Gets the levels of standard resistance available.
  */
uint8_t resistance_level_count(void);

/**@brief		Gets the percentage of total resistance at a given servo position.
 * @returns		Percentage of maximum resistance (Units: 0.5%, Range: 0-100%).
 */
uint8_t resistance_pct_get(uint16_t position);

/**@brief		Sets the resistance to a value 0-100 percent.
 *
 */
void resistance_pct_set(float percent);

/**@brief		Sets erg mode with a watt target.
 *
 */
void resistance_erg_set(uint16_t watts);

/**@brief		Atomically updates all simulation parameters and switches to SIM mode
 *				with an immediate resistance adjustment.
 */
void resistance_sim_set(float wind_mps, float grade, float crr, float cw, float drafting);

/**@brief		Captures pre-pause servo target, stops ERG/SIM adjustment timer, and parks
 *				the servo immediately to MAGNET_POSITION_OFF (2000).
 */
void resistance_pause(void);

/**@brief		Returns true when an explicit pause snapshot is active.
 */
bool resistance_pause_is_active(void);

/**@brief		Restores pre-pause resistance mode/position and restarts ERG/SIM adjustment timer.
 */
void resistance_resume(void);

/**@brief		Adjusts resistance +/- by either a step or % (erg mode).
 *
 */
uint32_t resistance_step(bool increment, bool minor_step);

/**@brief		Polls servo ramp state and resets power averaging once the move settles.
 *
 */
void resistance_poll(void);

/**@brief		Stops ERG/SIM adjust timers, switches to standard level 0, clears servo ramping,
 *				and commands the servo directly to servo_pos for spin-down calibration.
 */
void resistance_calibration_hold(uint16_t servo_pos);

/**@brief		Feeds a 4-Hz raw flywheel speed sample into the Phase 19D-Fast
 *				EMA (d2v)^2 standing freeze gate.
 */
void resistance_on_speed_sample(float speed_mps, float dt_s);

/**@brief		Returns true when the Phase 19D-Fast standing freeze gate is active.
 */
bool resistance_standing_freeze_is_active(void);

/**@brief		Encodes ERG Diagnostics Page 0xF6 (ERG/PM loop state) from the latest snapshot.
 */
void resistance_fill_page_f6(uint8_t out_page[8]);

/**@brief		Encodes ERG Diagnostics Page 0xF7 (actuation & thermal context) from the latest snapshot.
 */
void resistance_fill_page_f7(uint8_t out_page[8]);

/**@brief		Returns true once after each resistance_adjust_internal() snapshot update
 *				and clears the dirty flag (for event-driven BLE Admin notifications).
 */
bool resistance_diag_consume_dirty(void);


#endif //__RESISTANCE_H__
