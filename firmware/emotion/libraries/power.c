/*
*******************************************************************************
*
* By Jason De Lorme <jjdelorme@yahoo.com>
* http://www.roadacious.com
*
********************************************************************************/

#include <float.h>
#include <math.h>
#include <stddef.h>
#include "math_private.h"
#include "power.h"
#include "nrf_error.h"
#include "app_error.h"
#include "resistance.h"
#include "simulation.h"
#include "speed.h"
#include "debug.h"
#include "irt_common.h"
#include "magnet.h"

/**@brief Debug logging for module.
 */
#ifdef ENABLE_DEBUG_LOG
#define PW_LOG debug_log
#else
#define PW_LOG(...)
#endif // ENABLE_DEBUG_LOG

#define THERMAL_C_DRUM          2383.0f     // J/K
#define THERMAL_H0              1.14f       // W/K
#define THERMAL_H1              0.504f      // W/(K * m/s)
#define THERMAL_MAX_DELTA_T     120.0f      // Safety upper bound (C)
#define FEC_MAX_POWER_W         4094.0f     // 12-bit unsigned max (0xFFF = invalid)

static user_profile_t* mp_profile = NULL;
static float m_drum_delta_t = 0.0f;

/**@brief	Calculates estimated torque given watts and time.
 */
static uint16_t power_torque_calc(int16_t watts, uint16_t period_seconds_2048)
{
	if (watts <= 0 || period_seconds_2048 == 0u)
	{
		return 0u;
	}

	return (uint16_t)(((float)watts * (float)period_seconds_2048) / (128.0f * MATH_PI));
}

/**@brief	Advances the virtual drum thermal ODE using precomputed magnetic power.
 */
static void power_thermal_update_from_pmag(float v, float p_mag, float dt_s)
{
	if (!(dt_s > 0.0f))
	{
		return;
	}

	float v_safe = (v > 0.0f) ? v : 0.0f;
	float p_safe = (p_mag > 0.0f) ? p_mag : 0.0f;
	float cooling = (THERMAL_H0 + (THERMAL_H1 * v_safe)) * m_drum_delta_t;

	m_drum_delta_t += (dt_s * (p_safe - cooling)) / THERMAL_C_DRUM;

	if (!(m_drum_delta_t > 0.0f))
	{
		m_drum_delta_t = 0.0f;
	}
	else if (m_drum_delta_t > THERMAL_MAX_DELTA_T)
	{
		m_drum_delta_t = THERMAL_MAX_DELTA_T;
	}

	magnet_set_drum_delta_t(m_drum_delta_t);
}

void power_thermal_reset(void)
{
	m_drum_delta_t = 0.0f;
	magnet_set_drum_delta_t(0.0f);
}

float power_drum_delta_t_get(void)
{
	return m_drum_delta_t;
}

void power_thermal_step(float speed_mps, uint16_t servo_pos, float dt_s)
{
	power_thermal_update_from_pmag(speed_mps, magnet_watts(speed_mps, servo_pos), dt_s);
}

void power_init(user_profile_t* p_profile)
{
	mp_profile = p_profile;
	power_thermal_reset();
}

float power_magoff(float speed_mps)
{
	float watts = 0.0f;

	if (!(speed_mps > 0.0f) || mp_profile == NULL)
	{
		return 0.0f;
	}

	if (!isnan(mp_profile->ca_drag) && !isnan(mp_profile->ca_rr))
	{
		// Bicycling Science power equation: ((K * v^2) + rr) * v
		watts = ((mp_profile->ca_drag * speed_mps * speed_mps) + mp_profile->ca_rr) * speed_mps;
	}
	else
	{
		// Legacy fallback linear power equation (single-precision float literals).
		float mph = speed_mps * 2.237f;
		float lbs = ((float)mp_profile->total_weight_kg / 100.0f) * 2.205f;
		watts = (mph * 14.04f - 33.6f) -
			((((mph * 14.04f - 33.06f) - (mph * 8.75f - 16.21f)) / 90.0f) * (220.0f - lbs));
	}

	if (!(watts > 0.0f))
	{
		watts = 0.0f;
	}

	return watts;
}

uint32_t power_calc(irt_context_t* p_meas)
{
	float v = p_meas->instant_speed_mps;
	float v_curr = 0.0f;
	float v_prev = 0.0f;
	float dt_s = 0.0f;

	speed_filtered_mps(&v_curr, &v_prev, &dt_s);

	float p_base = power_magoff(v);
	float p_mag  = magnet_watts(v, p_meas->servo_position);
	float p_accel = (dt_s > 0.0f)
		? (0.5f * ROLLER_INERTIA_KG * ((v_curr * v_curr) - (v_prev * v_prev)) / dt_s)
		: 0.0f;

	power_thermal_update_from_pmag(v, p_mag, dt_s);

	float p_total = p_base + p_mag + p_accel;
	if (!(p_total > 0.0f) || !(v > 0.0f))
	{
		p_total = 0.0f;
	}
	else if (p_total > FEC_MAX_POWER_W)
	{
		p_total = FEC_MAX_POWER_W;
	}

	p_meas->instant_power = (int16_t)(p_total + 0.5f);

	uint16_t torque = power_torque_calc(p_meas->instant_power, p_meas->wheel_period);
	p_meas->accum_torque += torque;

	return IRT_SUCCESS;
}
