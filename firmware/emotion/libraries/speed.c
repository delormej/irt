/*
*******************************************************************************
* 
* (c) Jason De Lorme <jason@insideridetech.com>
* Inside Ride Technologies, LLC
*
********************************************************************************/

#include <stddef.h>
#include <string.h>
#include "nordic_common.h"
#include "speed.h"
#include "speed_event_fifo.h"
#include "raw_stream.h"
#include "irt_peripheral.h"
#include "nrf.h"
#include "nrf_gpiote.h"
#include "nrf_gpio.h"
#include "app_error.h"
#include "app_util.h"
#include "app_gpiote.h"
#include "user_profile.h"
#include "debug.h"

/**@brief Debug logging for speed module.
 */
#ifdef ENABLE_DEBUG_LOG
#define SP_LOG debug_log
#else
#define SP_LOG(...)
#endif // ENABLE_DEBUG_LOG

/*
 * Flywheel is 40cm in circumference, but transfers via belt to the drum (virtual road surface)
 * at ratio of 10cm (pully circumference) : 22.5cm (drum belt slot circumference).
 *
 * Virtual road distance traveled is 11.5cm per revolution of the flywheel.
 * 1 drum rotation = 22.5/10=2.25 flywheel rotations
 *
 * 1 meter of travel is equal to 8.695652174 rotations (1 / 0.115)
 * Flywheel generates 2 ticks per revolution == 1 meter of travel is equal to 17.3913 flywheel ticks.
 */
#define FLYWHEEL_TICK_PER_REV		2u																// # of ticks per flywheel revolution.
#define FLYWHEEL_ROAD_DISTANCE		0.115f															// Virtual road distance traveled in meters per complete flywheel rev.
#define FLYWHEEL_TICK_PER_METER		((1.0f / FLYWHEEL_ROAD_DISTANCE) * (float)FLYWHEEL_TICK_PER_REV)// # of flywheel ticks per meter

#define SPEED_BOXCAR_LEN			6u																// 6 samples @ 4 Hz = 1.5 s (locked fitted_params.json)
#define SPEED_SAMPLE_HZ				4u
#define SPEED_TS_MASK_20BIT			0xFFFFFu														// RTC1 24-bit counter >> 4 wraps at 2^20 = 512 s
#define SPEED_DT_NOMINAL_S			0.25f
#define SPEED_DT_MIN_S				0.10f
#define SPEED_DT_MAX_S				1.00f
#define SPEED_IDLE_STREAK_LIMIT		8u																// 2.0 s of zero ticks @ 4 Hz

static volatile speed_event_t		m_lastSpeedEvent;												// Last flywheel tick event.
static speed_event_t 				m_speed_buffer[SPEED_EVENT_CACHE_SIZE];							// Buffer of speed events.
static event_fifo_t				  	m_speed_fifo;

static app_gpiote_user_id_t 		mp_user_id;
static user_profile_t*				mp_user_profile;

static float						m_v_hist[SPEED_BOXCAR_LEN];
static uint8_t						m_v_hist_idx;
static uint8_t						m_v_hist_count;
static float						m_v_filt_curr;
static float						m_v_filt_prev;
static float						m_last_dt_s = SPEED_DT_NOMINAL_S;
static uint32_t						m_prev_calc_time_2048;
static uint8_t						m_zero_tick_streak;
static uint16_t						m_accum_wheel_period;
static raw_tick_ring_t				m_tick_ring;

/**@brief	Calculates the ratio of flywheel revolutions for 1 wheel revolution.
 */
static float flywheel_to_wheel_revs(void)
{
	return ((((float)mp_user_profile->wheel_size_mm / 1000.0f) / FLYWHEEL_ROAD_DISTANCE)
			* (float)FLYWHEEL_TICK_PER_REV);
}

/**@brief	Invoked each time there is a tick of the flywheel.  This records the last tick
 * 			time and a running count of the number of ticks.
 */
static void on_flywheel_tick(uint32_t event_pins_low_to_high, uint32_t event_pins_high_to_low)
{
	UNUSED_PARAMETER(event_pins_low_to_high);
	UNUSED_PARAMETER(event_pins_high_to_low);

	m_lastSpeedEvent.event_time_2048 = timestamp_get();
	__asm__ volatile("" ::: "memory");
	m_lastSpeedEvent.accum_flywheel_ticks++;

	if (m_tick_ring.enabled)
	{
		raw_tick_ring_push_isr(&m_tick_ring, timestamp_raw_rtc1_get());
	}
}

/**@brief	Configure GPIO input from flywheel revolution pin and create an
 *			event on a channel.
 */
static void revs_init_gpiote(uint32_t pin_flywheel_rev)
{
	uint32_t err_code;

	nrf_gpio_cfg_input(pin_flywheel_rev, NRF_GPIO_PIN_NOPULL);

	err_code = app_gpiote_user_register(&mp_user_id,
		1UL << pin_flywheel_rev,
		1UL << pin_flywheel_rev,
		on_flywheel_tick);
	APP_ERROR_CHECK(err_code);

	err_code = app_gpiote_user_enable(mp_user_id);
	APP_ERROR_CHECK(err_code);
}

/**@brief	Calculates how long it would have taken since the last complete
 *			wheel revolution given current speed (in meters per second).
 *			Returns a value in 1/2048's of a second.
 */
static uint32_t last_wheel_time_calc(float wheel_revs, float avg_wheel_period, uint32_t event_time)
{
	float partial_wheel_rev = wheel_revs - (float)((uint32_t)wheel_revs);
	uint32_t time_to_full_rev_2048 = (uint32_t)((partial_wheel_rev * avg_wheel_period) + 0.5f);

	return (event_time - time_to_full_rev_2048);
}

/**@brief	Calculates average meters per second between two events.
 */
static float speed_calc_mps(speed_event_t first, speed_event_t last)
{
	// Unsigned subtraction with 20-bit mask handles 16-bit tick & 512 s RTC1 rollover exactly.
	uint16_t flywheel_ticks = (uint16_t)(last.accum_flywheel_ticks - first.accum_flywheel_ticks);
	uint32_t event_period = (last.event_time_2048 - first.event_time_2048) & SPEED_TS_MASK_20BIT;

	if (flywheel_ticks == 0u || event_period == 0u)
	{
		return 0.0f;
	}

	float distance_m = (float)flywheel_ticks / FLYWHEEL_TICK_PER_METER;
	return (distance_m / ((float)event_period / 2048.0f));
}

/*****************************************************************************
*
* Public functions, see function descriptions in header.
*
*****************************************************************************/

void speed_init(uint32_t pin_flywheel_rev, user_profile_t* p_profile)
{
	uint32_t now_2048 = timestamp_get();
	speed_event_t initial_event;

	mp_user_profile = p_profile;

	memset(m_v_hist, 0, sizeof(m_v_hist));
	m_v_hist_idx          = 0u;
	m_v_hist_count        = 0u;
	m_v_filt_curr         = 0.0f;
	m_v_filt_prev         = 0.0f;
	m_last_dt_s           = SPEED_DT_NOMINAL_S;
	m_prev_calc_time_2048 = now_2048;
	m_zero_tick_streak    = 0u;
	m_accum_wheel_period  = 0u;

	m_lastSpeedEvent.event_time_2048      = now_2048;
	m_lastSpeedEvent.accum_flywheel_ticks = 0u;
	raw_tick_ring_stop(&m_tick_ring);

	revs_init_gpiote(pin_flywheel_rev);
	m_speed_fifo = speed_event_fifo_init((uint8_t*)m_speed_buffer, sizeof(speed_event_t));

	initial_event.event_time_2048      = now_2048;
	initial_event.accum_flywheel_ticks = 0u;
	speed_event_fifo_put(&m_speed_fifo, (uint8_t*)&initial_event);

	SP_LOG("[SP] Initialized speed.\r\n");
}

float speed_average_mps(uint8_t seconds)
{
	if (m_speed_fifo.count < 2u || seconds == 0u)
	{
		return 0.0f;
	}

	uint16_t events16 = (uint16_t)seconds * SPEED_SAMPLE_HZ;
	uint8_t events = (events16 > (SPEED_EVENT_CACHE_SIZE - 1u))
		? (uint8_t)(SPEED_EVENT_CACHE_SIZE - 1u)
		: (uint8_t)events16;

	speed_event_t* p_oldest  = (speed_event_t*)speed_event_fifo_oldest(&m_speed_fifo, events);
	speed_event_t* p_current = (speed_event_t*)speed_event_fifo_get(&m_speed_fifo);

	return speed_calc_mps(*p_oldest, *p_current);
}

float speed_accel_mps2(uint8_t seconds)
{
	if (m_speed_fifo.count < 3u || seconds == 0u)
	{
		return 0.0f;
	}

	uint8_t avail = (uint8_t)(m_speed_fifo.count - 1u);
	uint16_t events16 = (uint16_t)seconds * SPEED_SAMPLE_HZ;
	uint8_t events = (events16 > (SPEED_EVENT_CACHE_SIZE - 1u))
		? (uint8_t)(SPEED_EVENT_CACHE_SIZE - 1u)
		: (uint8_t)events16;
	if (events > avail)
	{
		events = avail;
	}

	uint8_t half = (uint8_t)(events / 2u);
	if (half == 0u)
	{
		return 0.0f;
	}

	speed_event_t* p_oldest = (speed_event_t*)speed_event_fifo_oldest(&m_speed_fifo, (uint8_t)(half * 2u));
	speed_event_t* p_mid    = (speed_event_t*)speed_event_fifo_oldest(&m_speed_fifo, half);
	speed_event_t* p_curr   = (speed_event_t*)speed_event_fifo_get(&m_speed_fifo);

	uint32_t dt_2048 = (p_curr->event_time_2048 - p_oldest->event_time_2048) & SPEED_TS_MASK_20BIT;
	if (dt_2048 == 0u)
	{
		return 0.0f;
	}

	float v_early = speed_calc_mps(*p_oldest, *p_mid);
	float v_late  = speed_calc_mps(*p_mid, *p_curr);

	return (v_late - v_early) / ((float)dt_2048 / 4096.0f);
}

bool speed_window_stats(float span_s, float age_s, float* p_avg_mps, float* p_accel_mps2)
{
	if (p_avg_mps != NULL)
	{
		*p_avg_mps = 0.0f;
	}
	if (p_accel_mps2 != NULL)
	{
		*p_accel_mps2 = 0.0f;
	}

	if (m_speed_fifo.count < 3u || !(span_s > 0.0f) || !(age_s >= 0.0f))
	{
		return false;
	}

	uint8_t max_ago = (uint8_t)(m_speed_fifo.count - 1u);
	uint8_t max_end_ago = (uint8_t)(max_ago - 2u);
	float end_f = age_s * (float)SPEED_SAMPLE_HZ + 0.5f;
	uint8_t end_ago;
	if (end_f >= (float)max_end_ago)
	{
		end_ago = max_end_ago;
	}
	else
	{
		end_ago = (uint8_t)end_f;
	}

	uint8_t max_span = (uint8_t)(max_ago - end_ago);
	float span_f = span_s * (float)SPEED_SAMPLE_HZ + 0.5f;
	uint8_t span_events;
	if (span_f <= 2.0f)
	{
		span_events = 2u;
	}
	else if (span_f >= (float)max_span)
	{
		span_events = max_span;
	}
	else
	{
		span_events = (uint8_t)span_f;
	}

	speed_event_t* p_end     = (speed_event_t*)speed_event_fifo_oldest(&m_speed_fifo, end_ago);
	speed_event_t* p_start_v = (speed_event_t*)speed_event_fifo_oldest(&m_speed_fifo, (uint8_t)(end_ago + span_events));

	if (p_avg_mps != NULL)
	{
		*p_avg_mps = speed_calc_mps(*p_start_v, *p_end);
	}

	if (p_accel_mps2 != NULL)
	{
		uint8_t half = (uint8_t)(span_events / 2u);
		speed_event_t* p_mid     = (speed_event_t*)speed_event_fifo_oldest(&m_speed_fifo, (uint8_t)(end_ago + half));
		speed_event_t* p_start_a = (speed_event_t*)speed_event_fifo_oldest(&m_speed_fifo, (uint8_t)(end_ago + (2u * half)));

		uint32_t dt_2048 = (p_end->event_time_2048 - p_start_a->event_time_2048) & SPEED_TS_MASK_20BIT;
		if (dt_2048 == 0u)
		{
			*p_accel_mps2 = 0.0f;
		}
		else
		{
			float v_early = speed_calc_mps(*p_start_a, *p_mid);
			float v_late  = speed_calc_mps(*p_mid, *p_end);
			*p_accel_mps2 = (v_late - v_early) / ((float)dt_2048 / 4096.0f);
		}
	}

	return true;
}

void speed_filtered_mps(float* p_v_curr, float* p_v_prev, float* p_dt_s)
{
	if (p_v_curr != NULL)
	{
		*p_v_curr = m_v_filt_curr;
	}
	if (p_v_prev != NULL)
	{
		*p_v_prev = m_v_filt_prev;
	}
	if (p_dt_s != NULL)
	{
		*p_dt_s = m_last_dt_s;
	}
}

float speed_last_dt_s(void)
{
	return m_last_dt_s;
}

bool speed_last_event_get(speed_event_t* p_event)
{
	if (p_event == NULL || m_speed_fifo.count == 0u)
	{
		return false;
	}

	speed_event_t* p_current = (speed_event_t*)speed_event_fifo_get(&m_speed_fifo);
	*p_event = *p_current;
	return true;
}

uint32_t speed_calc(irt_context_t * p_meas)
{
	float fractional_wheel_revs;
	speed_event_t snapshot;
	speed_event_t* p_current;
	speed_event_t* p_previous;
	uint16_t t1, t2;

	// Compute 4 Hz sample interval dt_s from 20-bit masked RTC1 timestamp.
	uint32_t now_2048 = timestamp_get();
	uint32_t sample_dt_2048 = (now_2048 - m_prev_calc_time_2048) & SPEED_TS_MASK_20BIT;
	float dt_s = (float)sample_dt_2048 / 2048.0f;
	if (dt_s < SPEED_DT_MIN_S)
	{
		dt_s = SPEED_DT_MIN_S;
	}
	else if (dt_s > SPEED_DT_MAX_S)
	{
		dt_s = SPEED_DT_MAX_S;
	}
	m_last_dt_s = dt_s;
	m_prev_calc_time_2048 = now_2048;

	// Lock-free snapshot of m_lastSpeedEvent updated by GPIOTE ISR.
	do
	{
		t1 = m_lastSpeedEvent.accum_flywheel_ticks;
		__asm__ volatile("" ::: "memory");
		snapshot.event_time_2048 = m_lastSpeedEvent.event_time_2048;
		__asm__ volatile("" ::: "memory");
		t2 = m_lastSpeedEvent.accum_flywheel_ticks;
	} while (t1 != t2);
	snapshot.accum_flywheel_ticks = t1;

	// Get handle to previous speed event before appending current snapshot.
	p_previous = (speed_event_t*)speed_event_fifo_get(&m_speed_fifo);
	p_current  = (speed_event_t*)speed_event_fifo_put(&m_speed_fifo, (uint8_t*)&snapshot);

	uint16_t d_ticks = (uint16_t)(p_current->accum_flywheel_ticks - p_previous->accum_flywheel_ticks);
	uint32_t d_time_2048 = (p_current->event_time_2048 - p_previous->event_time_2048) & SPEED_TS_MASK_20BIT;

	float v_raw = 0.0f;
	if (d_ticks == 0u || d_time_2048 == 0u)
	{
		v_raw = 0.0f;
		if (m_zero_tick_streak < 255u)
		{
			m_zero_tick_streak++;
		}
	}
	else if (m_zero_tick_streak >= SPEED_IDLE_STREAK_LIMIT)
	{
		// Discard stale >512 s idle timestamp on first active cycle after extended stop.
		v_raw = 0.0f;
		m_zero_tick_streak = 0u;
	}
	else
	{
		m_zero_tick_streak = 0u;
		v_raw = speed_calc_mps(*p_previous, *p_current);
	}

	// Push v_raw into 6-sample (1.5 s @ 4 Hz) causal boxcar filter.
	m_v_hist[m_v_hist_idx] = v_raw;
	m_v_hist_idx = (uint8_t)((m_v_hist_idx + 1u) % SPEED_BOXCAR_LEN);
	if (m_v_hist_count < SPEED_BOXCAR_LEN)
	{
		m_v_hist_count++;
	}

	float v_sum = 0.0f;
	for (uint8_t i = 0u; i < m_v_hist_count; i++)
	{
		v_sum += m_v_hist[i];
	}
	float v_filt_new = v_sum / (float)m_v_hist_count;

	if (m_v_hist_count == 1u)
	{
		// Ensure P_accel == 0.0f on sample #1 after speed_init().
		m_v_filt_curr = v_filt_new;
		m_v_filt_prev = v_filt_new;
	}
	else
	{
		m_v_filt_prev = m_v_filt_curr;
		m_v_filt_curr = v_filt_new;
	}

	p_meas->accum_flywheel_ticks = p_current->accum_flywheel_ticks;
	p_meas->instant_speed_mps    = v_raw;

	if (v_raw > 0.0f && mp_user_profile != NULL && mp_user_profile->wheel_size_mm > 0u)
	{
		fractional_wheel_revs = (float)p_meas->accum_flywheel_ticks / flywheel_to_wheel_revs();
		p_meas->accum_wheel_revs = (uint32_t)fractional_wheel_revs;

		// Average wheel period in 1/2048 s per complete wheel revolution.
		p_meas->wheel_period = (uint16_t)((((float)mp_user_profile->wheel_size_mm / 1000.0f) / v_raw) * 2048.0f);

		m_accum_wheel_period += p_meas->wheel_period;
		p_meas->accum_wheel_period = m_accum_wheel_period;

		p_meas->last_wheel_event_2048 = last_wheel_time_calc(
				fractional_wheel_revs,
				(float)p_meas->wheel_period,
				p_current->event_time_2048);
	}

	return IRT_SUCCESS;
}

uint16_t flywheel_ticks_get(void)
{
	return m_lastSpeedEvent.accum_flywheel_ticks;
}

uint16_t seconds_2048_get(void)
{
	return (uint16_t)m_lastSpeedEvent.event_time_2048;
}

uint8_t speed_distance_get(void)
{
	return (uint8_t)((float)m_lastSpeedEvent.accum_flywheel_ticks / FLYWHEEL_TICK_PER_METER);
}

void speed_tick_stream_start(void)
{
	raw_tick_ring_start(&m_tick_ring);
}

void speed_tick_stream_stop(void)
{
	raw_tick_ring_stop(&m_tick_ring);
}

bool speed_tick_stream_is_enabled(void)
{
	return raw_tick_ring_is_enabled(&m_tick_ring);
}

uint8_t speed_tick_stream_pop_packet(bool      allow_partial,
                                     uint8_t   out_pkt[20],
                                     uint8_t * p_sample_count,
                                     uint8_t * p_ovr_reported)
{
	return raw_tick_ring_pop_packet(&m_tick_ring, allow_partial, out_pkt, p_sample_count, p_ovr_reported);
}

void speed_tick_stream_record_drop(uint8_t dropped_samples, uint8_t prev_ovr)
{
	raw_tick_ring_record_drop(&m_tick_ring, (uint16_t)dropped_samples + (uint16_t)prev_ovr);
}
