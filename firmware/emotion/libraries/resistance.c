/*
*******************************************************************************
* 
* By Jason De Lorme <jason@insideride.com>
* Inside Ride Technologies, LLC
*
* This module is responsible for interacting with the e*Motion servo to control
* magnetic resistance on the flywheel.  
*
********************************************************************************/

#include <stdint.h>
#include <stdbool.h>
#include <string.h>
#include <float.h>
#include <math.h>
#include "irt_peripheral.h"
#include "app_error.h"
#include "app_timer.h"
#include "magnet.h"
#include "resistance.h"
#include "nrf_pwm.h"
#include "speed.h"
#include "ant_bike_power.h"
#include "power.h"
#include "simulation.h"
#include "erg_diag.h"
#include "debug.h"

#define MIN_THRESHOLD_MOVE		2		// Minimum threshold for a servo move (in servo positions)

#define PM_OFFSET_GAIN				0.5f
#define MAX_PM_UPDATE_ACCEL_MPS2	0.6f
#define MIN_PM_AVG_SPAN_S			1.0f
#define MIN_PM_UPDATE_WATTS			20.0f
#define PM_OFFSET_CLAMP_WATTS		200.0f

typedef struct {
	float magoff_watts;
	bool  pm_valid;
	bool  offset_updated;
	bool  accel_reject;
	bool  pm_speed_low;
	float avg_pm;
	float pm_speed;
	float accel;
	float base;
} pm_feedback_t;

typedef struct {
	uint8_t erg_path;
	bool    deadband_hold;
	float   diag_speed_mps;
} erg_adjust_outcome_t;

/**@brief Debug logging for resistance control module.
 */
#ifdef ENABLE_DEBUG_LOG
#define RC_LOG debug_log
#else
#define RC_LOG(...)
#endif // ENABLE_DEBUG_LOG

/**@brief	Determines if the move is above the threshold for a servo move.
 */
#define ABOVE_TRESHOLD(MOVE_POS, CURRENT_POS)										\
		(((int32_t)(MOVE_POS) - (int32_t)(CURRENT_POS)) > MIN_THRESHOLD_MOVE || 	\
				((int32_t)(CURRENT_POS) - (int32_t)(MOVE_POS)) > MIN_THRESHOLD_MOVE)

// MACRO for getting to the array.
#define RESISTANCE_LEVEL 	mp_user_profile->servo_positions.positions

/**@brief  Timeout for adjusting resistance when in erg/sim mode.
 */
#define ADJUSTMENT_INTERVAL		APP_TIMER_TICKS(mp_user_profile->power_adjust_seconds * 1000, APP_TIMER_PRESCALER) // Defaults to 5 seconds.
static app_timer_id_t			m_adjust_timer_id;						  // Timer used to invoke resistance adjustments in erg/sim mode.

static user_profile_t* 			mp_user_profile;
static irt_context_t*			mp_current_state;
static irt_resistance_state_t	m_resistance_state;
static float					m_pm_offset_watts = 0.0f;
static bool						m_servo_ramping   = false;
static uint16_t					m_pm_ref_servo_pos = MAGNET_POSITION_OFF;
static bool						m_adjust_timer_running = false;
static struct {
	bool     active;
	uint16_t saved_servo_pos;
} m_pause_state;
static erg_standing_gate_t		m_standing_gate;
static erg_diag_snapshot_t		m_diag_snapshot;
static void resistance_adjust_internal(bool allow_pm_update, bool restart_timer);
static void resistance_adjust(bool allow_pm_update);
static void adjust_to_target(resistance_mode_t mode, float speed_mps, const pm_feedback_t* p_fb, erg_adjust_outcome_t* p_out);
static pm_feedback_t calc_avg_magoff_watts(uint8_t seconds, float speed_mps, bool allow_pm_update);

/**@brief Function for adjusting resistance on timer timeout.
 *
 * @details This function will be called each timer expiration.  
 *
 * @param[in]   p_context   Pointer used for passing some arbitrary information (context) from the
 *                          app_start_timer() call to the timeout handler.
 */
static void adjustment_timeout_handler(void * p_context)
{
	(void)p_context;
	m_adjust_timer_running = false;
	resistance_adjust_internal(true, true);
}

static bool should_reset_power_avg(uint16_t servo_pos, uint16_t ref_servo_pos)
{
	const int16_t AVG_RESET_SERVO_THRESHOLD = 12;
	int16_t change = (int16_t)servo_pos - (int16_t)ref_servo_pos;
	if (change < 0)
	{
		change = -change;
	}
	return change > AVG_RESET_SERVO_THRESHOLD;
}

static inline bool adjustment_timer_in_use()
{
	return ( ADJUSTMENT_INTERVAL > 0 && 
		(m_resistance_state.mode == RESISTANCE_SET_ERG || 
			m_resistance_state.mode == RESISTANCE_SET_SIM) );
}

/**@brief	Initializes the resistance module which controls the servo.
 *
 */
irt_resistance_state_t* resistance_init(uint32_t servo_pin_number, 
	user_profile_t* p_user_profile, irt_context_t* p_current_state)
{
	mp_user_profile = p_user_profile;
	mp_current_state = p_current_state;

	memset(&m_resistance_state, 0, sizeof(m_resistance_state));
	m_pm_offset_watts = 0.0f;
	m_servo_ramping   = false;
	m_pm_ref_servo_pos = MAGNET_POSITION_OFF;
	m_adjust_timer_running = false;
	memset(&m_pause_state, 0, sizeof(m_pause_state));
	erg_standing_gate_reset(&m_standing_gate);
	erg_diag_snapshot_init(&m_diag_snapshot, MAGNET_POSITION_OFF);

	 /*	fCrr is the coefficient of rolling resistance (unitless). Default value is 0.004.
	 *
	 *	fC is equal to A*Cw*Rho where A is effective frontal area (m^2); Cw is drag
	 *	coefficent (unitless); and Rho is the air density (kg/m^3). The default value
	 *	for A*Cw*Rho is 0.60.
	 */
	m_resistance_state.crr = DEFAULT_CRR;
	m_resistance_state.c = SIM_C;
    m_resistance_state.drafting_factor = SIM_DRAFTING_FACTOR;

	// Initialize pulse-width-modulation.
	pwm_init(servo_pin_number);

    // Timer set to interval to re-adjust in erg/sim mode based.
    // Created before resistance_level_set(0) so m_adjust_timer_id is always valid.
    uint32_t err_code = app_timer_create(&m_adjust_timer_id,
                                APP_TIMER_MODE_SINGLE_SHOT,
                                adjustment_timeout_handler);
	APP_ERROR_CHECK(err_code);

	// Always start off with resistance at level 0.
	resistance_level_set(0);

	// Return the state object.
	return &m_resistance_state;
}

static uint16_t clamp_user_servo_pos(int32_t user_pos)
{
	if (user_pos < 0)
	{
		return 0u;
	}
	if (user_pos > (int32_t)MAGNET_POSITION_OFF)
	{
		return MAGNET_POSITION_OFF;
	}
	return (uint16_t)user_pos;
}

/**@brief		Gets the current user friendly magnet position, 
 * 				integrating any servo offset.
 */
uint16_t resistance_servo_position()
{
	uint16_t raw_servo_position = pwm_get_servo_position();
	if (raw_servo_position > 0 && raw_servo_position != MAGNET_POSITION_OFF)
	{
		return clamp_user_servo_pos(
			(int32_t)raw_servo_position - (int32_t)mp_user_profile->servo_offset);
	}
	return MAGNET_POSITION_OFF;
}

/**@brief		Gets the current target user friendly magnet position,
 * 				integrating any servo offset.
 */
uint16_t resistance_target_position(void)
{
	uint16_t raw_target_position = pwm_get_target_position();
	if (raw_target_position > 0 && raw_target_position != MAGNET_POSITION_OFF)
	{
		return clamp_user_servo_pos(
			(int32_t)raw_target_position - (int32_t)mp_user_profile->servo_offset);
	}
	return MAGNET_POSITION_OFF;
}
	
/**@brief		Gets the current resistance state object.
 *
 */
irt_resistance_state_t* resistance_state_get(void)
{
	// TODO: Should this return an immutable object to enforce all state changes
	// happen in this module? 
	return &m_resistance_state;
}

/**@brief	Determines if there is a move and move accordingly.
 *
 */
void resistance_position_set(uint16_t servo_pos, uint8_t smooth_steps)
{
	uint32_t err_code;
	// Actual servo position after calibration.
	uint16_t actual_servo_pos;
	uint16_t current_servo_pos = resistance_servo_position();
	uint16_t target_servo_pos  = resistance_target_position();

	/*
	 * NOTE: SERVO OFFSET LOGIC
	 *
	 * Only record offset position internally, don't expose beyond the module
	 * as certain servo positions have bearing on position.
	 *
	 * Goal is to use the range 2,000 - 1,000 as per servo specs.  Instead of
	 * the original 2,107 - 699 range which our power curve testing was done against.
	 *
	 * Factory Baseline is where Jennifer's jig is set.  This used to be "position 2" or 1150.
	 * Initial power curve testing was based on a servo that would consider position 2 as 1100
	 * (had -50 offset).
	 *
	 * Adjusted offset for the 2,000 - 1,000 range is -301, but since testing was done at -50,
	 * the new baseline offset is 351 for a servo that is factory calibrated to 1,451.
	*/
	if (servo_pos == MAGNET_POSITION_OFF)
	{
		// Keep MAGNET_POSITION_OFF (2000) pinned as physical park regardless of servo_offset.
		actual_servo_pos = MAGNET_POSITION_OFF;
	}
	else
	{
		int32_t offset = (int32_t)mp_user_profile->servo_offset;
		int32_t actual = (int32_t)servo_pos + offset;

		if (servo_pos != MAGNET_POSITION_MIN_RESISTANCE &&
			actual > (int32_t)MAGNET_POSITION_OFF)
		{
			// Don't go beyond max magnet position, even after adjusting for servo offset.
			servo_pos = MAGNET_POSITION_OFF;
			actual_servo_pos = MAGNET_POSITION_OFF;
		}
		else
		{
			uint16_t max_res_pos = magnet_max_resistance_pos();
			if (servo_pos < max_res_pos)
			{
				// Adjust to the maximum resistance position.
				servo_pos = max_res_pos;
			}

			// Adjust to the actual position based on servo offset and clamp to hardware PWM limits.
			actual = (int32_t)servo_pos + offset;
			if (actual < (int32_t)PWM_PULSE_MIN)
			{
				actual = (int32_t)PWM_PULSE_MIN;
				servo_pos = clamp_user_servo_pos(actual - offset);
			}
			else if (actual > (int32_t)PWM_PULSE_MAX)
			{
				actual = (int32_t)PWM_PULSE_MAX;
				servo_pos = clamp_user_servo_pos(actual - offset);
			}

			actual_servo_pos = (uint16_t)actual;
		}
	}

	// Check if we actually need to move (compare against commanded target so
	// mid-ramp retargets aren't suppressed and converging ramps aren't churned).
	bool servo_uninitialized = (pwm_get_servo_position() == 0u);
	if ( servo_uninitialized ||
		((target_servo_pos != servo_pos) && ABOVE_TRESHOLD(servo_pos, target_servo_pos)) )
	{
		// Don't smooth on first servo move after boot or when reducing resistance in erg mode.
		if (servo_uninitialized ||
			(m_resistance_state.mode == RESISTANCE_SET_ERG && servo_pos > current_servo_pos))
		{
			smooth_steps = 0;
		}

		// Issue a command to move the servo.
		err_code = pwm_set_servo(actual_servo_pos, smooth_steps);
		APP_ERROR_CHECK(err_code);

		if (servo_uninitialized)
		{
			m_pm_ref_servo_pos = servo_pos;
		}
		else if (should_reset_power_avg(servo_pos, m_pm_ref_servo_pos))
		{
			m_servo_ramping = true;
		}

		RC_LOG("[RC]:SET_SERVO %i\r\n", actual_servo_pos);
	}
}

/**@brief		Validates the values of positions are in range.
 *
 */
bool resistance_positions_validate(servo_positions_t* positions)
{
	uint8_t index = 0;

	if (positions->count > MAX_RESISTANCE_LEVEL_COUNT)
	{
		RC_LOG("[RC] resistance_positions_validate too many: %i\r\n", positions->count);
		return false;
	}

	do
	{
		// If it's the home position 2,000 it's valid.
		if (positions->positions[index] == MAGNET_POSITION_OFF)
			continue;

		if (positions->positions[index] > MAGNET_POSITION_OFF ||
				positions->positions[index] < MAGNET_POSITION_MAX_RESISTANCE)
		{
			RC_LOG("[RC] resistance_positions_validate Servo position value invalid: %i\r\n",
					positions->positions[index]);
			return false;
		}
	} while (++index < positions->count);

	return true;
}

/**@brief		Sets to a standard resistance level (0-9).
 *
 */
void resistance_level_set(uint8_t level)
{
	RC_LOG("[RC] resistance_level_set: %i, max: %i\r\n",
			level, RESISTANCE_LEVELS);

	// Ensures the resistance to a standard 0-9 level.
	if (level >= RESISTANCE_LEVELS)
	{
		// Set to the highest level.
		level = RESISTANCE_LEVELS - 1;
	}
	
	app_timer_stop(m_adjust_timer_id);
	m_adjust_timer_running = false;
	m_pause_state.active = false;
	m_resistance_state.mode = RESISTANCE_SET_STANDARD;
	m_resistance_state.level = level;
	resistance_position_set(RESISTANCE_LEVEL[level], 0);
}

/**@brief		Gets the levels of standard resistance available.
  */
uint8_t resistance_level_count()
{
	return mp_user_profile->servo_positions.count;
}

/**@brief		Gets the percentage of total resistance at a given servo position.
 * @returns		Percentage of maximum resistance (Units: 0.5%, Range: 0-100%).
 */
uint8_t resistance_pct_get(uint16_t position)
{
	uint16_t max_res_pos = magnet_max_resistance_pos();
	if (position >= MAGNET_POSITION_MIN_RESISTANCE)
	{
		return 0u;
	}
	if (position <= max_res_pos)
	{
		return 200u;
	}

	// Subtract position from min position, divide by full range,
	// multiply by 200 to remove the decimal and represent units of 0.5%.
	float resistance_pct = 200.0f * (
		(float)(MAGNET_POSITION_MIN_RESISTANCE - position) /
		(float)(MAGNET_POSITION_MIN_RESISTANCE - max_res_pos));

	return (uint8_t)resistance_pct;
}

void resistance_pct_set(float percent)
{
	/*
	Puts the trainer in Resistance Mode.

	Resistance Mode will directly control the strength of the brake and will stay
	constant regardless of the rider's speed. This mode is similar to a spin bike
	where the user can increase or decrease the difficulty of their workout.
	Parameters:
	fpScale a float from 0.0 to 1.0 that represents the percentage the brake is
	turned on (0.0 = brake turned off; 0.256 = 25.6% of brake; 1.0 = 100% brake force).
	*/
	uint16_t position;
	uint16_t max_res_pos = magnet_max_resistance_pos();
	app_timer_stop(m_adjust_timer_id);
	m_adjust_timer_running = false;
	m_resistance_state.mode = RESISTANCE_SET_PERCENT;

	if (!(percent > 0.0f))
	{
		position = MAGNET_POSITION_OFF;
	}
	else if (percent >= 1.0f)
	{
		position = max_res_pos;
	}
	else
	{
		// Calculate the difference between easiest and hardest positions.
		position = (uint16_t) (  MAGNET_POSITION_MIN_RESISTANCE -
				( (MAGNET_POSITION_MIN_RESISTANCE - max_res_pos) *
						percent )  );
	}

    RC_LOG("[RC] resistance_pct_set pos: %u\r\n", position);
	resistance_position_set(position, 0);
}

/**@brief		Gets magnet position resistance to simulate desired erg watts.
 * @returns 	Servo position.
 */
static uint16_t resistance_erg_position(float speed_mps, float magoff_watts)
{
	float mag_watts = (float)m_resistance_state.erg_watts - magoff_watts;
	return magnet_position(speed_mps, mag_watts, &m_resistance_state.power_limit);
}

/**@brief	Get the position of the servo based on simulation mode forces.
 * @note 	Sim Mode is used to simulate real world riding situations. This mode 
 *				will adjust the brake resistance based on the effects of gravity, 
 *				rolling resistance, and wind resistance. In order to create an accurate 
 *				simulation of real world conditions the following variables must be set: 
 *				rider & bike weight, coefficient of rolling resistance, coefficient of 
 *				wind resistance, wind speed, wheel circumference, and grade. 
 *				If these variables are not set, they will default to an "average" value.
 */
static uint16_t resistance_sim_position(float speed_mps, float magoff_watts)
{
	float total_watts = simulation_watts(speed_mps, mp_user_profile->total_weight_kg, 
		&m_resistance_state);
	// remove the existing watts we have.
	float mag_watts = total_watts - magoff_watts; 
	// No support for negative force.
	if (mag_watts < 0.0f)
		mag_watts = 0.0f;

	// Get the servo to the required position.
	return magnet_position(speed_mps, mag_watts, &m_resistance_state.power_limit);
}

static pm_feedback_t calc_avg_magoff_watts(uint8_t seconds, float speed_mps, bool allow_pm_update)
{
	pm_feedback_t fb;
	memset(&fb, 0, sizeof(fb));
	fb.pm_valid = false;

	if (!mp_current_state->power_meter_paired)
	{
		m_pm_offset_watts = 0.0f;
		fb.base = power_magoff(speed_mps);
		fb.magoff_watts = fb.base;
		return fb;
	}

	if (allow_pm_update && !m_servo_ramping && !pwm_is_moving())
	{
		uint8_t avg_sec = (seconds > 0u) ? seconds : DEFAULT_POWER_AVERAGE_SECONDS;
		ant_bp_avg_result_t pm_avg;
		if (ant_bp_avg_power_window(avg_sec, &pm_avg) && pm_avg.span_s >= MIN_PM_AVG_SPAN_S)
		{
			float pm_speed = 0.0f;
			float accel = 0.0f;
			if (speed_window_stats(pm_avg.span_s, pm_avg.age_s, &pm_speed, &accel))
			{
				float min_speed = (float)mp_user_profile->min_adjust_speed_mps / 10.0f;
				float abs_accel = fabsf(accel);
				float avg_pm = pm_avg.avg_watts;

				if (pm_speed < min_speed)
				{
					fb.pm_speed_low = true;
				}
				if (abs_accel > MAX_PM_UPDATE_ACCEL_MPS2)
				{
					fb.accel_reject = true;
				}

				if (pm_speed >= min_speed && avg_pm >= MIN_PM_UPDATE_WATTS && abs_accel <= MAX_PM_UPDATE_ACCEL_MPS2)
				{
					float base = power_magoff(pm_speed);
					float steady_pm = avg_pm - (ROLLER_INERTIA_KG * pm_speed * accel);
					float model_watts = base + m_pm_offset_watts + magnet_watts(pm_speed, resistance_servo_position());
					float pm_err = steady_pm - model_watts;

					/* Phase 19D-Fast observe-only mode: report standing gate on 0xF7 bit4
					 * without altering m_pm_offset_watts control behavior vs v2.9.6. */
					if (fabsf(pm_err) > MAG_ADJUST_DEADBAND_WATTS)
					{
						m_pm_offset_watts += PM_OFFSET_GAIN * pm_err;
						fb.offset_updated = true;
					}

					if (m_pm_offset_watts > PM_OFFSET_CLAMP_WATTS)
					{
						m_pm_offset_watts = PM_OFFSET_CLAMP_WATTS;
					}
					else if (m_pm_offset_watts < -PM_OFFSET_CLAMP_WATTS)
					{
						m_pm_offset_watts = -PM_OFFSET_CLAMP_WATTS;
					}

					if (base + m_pm_offset_watts < 0.0f)
					{
						m_pm_offset_watts = -base;
					}

					m_pm_ref_servo_pos = resistance_servo_position();

					fb.pm_valid = true;
					fb.avg_pm   = avg_pm;
					fb.pm_speed = pm_speed;
					fb.accel    = accel;
					fb.base     = base;
				}
			}
		}
	}

	float magoff = power_magoff(speed_mps) + m_pm_offset_watts;
	fb.magoff_watts = (magoff < 0.0f) ? 0.0f : magoff;
	return fb;
}

static void adjust_to_target(resistance_mode_t mode, float speed_mps, const pm_feedback_t* p_fb, erg_adjust_outcome_t* p_out)
{
	uint16_t servo_pos = 0;
	uint8_t smoothing_steps = 0;

	p_out->erg_path       = ERG_DIAG_PATH_MODEL_FF;
	p_out->deadband_hold  = false;
	p_out->diag_speed_mps = speed_mps;

	if (speed_mps < ((float)mp_user_profile->min_adjust_speed_mps / 10.0f))
	{
		m_resistance_state.power_limit = TARGET_SPEED_TOO_LOW;
		// Move magnet to the min position, as it will be tough for rider to overcome
		// magnet force from a slow speed.
		resistance_position_set(MAGNET_POSITION_MIN_RESISTANCE, 0);
		return;
	}

	bool use_pm_adjust = p_fb->pm_valid &&
		(fabsf(m_pm_offset_watts) < PM_OFFSET_CLAMP_WATTS) &&
		((p_fb->base + m_pm_offset_watts) > 0.0f);

	if (mode == RESISTANCE_SET_ERG)
	{
		target_power_e prev_limit = m_resistance_state.power_limit;

		if (m_resistance_state.adjust_pct > 0u)
		{
			m_resistance_state.erg_watts = (int16_t)(((float)m_resistance_state.unadjusted_erg_watts *
				((float)m_resistance_state.adjust_pct / 100.0f)) + 0.5f);
		}

		if (use_pm_adjust)
		{
			float erg_target = (float)m_resistance_state.erg_watts;
			float steady_pm  = p_fb->avg_pm - (ROLLER_INERTIA_KG * p_fb->pm_speed * p_fb->accel);
			bool  in_deadband = (p_fb->pm_speed > 0.0f) &&
			                    (fabsf(erg_target - steady_pm) <= MAG_ADJUST_DEADBAND_WATTS);

			p_out->deadband_hold  = in_deadband;
			p_out->erg_path       = in_deadband ? ERG_DIAG_PATH_DEADBAND_HOLD : ERG_DIAG_PATH_PM;
			p_out->diag_speed_mps = p_fb->pm_speed;

			servo_pos = magnet_position_adjust(p_fb->avg_pm,
				erg_target,
				p_fb->pm_speed,
				resistance_servo_position(),
				magnet_get_drum_delta_t(),
				p_fb->accel,
				&m_resistance_state.power_limit);
		}
		else
		{
			servo_pos = resistance_erg_position(speed_mps, p_fb->magoff_watts);
		}

		// If recovering from a speed too low event, smooth into the position.
		if (prev_limit == TARGET_SPEED_TOO_LOW)
			smoothing_steps = DEFAULT_SMOOTHING_STEPS;
		else
			smoothing_steps = mp_user_profile->servo_smoothing_steps;
	}
	else if (mode == RESISTANCE_SET_SIM)
	{
		if (use_pm_adjust)
		{
			float sim_target = simulation_watts(p_fb->pm_speed,
				mp_user_profile->total_weight_kg,
				&m_resistance_state);
			float steady_pm  = p_fb->avg_pm - (ROLLER_INERTIA_KG * p_fb->pm_speed * p_fb->accel);
			bool  in_deadband = (p_fb->pm_speed > 0.0f) &&
			                    (fabsf(sim_target - steady_pm) <= MAG_ADJUST_DEADBAND_WATTS);

			p_out->deadband_hold  = in_deadband;
			p_out->erg_path       = in_deadband ? ERG_DIAG_PATH_DEADBAND_HOLD : ERG_DIAG_PATH_PM;
			p_out->diag_speed_mps = p_fb->pm_speed;

			servo_pos = magnet_position_adjust(p_fb->avg_pm,
				sim_target,
				p_fb->pm_speed,
				resistance_servo_position(),
				magnet_get_drum_delta_t(),
				p_fb->accel,
				&m_resistance_state.power_limit);
		}
		else
		{
			servo_pos = resistance_sim_position(speed_mps, p_fb->magoff_watts);
		}
		smoothing_steps = mp_user_profile->servo_smoothing_steps;
	}
	else
	{
		RC_LOG("[RC] resistance_adjust: WARNING called with invalid resistance mode.\r\n");
		return;
	}

	// Move the servo, with smoothing only if in sim mode or recovering from low speed.
	resistance_position_set(servo_pos, smoothing_steps);
}

static __attribute__((noinline)) void record_diag_snapshot(float    model_steady_watts,
                                                           float    avg_pm_watts,
                                                           bool     pm_valid,
                                                           uint8_t  gate_flags,
                                                           float    diag_speed_mps,
                                                           uint8_t  erg_path,
                                                           bool     standing_freeze)
{
	m_diag_snapshot.model_steady_watts  = erg_diag_quantize_watts_i16(model_steady_watts);
	m_diag_snapshot.avg_pm_watts        = erg_diag_quantize_pm_u16(avg_pm_watts, pm_valid);
	m_diag_snapshot.pm_offset_2w        = erg_diag_quantize_offset_2w(m_pm_offset_watts);
	m_diag_snapshot.gate_flags          = gate_flags;
	m_diag_snapshot.target_servo_pos    = resistance_target_position();
	m_diag_snapshot.drum_delta_t_half_c = erg_diag_quantize_delta_t_half_c(magnet_get_drum_delta_t());
	m_diag_snapshot.adjust_speed_mmps   = erg_diag_quantize_speed_mmps(diag_speed_mps);
	m_diag_snapshot.path_limit_flags    = erg_diag_pack_path_limit_flags(
		erg_path, (uint8_t)m_resistance_state.power_limit, standing_freeze);
	m_diag_snapshot.adjust_seq++;

	__asm__ volatile("" ::: "memory");
	m_diag_snapshot.dirty = true;
	__asm__ volatile("" ::: "memory");
}

/**@brief		Adjusts dynamic magnetic resistance control based on current
 * 				speed and watts, for erg/sim mode.
 *
 */
static void resistance_adjust_internal(bool allow_pm_update, bool restart_timer)
{
	uint8_t avg_sec = (mp_user_profile->power_average_seconds > 0u)
		? mp_user_profile->power_average_seconds
		: DEFAULT_POWER_AVERAGE_SECONDS;
	float speed_mps = speed_average_mps(avg_sec);
	float min_speed = (float)mp_user_profile->min_adjust_speed_mps / 10.0f;
	bool  servo_moving = m_servo_ramping || pwm_is_moving();
	uint16_t servo_before = resistance_servo_position();
	bool  standing_freeze = erg_standing_gate_is_active(&m_standing_gate);

	// Skip actual adjustment if we're paused.
	if (mp_current_state->fe_state == FE_FINISHED_PAUSED || m_pause_state.active)
	{
		if (m_adjust_timer_running)
		{
			app_timer_stop(m_adjust_timer_id);
			m_adjust_timer_running = false;
		}
		if (!m_pause_state.active && speed_mps < 1.0f)
		{
			RC_LOG("[RC] Device is slowing to a stop, turning off erg resistance.\r\n");
			// turn off resistance if device is coming to a stop.
			resistance_position_set(MAGNET_POSITION_MIN_RESISTANCE, 0);
		}

		uint8_t gate_flags = 0u;
		if (mp_current_state->power_meter_paired)               gate_flags |= ERG_DIAG_GATE_PM_PAIRED;
		if (servo_moving)                                       gate_flags |= ERG_DIAG_GATE_SERVO_MOVING;
		if (speed_mps < min_speed)                              gate_flags |= ERG_DIAG_GATE_SPEED_LOW;
		if (m_resistance_state.power_limit != TARGET_AT_POWER)  gate_flags |= ERG_DIAG_GATE_POWER_LIMITED;

		float model_steady = power_magoff(speed_mps) + m_pm_offset_watts +
			magnet_watts(speed_mps, servo_before);
		record_diag_snapshot(model_steady, 0.0f, false, gate_flags,
			speed_mps, ERG_DIAG_PATH_PAUSED, standing_freeze);
		return;
	}

	if (restart_timer)
	{
		// Stop the timer if we were in erg/sim mode, regardless of whether
		// adjustment interval is 0 or not, it will not error if timer was
		// never started.  This guarantees that timer will stop even if user
		// changed the adjust timeout to 0 after a timer already started (possible case).
		app_timer_stop(m_adjust_timer_id);
		m_adjust_timer_running = false;
	}

	pm_feedback_t pm_fb = calc_avg_magoff_watts(avg_sec, speed_mps, allow_pm_update);
	erg_adjust_outcome_t outcome;
	adjust_to_target(m_resistance_state.mode, speed_mps, &pm_fb, &outcome);

	uint8_t gate_flags = 0u;
	if (mp_current_state->power_meter_paired)                   gate_flags |= ERG_DIAG_GATE_PM_PAIRED;
	if (pm_fb.pm_valid)                                         gate_flags |= ERG_DIAG_GATE_PM_VALID;
	if (pm_fb.offset_updated)                                   gate_flags |= ERG_DIAG_GATE_OFFSET_UPDATED;
	if (servo_moving)                                           gate_flags |= ERG_DIAG_GATE_SERVO_MOVING;
	if (pm_fb.accel_reject)                                     gate_flags |= ERG_DIAG_GATE_ACCEL_REJECT;
	if (pm_fb.pm_speed_low || (speed_mps < min_speed))          gate_flags |= ERG_DIAG_GATE_SPEED_LOW;
	if (outcome.deadband_hold)                                  gate_flags |= ERG_DIAG_GATE_DEADBAND_HOLD;
	if (m_resistance_state.power_limit != TARGET_AT_POWER)      gate_flags |= ERG_DIAG_GATE_POWER_LIMITED;

	float model_steady = power_magoff(outcome.diag_speed_mps) + m_pm_offset_watts +
		magnet_watts(outcome.diag_speed_mps, servo_before);
	record_diag_snapshot(model_steady, pm_fb.avg_pm, pm_fb.pm_valid, gate_flags,
		outcome.diag_speed_mps, outcome.erg_path, standing_freeze);

	if (restart_timer)
	{
		if (adjustment_timer_in_use())
		{
			// Start the timer for next resistance adjustment.
			APP_ERROR_CHECK(app_timer_start(m_adjust_timer_id, ADJUSTMENT_INTERVAL, NULL));
			m_adjust_timer_running = true;
		}
	}
	else
	{
		if (adjustment_timer_in_use() && !m_adjust_timer_running)
		{
			APP_ERROR_CHECK(app_timer_start(m_adjust_timer_id, ADJUSTMENT_INTERVAL, NULL));
			m_adjust_timer_running = true;
		}
		else if (!adjustment_timer_in_use() && m_adjust_timer_running)
		{
			app_timer_stop(m_adjust_timer_id);
			m_adjust_timer_running = false;
		}
	}
}

void resistance_on_speed_sample(float speed_mps, float dt_s)
{
	float min_speed = (mp_user_profile != NULL)
		? ((float)mp_user_profile->min_adjust_speed_mps / 10.0f)
		: 0.0f;
	(void)erg_standing_gate_update(&m_standing_gate, speed_mps, dt_s, min_speed);
}

bool resistance_standing_freeze_is_active(void)
{
	return erg_standing_gate_is_active(&m_standing_gate);
}

void resistance_fill_page_f6(uint8_t out_page[8])
{
	erg_diag_encode_f6_from_snapshot(&m_diag_snapshot, out_page);
}

void resistance_fill_page_f7(uint8_t out_page[8])
{
	erg_diag_encode_f7_from_snapshot(&m_diag_snapshot, out_page);
}

bool resistance_diag_consume_dirty(void)
{
	if (!m_diag_snapshot.dirty)
	{
		return false;
	}
	m_diag_snapshot.dirty = false;
	__asm__ volatile("" ::: "memory");
	return true;
}

static void resistance_adjust(bool allow_pm_update)
{
	resistance_adjust_internal(allow_pm_update, true);
}

void resistance_poll(void)
{
	if (m_servo_ramping && !pwm_is_moving())
	{
		m_servo_ramping = false;
		m_pm_ref_servo_pos = resistance_servo_position();
		RC_LOG("[RC] resetting bp avg after ramp\r\n");
		ant_bp_avg_power_reset();
	}
}

void resistance_calibration_hold(uint16_t servo_pos)
{
	app_timer_stop(m_adjust_timer_id);
	m_adjust_timer_running = false;
	m_pause_state.active = false;
	m_resistance_state.mode = RESISTANCE_SET_STANDARD;
	m_resistance_state.level = 0u;
	resistance_position_set(servo_pos, 0u);
	m_servo_ramping = false;
	m_pm_ref_servo_pos = resistance_target_position();
}

/**@brief		Sets erg mode with a watt target.  If 0, resumes last setting.
 * 				If no last setting, uses configured default.
 *
 */
void resistance_erg_set(uint16_t watts)
{
	// If watts == 0, use the last setting.
	if (watts == 0)
	{
		if (m_resistance_state.unadjusted_erg_watts == 0)
		{
			// If last setting is 0, use the default.
			watts = DEFAULT_ERG_WATTS;
		}
		else
		{
			watts = m_resistance_state.unadjusted_erg_watts;
		}
	}

	if (m_resistance_state.mode != RESISTANCE_SET_ERG ||
		m_resistance_state.erg_watts != watts)
	{
		m_resistance_state.mode = RESISTANCE_SET_ERG;
		m_resistance_state.erg_watts = watts;
		m_resistance_state.unadjusted_erg_watts = watts;
		resistance_adjust(false);
	}
}

/**@brief		Atomically updates all simulation parameters and switches to SIM mode
 *				with an immediate resistance adjustment.
 */
void resistance_sim_set(float wind_mps, float grade, float crr, float cw, float drafting)
{
	if (!(grade >= -2.0f && grade <= 2.0f) ||
	    !(wind_mps >= -50.0f && wind_mps <= 50.0f) ||
	    !(crr >= 0.0f && crr <= 0.1f) ||
	    !(cw >= 0.0f && cw <= 5.0f) ||
	    !(drafting >= 0.0f && drafting <= 1.0f))
	{
		RC_LOG("[RC]:SIM param out of range\r\n");
		return;
	}

	bool entering_sim = (m_resistance_state.mode != RESISTANCE_SET_SIM);
	bool changed = (m_resistance_state.wind_speed_mps  != wind_mps) ||
	               (m_resistance_state.grade           != grade)    ||
	               (m_resistance_state.crr             != crr)      ||
	               (m_resistance_state.c               != cw)       ||
	               (m_resistance_state.drafting_factor != drafting);

	m_resistance_state.wind_speed_mps  = wind_mps;
	m_resistance_state.grade           = grade;
	m_resistance_state.crr             = crr;
	m_resistance_state.c               = cw;
	m_resistance_state.drafting_factor = drafting;
	m_resistance_state.mode            = RESISTANCE_SET_SIM;

	if (entering_sim)
	{
		resistance_adjust_internal(false, true);
	}
	else if (changed)
	{
		resistance_adjust_internal(false, false);
	}
}

/**@brief		Captures pre-pause servo target, stops ERG/SIM adjustment timer, and parks
 *				the servo immediately to MAGNET_POSITION_OFF (2000).
 */
void resistance_pause(void)
{
	if (!m_pause_state.active)
	{
		m_pause_state.saved_servo_pos = resistance_target_position();
		m_pause_state.active = true;
	}
	app_timer_stop(m_adjust_timer_id);
	m_adjust_timer_running = false;
	resistance_position_set(MAGNET_POSITION_OFF, 0);
}

/**@brief		Returns true when an explicit pause snapshot is active.
 */
bool resistance_pause_is_active(void)
{
	return m_pause_state.active;
}

/**@brief		Restores pre-pause resistance mode/position and restarts ERG/SIM adjustment timer.
 */
void resistance_resume(void)
{
	bool     was_paused = m_pause_state.active;
	uint16_t saved_pos  = m_pause_state.saved_servo_pos;
	m_pause_state.active = false;

	if (m_resistance_state.mode == RESISTANCE_SET_ERG ||
	    m_resistance_state.mode == RESISTANCE_SET_SIM)
	{
		resistance_adjust(false);
	}
	else if (was_paused &&
	         (m_resistance_state.mode == RESISTANCE_SET_PERCENT ||
	          m_resistance_state.mode == RESISTANCE_SET_STANDARD))
	{
		resistance_position_set(saved_pos, 0);
	}
}

/**@brief		Adjusts resistance +/- by either a step or % (erg/percent/sim/standard modes).
 * 				If major step for standard, maxes resistance.
 * 				If minor step for standard, turns resistance off.
 *
 */
uint32_t resistance_step(bool increment, bool minor_step)
{
	uint32_t err_code = NRF_ERROR_INVALID_STATE;
	int16_t step;

	switch (m_resistance_state.mode)
	{
		case RESISTANCE_SET_STANDARD:
			// If incrementing, ensure we're not at the top.
			// If decrementing, ensure we're not at the bottom.
			if ( (increment && m_resistance_state.level < (RESISTANCE_LEVELS-1)) ||
					(!increment && m_resistance_state.level > 0) )
			{
				//
				// Increment or decrement by one for minor step, major step is to MIN or MAX.
				//
				if (increment)
				{
					step = minor_step ? (m_resistance_state.level + 1) :
							(RESISTANCE_LEVELS - 1);
				}
				else
				{
					step = minor_step ? (m_resistance_state.level - 1) : 0;
				}

				resistance_level_set((uint8_t)step);
				err_code = NRF_SUCCESS;
			}
			break;

		case RESISTANCE_SET_PERCENT:
		{
			float cur_pct  = (float)resistance_pct_get(resistance_target_position()) / 200.0f;
			float delta    = minor_step ? 0.05f : 0.20f;
			float next_pct = increment ? (cur_pct + delta) : (cur_pct - delta);
			if (next_pct < 0.0f)
			{
				next_pct = 0.0f;
			}
			else if (next_pct > 1.0f)
			{
				next_pct = 1.0f;
			}
			if (next_pct != cur_pct)
			{
				resistance_pct_set(next_pct);
				err_code = NRF_SUCCESS;
			}
			break;
		}

		case RESISTANCE_SET_SIM:
		{
			float delta      = minor_step ? 0.005f : 0.02f;
			float next_grade = increment ? (m_resistance_state.grade + delta)
			                             : (m_resistance_state.grade - delta);
			if (next_grade < -2.0f)
			{
				next_grade = -2.0f;
			}
			else if (next_grade > 2.0f)
			{
				next_grade = 2.0f;
			}
			if (next_grade != m_resistance_state.grade)
			{
				m_resistance_state.grade = next_grade;
				resistance_adjust_internal(false, false);
				err_code = NRF_SUCCESS;
			}
			break;
		}

		case RESISTANCE_SET_ERG:
			// If adjusting in erg mode, we keep this value around for the session.
			if (m_resistance_state.adjust_pct == 0)
			{
				// Set initial value to 100%
				m_resistance_state.adjust_pct = 100;
			}

			if (increment)
			{
				// Adjust by minor or major increment.
				step = (int16_t)m_resistance_state.adjust_pct +
				       (int16_t)(minor_step ? ERG_ADJUST_MINOR : ERG_ADJUST_MAJOR);

				// Clamp cleanly to UINT8_MAX (255).
				if (step > (int16_t)UINT8_MAX)
				{
					step = (int16_t)UINT8_MAX;
				}
				m_resistance_state.adjust_pct = (uint8_t)step;
			}
			else // decrement
			{
				step = (int16_t)m_resistance_state.adjust_pct -
				       (int16_t)(minor_step ? ERG_ADJUST_MINOR : ERG_ADJUST_MAJOR);

				// Never go below the step change of ERG_ADJUST_MAJOR.
				if (step < (int16_t)ERG_ADJUST_MAJOR)
				{
					step = (int16_t)ERG_ADJUST_MAJOR;
				}
				m_resistance_state.adjust_pct = (uint8_t)step;
			}

			RC_LOG("[RC]:resistance_step erg adjust %i\r\n", m_resistance_state.adjust_pct);
			resistance_adjust(false);

			err_code = NRF_SUCCESS;
			break;

		default:
			break;
	}


	return err_code;
}
