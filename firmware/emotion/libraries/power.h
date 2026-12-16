/*
*******************************************************************************
*
* By Jason De Lorme <jason@insideride.com>
* Inside Ride Technologies, LLC
*
* This module is responsible for calculating power based on rider profile 
* e.g. weight, current speed and resistance.
*
********************************************************************************/

#ifndef __POWER_H__
#define __POWER_H__

#include <stdint.h>
#include "irt_common.h"
#include "user_profile.h"

/**@brief	Determines the right power calculation method (linear vs. bicycling science)
 * 			and returns estimated power based on speed (no magnet).
 */
float power_magoff(float speed_mps);

/**@brief	Calculates and records current power measurement relative to last measurement.
 *
 */
uint32_t power_calc(irt_context_t* p_meas);

/**@brief	Initializes power module with a profile pointer that contains things like
 * 			the total rider weight, calibration details, etc...
 *
 */
void power_init(user_profile_t* p_profile);

/**@brief	Advances the virtual drum thermal ODE by dt_s seconds at (speed_mps, servo_pos).
 */
void power_thermal_step(float speed_mps, uint16_t servo_pos, float dt_s);

/**@brief	Returns the current virtual drum temperature rise above ambient (deg C).
 */
float power_drum_delta_t_get(void);

/**@brief	Resets the virtual drum temperature rise to 0.0 C (cold ambient).
 */
void power_thermal_reset(void);

#endif // __POWER_H__
