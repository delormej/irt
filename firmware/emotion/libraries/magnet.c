/******************************************************************************
 * Copyright (c) 2015 Inside Ride Technologies, LLC. All Rights Reserved.
 *
 * @file  	magnet.c
 * @brief	Encapsulates the calculations for magnetic resistance (Eddy v2 LUT).
 *
 */

#include "magnet.h"

#include <math.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>
#include "irt_common.h"
#include "debug.h"

/**@brief Debug logging for module.
 */
#ifdef ENABLE_DEBUG_LOG
#define MAG_LOG debug_log
#else
#define MAG_LOG(...)
#endif // ENABLE_DEBUG_LOG

#define MAG_LUT_STEP                    25u
#define MAG_LARGE_LUT_LEN               33u
#define MAG_SMALL_LUT_LEN               33u
#define MAG_ALPHA_AL                    0.0040f
#define MAG_ADJUST_GAIN                 0.5f

typedef struct mag_spec_s
{
	const uint16_t* lut;
	uint8_t         len;
	uint16_t        max_res_pos;
	float           v_pk0;
	uint16_t        target_time_mag_on_ms;
} mag_spec_t;

// Scaled x10 (0.1 W resolution); positions 800, 825, ..., 1600. Strictly decreasing.
static const uint16_t MAG_LUT_A10[MAG_LARGE_LUT_LEN] = {
	5997u, 5879u, 5748u, 5601u, 5438u, 5259u, 5062u, 4849u, 4619u, 4374u, 4114u,
	3843u, 3563u, 3277u, 2989u, 2702u, 2420u, 2146u, 1885u, 1638u, 1408u, 1197u,
	1004u,  832u,  678u,  543u,  425u,  323u,  235u,  161u,   98u,   45u,    0u
};

// Scaled x10 (0.1 W resolution); positions 800, 825, ..., 1600. Strictly decreasing.
static const uint16_t MAG_LUT_SMALL_A10[MAG_SMALL_LUT_LEN] = {
	4902u, 4873u, 4818u, 4726u, 4611u, 4453u, 4258u, 4034u, 3775u, 3480u, 3161u,
	2836u, 2520u, 2227u, 1954u, 1692u, 1436u, 1180u,  935u,  712u,  525u,  382u,
	 279u,  207u,  155u,  117u,   88u,   65u,   48u,   34u,   21u,   10u,    0u
};

static const mag_spec_t MAG_SPEC_LARGE = {
	.lut                   = MAG_LUT_A10,
	.len                   = MAG_LARGE_LUT_LEN,
	.max_res_pos           = MAGNET_POSITION_MAX_RESISTANCE,
	.v_pk0                 = MAG_V_PK0_MPS,
	.target_time_mag_on_ms = MAG_LARGE_TARGET_TIME_MAG_ON_MS
};

static const mag_spec_t MAG_SPEC_SMALL = {
	.lut                   = MAG_LUT_SMALL_A10,
	.len                   = MAG_SMALL_LUT_LEN,
	.max_res_pos           = MAG_SMALL_MAX_RES_POS,
	.v_pk0                 = MAG_SMALL_V_PK0_MPS,
	.target_time_mag_on_ms = MAG_SMALL_TARGET_TIME_MAG_ON_MS
};

static mag_calibration_factors_t* mp_mag_calibration_factors = NULL;
static float m_drum_delta_t = 0.0f;

static const mag_spec_t* active_spec(void)
{
	if (mp_mag_calibration_factors != NULL &&
	    mp_mag_calibration_factors->magnet_type == (uint8_t)MAG_TYPE_SMALL_17MM)
	{
		return &MAG_SPEC_SMALL;
	}
	return &MAG_SPEC_LARGE;
}

void magnet_init(mag_calibration_factors_t* p_factors)
{
	mp_mag_calibration_factors = p_factors;
}

mag_calibration_factors_t magnet_get_default_factors(void)
{
	mag_calibration_factors_t ca_mag_factors;
	memset(&ca_mag_factors, 0, sizeof(ca_mag_factors));

	ca_mag_factors.gap_offset  = 0;
	ca_mag_factors.version     = MAG_CAL_VERSION;
	ca_mag_factors.v_pk0       = MAG_V_PK0_MPS;
	ca_mag_factors.magnet_type = (uint8_t)MAG_TYPE_LARGE_30MM;

	return ca_mag_factors;
}

mag_type_e magnet_type_get(void)
{
	return (active_spec() == &MAG_SPEC_SMALL) ? MAG_TYPE_SMALL_17MM : MAG_TYPE_LARGE_30MM;
}

float magnet_default_v_pk0(mag_type_e mag_type)
{
	return (mag_type == MAG_TYPE_SMALL_17MM) ? MAG_SMALL_V_PK0_MPS : MAG_V_PK0_MPS;
}

uint16_t magnet_max_resistance_pos(void)
{
	return active_spec()->max_res_pos;
}

uint16_t magnet_target_time_mag_on_ms(void)
{
	return active_spec()->target_time_mag_on_ms;
}

void magnet_set_drum_delta_t(float delta_t_c)
{
	m_drum_delta_t = (delta_t_c > 0.0f) ? delta_t_c : 0.0f;
}

float magnet_get_drum_delta_t(void)
{
	return m_drum_delta_t;
}

float magnet_k_gap(void)
{
	if (mp_mag_calibration_factors == NULL)
	{
		return 1.0f;
	}

	int16_t g = mp_mag_calibration_factors->gap_offset;
	if (g == 0 || g == MAG_GAP_OFFSET_UNINIT)
	{
		return 1.0f;
	}

	float k = 1.0f + ((float)g / 1000.0f);
	if (k < MAG_K_GAP_MIN)
	{
		k = MAG_K_GAP_MIN;
	}
	else if (k > MAG_K_GAP_MAX)
	{
		k = MAG_K_GAP_MAX;
	}

	return k;
}

float eddy_a_of_x(uint16_t position)
{
	const mag_spec_t* spec = active_spec();
	if (position >= MAGNET_POSITION_MIN_RESISTANCE)
	{
		return 0.0f;
	}
	if (position <= spec->max_res_pos)
	{
		return (float)spec->lut[0] * 0.1f;
	}

	uint16_t offset = position - spec->max_res_pos;
	uint8_t idx = (uint8_t)(offset / MAG_LUT_STEP);
	uint16_t rem = offset - ((uint16_t)idx * MAG_LUT_STEP);

	float a0 = (float)spec->lut[idx];
	float a1 = (float)spec->lut[idx + 1u];
	float a10 = a0 + ((a1 - a0) * ((float)rem / (float)MAG_LUT_STEP));

	return a10 * 0.1f;
}

float eddy_speed_factor(float speed_mps, float drum_delta_t)
{
	if (!(speed_mps > 0.0f))
	{
		return 0.0f;
	}

	const mag_spec_t* spec = active_spec();
	float dt_c = (drum_delta_t > 0.0f) ? drum_delta_t : 0.0f;
	float v_pk0 = spec->v_pk0;

	if (mp_mag_calibration_factors != NULL &&
		isfinite(mp_mag_calibration_factors->v_pk0) &&
		mp_mag_calibration_factors->v_pk0 > 1.0f)
	{
		v_pk0 = mp_mag_calibration_factors->v_pk0;
	}

	float v_pk = v_pk0 * (1.0f + (MAG_ALPHA_AL * dt_c));
	float v2 = speed_mps * speed_mps;

	return v2 / ((v_pk * v_pk) + v2);
}

float magnet_watts_thermal(float speed_mps, uint16_t position, float drum_delta_t)
{
	if (!(speed_mps > 0.0f) || position >= MAGNET_POSITION_MIN_RESISTANCE)
	{
		return 0.0f;
	}

	return magnet_k_gap() * eddy_a_of_x(position) * eddy_speed_factor(speed_mps, drum_delta_t);
}

float magnet_watts(float speed_mps, uint16_t position)
{
	return magnet_watts_thermal(speed_mps, position, m_drum_delta_t);
}

uint16_t magnet_position_thermal(float speed_mps, float mag_watts, float drum_delta_t, target_power_e* p_target)
{
	const mag_spec_t* spec = active_spec();
	target_power_e local_target = TARGET_AT_POWER;
	if (p_target == NULL)
	{
		p_target = &local_target;
	}

	if (!(mag_watts > 0.0f))
	{
		*p_target = (mag_watts < 0.0f) ? TARGET_SPEED_TOO_HIGH : TARGET_AT_POWER;
		return MAGNET_POSITION_MIN_RESISTANCE;
	}

	float denom = magnet_k_gap() * eddy_speed_factor(speed_mps, drum_delta_t);
	if (!(denom > 0.0f))
	{
		*p_target = TARGET_SPEED_TOO_LOW;
		return spec->max_res_pos;
	}

	float a_target10 = (mag_watts / denom) * 10.0f;
	if (a_target10 > (float)spec->lut[0])
	{
		*p_target = TARGET_SPEED_TOO_LOW;
		return spec->max_res_pos;
	}

	// 5-step binary search over strictly decreasing active LUT (33 large / 33 small).
	uint8_t lo = 0u;
	uint8_t hi = (uint8_t)(spec->len - 1u);
	while ((hi - lo) > 1u)
	{
		uint8_t mid = (uint8_t)((lo + hi) >> 1);
		if ((float)spec->lut[mid] >= a_target10)
		{
			lo = mid;
		}
		else
		{
			hi = mid;
		}
	}

	float a_lo = (float)spec->lut[lo];
	float a_hi = (float)spec->lut[hi];
	float span = a_lo - a_hi; // >= 10.0f across all LUTs (45 large, 10 small), never zero.
	float frac = (a_lo - a_target10) / span;
	if (frac < 0.0f)
	{
		frac = 0.0f;
	}
	else if (frac > 1.0f)
	{
		frac = 1.0f;
	}

	uint16_t pos = (uint16_t)(spec->max_res_pos +
	                          ((uint16_t)lo * MAG_LUT_STEP) +
	                          (uint16_t)((frac * (float)MAG_LUT_STEP) + 0.5f));
	if (pos < spec->max_res_pos)
	{
		pos = spec->max_res_pos;
	}
	else if (pos > MAGNET_POSITION_MIN_RESISTANCE)
	{
		pos = MAGNET_POSITION_MIN_RESISTANCE;
	}

	*p_target = TARGET_AT_POWER;
	return pos;
}

uint16_t magnet_position(float speed_mps, float mag_watts, target_power_e* p_target)
{
	return magnet_position_thermal(speed_mps, mag_watts, m_drum_delta_t, p_target);
}

uint16_t magnet_position_adjust(float pm_watts, float target_watts, float speed_mps,
                                uint16_t current_x, float drum_delta_t, float accel_mps2,
                                target_power_e* p_target)
{
	const mag_spec_t* spec = active_spec();
	target_power_e local_target = TARGET_AT_POWER;
	if (p_target == NULL)
	{
		p_target = &local_target;
	}

	if (!(speed_mps > 0.0f))
	{
		*p_target = TARGET_SPEED_TOO_LOW;
		return spec->max_res_pos;
	}

	float steady_pm = pm_watts - (ROLLER_INERTIA_KG * speed_mps * accel_mps2);
	float err = target_watts - steady_pm;

	if (fabsf(err) <= MAG_ADJUST_DEADBAND_WATTS)
	{
		uint16_t clamped_x = current_x;
		if (clamped_x < spec->max_res_pos)
		{
			clamped_x = spec->max_res_pos;
		}
		else if (clamped_x > MAGNET_POSITION_MIN_RESISTANCE)
		{
			clamped_x = MAGNET_POSITION_MIN_RESISTANCE;
		}

		if (clamped_x <= spec->max_res_pos && err > 0.0f)
		{
			*p_target = TARGET_SPEED_TOO_LOW;
		}
		else if (clamped_x >= MAGNET_POSITION_MIN_RESISTANCE && err < 0.0f)
		{
			*p_target = TARGET_SPEED_TOO_HIGH;
		}
		else
		{
			*p_target = TARGET_AT_POWER;
		}
		return clamped_x;
	}

	float p_mag_new = magnet_watts_thermal(speed_mps, current_x, drum_delta_t) + (MAG_ADJUST_GAIN * err);
	return magnet_position_thermal(speed_mps, p_mag_new, drum_delta_t, p_target);
}

void magnet_encode_page_f5(const mag_calibration_factors_t* p_factors,
                           float drum_delta_t,
                           uint8_t out_page[8])
{
	if (out_page == NULL)
	{
		return;
	}

	out_page[0] = 0xF5u;
	out_page[7] = 0xFFu;

	if (p_factors == NULL)
	{
		memset(&out_page[1], 0xFF, 6u);
		return;
	}

	uint16_t raw_gap = (uint16_t)p_factors->gap_offset;
	out_page[1] = (uint8_t)(raw_gap & 0xFFu);
	out_page[2] = (uint8_t)(raw_gap >> 8u);

	out_page[3] = (p_factors->version > 0xFEu) ? 0xFFu : (uint8_t)p_factors->version;

	uint16_t raw_vpk = 0xFFFFu;
	if (isfinite(p_factors->v_pk0) &&
	    p_factors->v_pk0 > 0.0f &&
	    p_factors->v_pk0 < 65.535f)
	{
		long v_mmps = lroundf(p_factors->v_pk0 * 1000.0f);
		if (v_mmps > 0L && v_mmps < 65535L)
		{
			raw_vpk = (uint16_t)v_mmps;
		}
	}
	out_page[4] = (uint8_t)(raw_vpk & 0xFFu);
	out_page[5] = (uint8_t)(raw_vpk >> 8u);

	uint8_t raw_dt = 0xFFu;
	if (isfinite(drum_delta_t))
	{
		if (drum_delta_t <= 0.0f)
		{
			raw_dt = 0u;
		}
		else if (drum_delta_t >= 127.0f)
		{
			raw_dt = 254u;
		}
		else
		{
			long dt_half = lroundf(drum_delta_t * 2.0f);
			if (dt_half < 0L)
			{
				dt_half = 0L;
			}
			else if (dt_half > 254L)
			{
				dt_half = 254L;
			}
			raw_dt = (uint8_t)dt_half;
		}
	}
	out_page[6] = raw_dt;
	out_page[7] = (p_factors->magnet_type <= (uint8_t)MAG_TYPE_SMALL_17MM)
	              ? p_factors->magnet_type
	              : 0xFFu;
}

void magnet_fill_page_f5(uint8_t out_page[8])
{
	magnet_encode_page_f5(mp_mag_calibration_factors, m_drum_delta_t, out_page);
}
