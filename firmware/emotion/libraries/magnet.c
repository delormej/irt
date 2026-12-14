/******************************************************************************
 * Copyright (c) 2015 Inside Ride Technologies, LLC. All Rights Reserved.
 *
 * @file  	magnet.c
 * @brief	Encapsulates the calculations for magnetic resistance.
 *
 */

#include "magnet.h"

#include <stdbool.h>
#include <float.h>
#include <stdint.h>
#include "irt_common.h"

#include "debug.h"

/**@brief Debug logging for module.
 *
 */
#ifdef ENABLE_DEBUG_LOG
#define MAG_LOG debug_log
#else
#define MAG_LOG(...)
#endif // ENABLE_DEBUG_LOG

#define COEFF_COUNT							4u				// Cubic poynomial has 4 coefficients.
															// The position between MAGNET_POSITION_MIN_RESISTANCE and this is linear.

#define SPEED1 		(float)(mp_mag_calibration_factors->low_speed_mps) / 1000.0f
#define SPEED2 		(float)(mp_mag_calibration_factors->high_speed_mps) / 1000.0f
#define COEFF_1		mp_mag_calibration_factors->low_factors
#define COEFF_2		mp_mag_calibration_factors->high_factors
#define GAP_OFFSET	((float)(mp_mag_calibration_factors->gap_offset) / 100.0f)	// Macro to convert gap offset storage format to decimal.
#define HAS_GAP_OFFSET() (mp_mag_calibration_factors->gap_offset != 0 && mp_mag_calibration_factors->gap_offset != -1)

static mag_calibration_factors_t* mp_mag_calibration_factors;

/**@brief	Calculates the coefficient values for a cubic polynomial
 *			that plots a power curve for the magnet at a given speed.
 *
 *@note		Uses linear interpolation to calculate each coefficient
 *			value based on known curves for 15 mph & 25 mph.
 */
static void curve_coeff(float speed_mps, float *coeff)
{
	for (uint8_t ix = 0; ix < COEFF_COUNT; ix++)
	{
		coeff[ix] = COEFF_1[ix] +
			((speed_mps - SPEED1) / (SPEED2 - SPEED1)) *
			(COEFF_2[ix] - COEFF_1[ix]);
	}
}

/**@brief	Calculates the bottom linear portion of watts returned between
 * 			the lowest spot the model calcuates and where we have known 0
 * 			watt values returned for a given speed.
 */
static float watts_linear(const float watts, uint16_t position)
{
	/* Adjust to a simple linear formula between the minimum watts returned by the model
			 * position and the position where we know it is 0.  */
	float linear_watts;

	linear_watts = (
				(float)(MAGNET_POSITION_MIN_RESISTANCE - position) /
				(float)(MAGNET_POSITION_MIN_RESISTANCE - mp_mag_calibration_factors->root_position)
			) * watts;

	/*
    MAG_LOG("pos: %i, watts_linear: %.2f from min: %.2f\r\n", position,
			linear_watts, watts);
            */
	return linear_watts;
}

static float curve_watts(const float *coeff, uint16_t position)
{
	float p = (float)position;
	return ((coeff[0] * p + coeff[1]) * p + coeff[2]) * p + coeff[3];
}

/*@brief    Solves for the servo position on the 3rd order polynomial which
 *          produces mag_watts, using binary search over
 *          [MAGNET_POSITION_MAX_RESISTANCE, root_position].
 *          Returns 0 if mag_watts exceeds maximum resistance at this speed.
 */
static uint16_t position_root(const float *coeff, float mag_watts)
{
	uint16_t lo = MAGNET_POSITION_MAX_RESISTANCE;
	uint16_t hi = mp_mag_calibration_factors->root_position;

	if (mag_watts > curve_watts(coeff, lo))
	{
		return 0;
	}

	while (hi - lo > 1)
	{
		uint16_t mid = (lo + hi) >> 1;
		if (curve_watts(coeff, mid) > mag_watts)
		{
			lo = mid;
		}
		else
		{
			hi = mid;
		}
	}

	float err_lo = curve_watts(coeff, lo) - mag_watts;
	float err_hi = mag_watts - curve_watts(coeff, hi);
	return (err_hi < err_lo) ? hi : lo;
}

/*@brief 	The model only goes so low.  For higher speeds at the model min
 * 			there may be less watts obtainable in between the model min and
 * 			where we know 0 occurs.
 *
 * 			Returns 0 if the value is in range.
 */
static uint16_t position_linear(const float *coeff, float mag_watts)
{
	uint16_t position = 0;
	float min_watts = curve_watts(coeff, mp_mag_calibration_factors->root_position);

	// Check if we're asking for less than the model can support.
	if (min_watts > 0.0f && mag_watts < min_watts)
	{
		position = (uint16_t)((((min_watts - mag_watts) / min_watts) *
				(MAGNET_POSITION_MIN_RESISTANCE - mp_mag_calibration_factors->root_position)) +
				mp_mag_calibration_factors->root_position);
	}

	return position;
}

/*@brief	Calculates the *MAG ONLY* portion of power given an offset.
 *
 */
static float watts_offset(float speed_mps, float watts, bool invert)
{
	float offset = GAP_OFFSET;
	if (invert)
	{
		offset = -offset;
	}

	float adjusted_watts = watts + (offset * speed_mps);

	MAG_LOG("[MAG] invert: %i, watts: %i, gap_offset: %i adjusted_watts: %i, speed_mps: %i\r\n", 
			invert, (int16_t)(watts), (int16_t)(offset*100.0f),
			(int16_t)(adjusted_watts), (uint16_t)(speed_mps*10));            

	return adjusted_watts;
}

/**@brief	Initializes the magnet module with a set of factors for a low and
 * 			high speed polynomial.
 */
void magnet_init(mag_calibration_factors_t* p_factors)
{
	mp_mag_calibration_factors = p_factors;
}

mag_calibration_factors_t magnet_get_default_factors()
{
	mag_calibration_factors_t ca_mag_factors;

	// Default to no gap offset.
	ca_mag_factors.gap_offset = 0;				

	// 15 mph in meters per second * 1,000.
	ca_mag_factors.low_speed_mps = 6705;

	// 25 mph in meters per second * 1,000.
	ca_mag_factors.high_speed_mps = 11176;

	// Position at which we no longer use power curve, revert to linear.
	ca_mag_factors.root_position = 1454;

	ca_mag_factors.low_factors[0] = 1.27516039631e-06f;
	ca_mag_factors.low_factors[1] = -0.00401345920329f;
	ca_mag_factors.low_factors[2] = 3.58655403892f;
	ca_mag_factors.low_factors[3] = -645.523540742f;

	ca_mag_factors.high_factors[0] = 2.19872670294e-06f;
	ca_mag_factors.high_factors[1] = -0.00686992504214f;
	ca_mag_factors.high_factors[2] = 6.03431060782f;
	ca_mag_factors.high_factors[3] = -998.115074474f;	

	return ca_mag_factors;
}

/**@brief	Calculates watts added by the magnet for a given speed at magnet
 *			position.  
 */
float magnet_watts(float speed_mps, uint16_t position)
{
	float coeff[COEFF_COUNT];
	float watts;
	uint16_t linear_position = 0;

	/*
	 * After max servo position the curve turns upwards.
	 * Below 7 mps, the method fails, so we don't adjust below this speed for now.
	 */
	if (position >= MAGNET_POSITION_MIN_RESISTANCE ||
		speed_mps < MIN_SPEED_MPS)
	{
		return 0.0f;
	}
	else if (position < MAGNET_POSITION_MAX_RESISTANCE)
	{
		position = MAGNET_POSITION_MAX_RESISTANCE;
	}
	else if (position > mp_mag_calibration_factors->root_position &&
			position < MAGNET_POSITION_MIN_RESISTANCE)
	{
		/* Between where the model stops and 0 watts is very little at low speed
		 * but could be ~10-15 watts at higher speeds.  Use a linear model to
		 * determine watts in this zone.
		 */
		linear_position = position;
		position = mp_mag_calibration_factors->root_position;
	}

	// Determine the curve for the speed.
	curve_coeff(speed_mps, coeff);

	watts = curve_watts(coeff, position);

	if (linear_position > 0)
	{
		// We're at the bottom range, so use linear equation.
		watts = watts_linear(watts, linear_position);
	}

	// If we have a gap offset, use it here.
	if (HAS_GAP_OFFSET())
	{
		watts = watts_offset(speed_mps, watts, false);
	}

	if (watts < 0.0f)
	{
		watts = 0.0f;
	}

	return watts;
}

/**@brief	Calculates magnet position for a given speed and watt target.
 *
 */
uint16_t magnet_position(float speed_mps, float mag_watts, target_power_e* p_target)
{
	float coeff[COEFF_COUNT];
	uint16_t position = 0;

	// Send the magnet to the home position if no mag watts required (check before gap_offset).
	if (mag_watts <= 0.0f)
	{
		*p_target = (mag_watts < 0.0f) ? TARGET_SPEED_TOO_HIGH : TARGET_AT_POWER;
		return MAGNET_POSITION_MIN_RESISTANCE;
	}

	// Calculate the offset.
	if (HAS_GAP_OFFSET())
	{
		mag_watts = watts_offset(speed_mps, mag_watts, true);
		if (mag_watts <= 0.0f)
		{
			*p_target = TARGET_AT_POWER;
			return MAGNET_POSITION_MIN_RESISTANCE;
		}
	}

	curve_coeff(speed_mps, coeff);

	// Attempt to solve for the position linearly.
	position = position_linear(coeff, mag_watts);

	// Otherwise, solve for the root.
	if (position == 0)
	{
		position = position_root(coeff, mag_watts);
	}

	if (position == 0 || position < MAGNET_POSITION_MAX_RESISTANCE)
	{
		// Requested power exceeds max resistance at this speed.
		*p_target = TARGET_SPEED_TOO_LOW;
		position = MAGNET_POSITION_MAX_RESISTANCE;
	}
	else
	{
		*p_target = TARGET_AT_POWER;
	}

	return position;
}
