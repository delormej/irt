/*
*******************************************************************************
* 
* (c) Inside Ride Technologies, LLC
* By Jason De Lorme <jason@insideridetech.com>
* http://www.insideridetech.com
*
* This module is responsible for interacting with the photo sensor measuring 
* revolutions on the fly wheel and reporting speed/distance based on this.
* 
********************************************************************************/

#ifndef __REVOLUTIONS_H__
#define __REVOLUTIONS_H__

#include <stdbool.h>
#include <stdint.h>
#include "irt_common.h"
#include "user_profile.h"

typedef struct
{
	uint32_t	event_time_2048;											// Event time in 1/2048s (20-bit [0, 0xFFFFF]).
	uint16_t	accum_flywheel_ticks;										// Currently 2 ticks per flywheel rev.
} speed_event_t;


/**@brief 	Initializes the flywheel photo sensor that reports revolutions.
*
*/
void speed_init(uint32_t pin_flywheel_rev, user_profile_t* p_profile);

/**@brief	Calculates a running smoothed average of speed, for a given # of seconds.
 *
 */
float speed_average_mps(uint8_t seconds);

/**@brief	Calculates average acceleration in m/s^2 over the given # of seconds.
 *
 */
float speed_accel_mps2(uint8_t seconds);

/**@brief	Calculates average speed (m/s) and acceleration (m/s^2) over a sub-second
 *			window of width span_s ending age_s seconds ago (matched to PM window).
 */
bool speed_window_stats(float span_s, float age_s, float* p_avg_mps, float* p_accel_mps2);

/**@brief	Exposes current and previous 1.5s (6-sample @ 4Hz) causal boxcar speed (m/s)
 *			and the 4Hz sample dt (seconds, 20-bit masked 1/2048s, clamped to [0.10, 1.00]).
 */
void speed_filtered_mps(float* p_v_curr, float* p_v_prev, float* p_dt_s);

/**@brief	Returns the last 4Hz sample interval dt (seconds, clamped to [0.10, 1.00]).
 */
float speed_last_dt_s(void);

/**@brief	Returns the latest lock-free 4Hz FIFO speed_event_t snapshot
 *			(full 20-bit event_time_2048 and accum_flywheel_ticks).
 */
bool speed_last_event_get(speed_event_t* p_event);

/**@brief	Calculates and records current speed measurement.
 *
 */
uint32_t speed_calc(irt_context_t * p_meas);

/**@brief 	Returns the accumulated count of flywheel ticks (2x revolutions).
 *
 */
uint16_t flywheel_ticks_get(void);

/**@brief 	Returns the last tick event time in 1/2048's of a second.
 *
 */
uint16_t seconds_2048_get(void);

/**@brief 	Returns the distance traveled in meters.  Rolls over at 256m.
 *
 */
uint8_t speed_distance_get(void);

/**@brief	Starts/stops opt-in Phase 19B/20.3 per-tick RTC1 capture stream (0xF8).
 */
void    speed_tick_stream_start(void);
void    speed_tick_stream_stop(void);
bool    speed_tick_stream_is_enabled(void);

/**@brief	Pops up to 8 intervals into a 0xF8 BLE Admin raw packet (4..20 B).
 * @return	Encoded byte length (0 if not ready).
 */
uint8_t speed_tick_stream_pop_packet(bool      allow_partial,
                                     uint8_t   out_pkt[20],
                                     uint8_t * p_sample_count,
                                     uint8_t * p_ovr_reported);

/**@brief	Accounts for ticks dropped by BLE TX backpressure (no APP_ERROR_CHECK).
 */
void    speed_tick_stream_record_drop(uint8_t dropped_samples, uint8_t prev_ovr);

#endif
