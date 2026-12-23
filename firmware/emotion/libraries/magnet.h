/******************************************************************************
 * Copyright (c) 2015 Inside Ride Technologies, LLC. All Rights Reserved.
 *
 * @file  	magnet.h
 * @brief	Encapsulates the calculations for magnetic resistance (Eddy v2 LUT).
 *
 */

#ifndef MAGNET_H_
#define MAGNET_H_

#include <stdint.h>
#include <float.h>
#include "irt_common.h"

/*
 * These MIN & MAX positions represent the limits of the math that has been
 * calculated for resistance based on position.  The values are USER position
 * values as opposed to ACTUAL servo position values, which are different
 * MIN & MAX.
 *
 * ACTUAL servo position is user value + servo offset, i.e.
 * 	800 (user) + 351 (offset) = 1,151 (actual)
 */
#define MAGNET_POSITION_OFF             2000u       // Parked servo position, well out of range.
#define MAGNET_POSITION_MIN_RESISTANCE  1600u       // Above or at this position, mag watts = 0.
#define MAGNET_POSITION_MAX_RESISTANCE  800u        // Minimum user position (maximum resistance).

#define MAG_CAL_VERSION                 2u          // Eddy-current v2 calibration schema.
#define MAG_V_PK0_MPS                   7.195f      // Cold peak-force speed (m/s), large 30x10 mm magnet.
#define MAG_SMALL_MAX_RES_POS           900u        // Minimum user position for small 17x10 mm magnet.
#define MAG_SMALL_V_PK0_MPS             8.458f      // Cold peak-force speed (m/s), small 17x10 mm magnet.
#define MAG_LARGE_TARGET_TIME_MAG_ON_MS 1140u       // Cold Mag-ON spin-down target (ms) at servo 1100, large magnet.
#define MAG_SMALL_TARGET_TIME_MAG_ON_MS 1380u       // Cold Mag-ON spin-down target (ms) at servo 1100, small magnet.
#define MAG_GAP_OFFSET_UNINIT           (-1)        // Erased flash sentinel (0xFFFF).
#define MAG_K_GAP_MIN                   0.25f
#define MAG_K_GAP_MAX                   2.50f
#define MAG_ADJUST_DEADBAND_WATTS       2.0f        // Deadband for closed-loop PM adjustment.

/**@brief	Magnet hardware variant selector stored in mag_calibration_factors_t. */
typedef enum mag_type_e
{
	MAG_TYPE_LARGE_30MM = 0u,
	MAG_TYPE_SMALL_17MM = 1u
} mag_type_e;

/**@brief	Structure to encapsulate magnet calibration factors (40-byte ABI).
 */
typedef struct mag_calibration_factors_s
{
	int16_t		gap_offset;     // Offset 0 (2B): signed 0.1% delta from 1.0 (0 or -1 => k_gap = 1.0f)
	uint16_t	version;        // Offset 2 (2B): 0xFFFF erased, 2 = Eddy v2
	float		v_pk0;          // Offset 4 (4B): cold peak-force speed (m/s), default 7.195f (large) / 8.458f (small)
	uint8_t		magnet_type;    // Offset 8 (1B): mag_type_e (0 = large 30x10 mm, 1 = small 17x10 mm, 0xFF/other => large)
	uint8_t		reserved[31];   // Offset 9..39 (31B): preserves 40-byte ABI in user_profile_t
} mag_calibration_factors_t;

typedef char mag_calibration_factors_size_check[(sizeof(mag_calibration_factors_t) == 40u) ? 1 : -1];

/**@brief	Initializes the magnet module with calibration factors. */
void magnet_init(mag_calibration_factors_t* p_factors);

/**@brief	Returns the default Eddy v2 magnet calibration factors. */
mag_calibration_factors_t magnet_get_default_factors(void);

/**@brief	Returns the active magnet type (NULL/erased/unknown defaults to MAG_TYPE_LARGE_30MM). */
mag_type_e magnet_type_get(void);

/**@brief	Returns the default cold peak-force speed v_pk0 (m/s) for a magnet type. */
float magnet_default_v_pk0(mag_type_e mag_type);

/**@brief	Returns the maximum-resistance user servo position for the active magnet. */
uint16_t magnet_max_resistance_pos(void);

/**@brief	Returns the expected cold Mag-ON spin-down time (ms) at servo 1100 for the active magnet. */
uint16_t magnet_target_time_mag_on_ms(void);

/**@brief	Sets/gets the virtual drum temperature rise above ambient (deg C). */
void magnet_set_drum_delta_t(float delta_t_c);
float magnet_get_drum_delta_t(void);

/**@brief	Evaluates the magnetic amplitude LUT A(x) in watts at user servo position. */
float eddy_a_of_x(uint16_t position);

/**@brief	Evaluates the thermal-compensated Smythe eddy-current speed factor v^2 / (v_pk^2 + v^2). */
float eddy_speed_factor(float speed_mps, float drum_delta_t);

/**@brief	Returns the multiplicative gap calibration scale factor k_gap in [0.25, 2.50]. */
float magnet_k_gap(void);

/**@brief	Calculates watts added by the magnet using current virtual drum temperature. */
float magnet_watts(float speed_mps, uint16_t position);

/**@brief	Calculates watts added by the magnet at an explicit drum temperature rise. */
float magnet_watts_thermal(float speed_mps, uint16_t position, float drum_delta_t);

/**@brief	Calculates magnet position for a given speed and watt target (current drum temp). */
uint16_t magnet_position(float speed_mps, float mag_watts, target_power_e* p_target);

/**@brief	Calculates magnet position for a given speed, watt target, and drum temp rise. */
uint16_t magnet_position_thermal(float speed_mps, float mag_watts, float drum_delta_t, target_power_e* p_target);

/**@brief	Closed-loop PM-assisted incremental magnet position adjustment. */
uint16_t magnet_position_adjust(float pm_watts, float target_watts, float speed_mps,
                                uint16_t current_x, float drum_delta_t, float accel_mps2,
                                target_power_e* p_target);

/**@brief	Encodes ANT+ manufacturer page 0xF5 (magnet calibration readback). */
void magnet_encode_page_f5(const mag_calibration_factors_t* p_factors,
                           float drum_delta_t,
                           uint8_t out_page[8]);

/**@brief	Fills ANT+ page 0xF5 from the active magnet calibration and drum temperature. */
void magnet_fill_page_f5(uint8_t out_page[8]);

#endif /* MAGNET_H_ */
