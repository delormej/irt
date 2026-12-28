/* Copyright (c) 2014 Inside Ride Technologies, LLC. All Rights Reserved.
 *
 * PWM module for controlling servo.  Servo operates by sending the desired position as a HIGH pulse to a pin
 * timed in microseconds as part of a 20ms cycle.  Each 20ms, the period the pin is high is the target position
 * of the servo.
 *
 * Uses 3 compare registers: 	[0] Pulse Width in us (position of servo in microseconds) on time expiration toggles
 * 									the pin HIGH
 *								[1] Pulse Width * 2, on edge toggles pin LOW
 *								[2] Delta period width of 20ms - (pulse*2), on this expiration clears the timer and
 *									executes code to check if it should continue another cycle.
 *
 *         |<---   Period Width (20ms)  --->|
 *
 *         +--------+                       +--------+
 *         |        |                       |        |
 * --------+        +-----------------------+        +------
 *
 *      -->|        |<-- Pulse Width
*/
#include <stdint.h>
#include <stdbool.h>
#include "nrf_pwm.h"
#include "nrf_sdm.h"
#include "nrf51.h"
#include "nrf_delay.h"
#include "app_util.h"
#include "app_util_platform.h"
#include "app_error.h"
#include "debug.h"

#define PULSE_TRAIN_MAX_COUNT		50		// In reality it should only take 500ms, but we're giving it 1000ms to be safe, which is 20ms * count of 50
#define RETRY_STOP_MAX				20		// # of times we should try to stop before just HARD stopping the timer.

#define PWM_PERIOD_WIDTH_US			20*1000		// 20ms
#define PWM_DURATION_US				500*1000	// 500ms is how long we should pulse for.
#define PWM_TIMER_PRESCALER 		4U 				// Prescaler 4 results in 1 tick == 1 microsecond (μs)

// TODO: move generic define of channels to irt_peripheral and then assignment to specific funciton here.
#define IRT_GPIOTE_CH_TASK_TOGGLE	3
#define IRT_PPI_CH_4				4
#define IRT_PPI_CH_5				5

#define IRT_PPI_CH_SERVO_1			IRT_PPI_CH_4
#define IRT_PPI_CH_SERVO_2			IRT_PPI_CH_5

/**@brief Debug logging for module.
 *
 */
#ifdef ENABLE_DEBUG_LOG
#define PWM_LOG debug_log
#else
#define PWM_LOG(...)
#endif // ENABLE_DEBUG_LOG

static uint32_t m_pwm_pin_output = 0;
static volatile uint8_t m_period_count = 0;
static volatile bool m_is_running = false;
static volatile bool m_stop_requested = false;

// State used to manage smoothing servo moves.
static volatile uint16_t m_last_us;			// Last position moved to.
static volatile uint16_t m_target_us;		// Utlimate target position.
static volatile int16_t m_step_us;			// Amount to step up / down each 20 ms.

// 2x faster to release resistance than increase resistance.
#define STEP_HARDER_FACTOR		-1
#define STEP_EASIER_FACTOR		2

/**@brief	Forces hard timer stop.
 */
static void inline pwm_timer_stop()
{
	// Stop & reset timer
	NRF_TIMER2->TASKS_STOP = 1;
	NRF_TIMER2->TASKS_CLEAR = 1;

	// Disable interrupt.
	sd_nvic_DisableIRQ(TIMER2_IRQn);

	// Clear state flags.
	m_is_running = false;
	m_stop_requested = false;
	m_step_us = 0;

	//PWM_LOG("[PWM] Stopping at count: %i.\r\n", m_period_count);
	m_period_count = 0;
}

//
// Configuring capture compares for the timer. See file header for description.
// In theory, we could set the initial pin value to HIGH and get away with 1 less
// capture and hence free up a PPI channel if needed.
//
static void inline pwm_set_pulse_us(uint16_t pulse_width_us)
{
	NRF_TIMER2->CC[0] = pulse_width_us;
	NRF_TIMER2->CC[1] = pulse_width_us*2;
	NRF_TIMER2->CC[2] = PWM_PERIOD_WIDTH_US - (pulse_width_us*2);

	// Keep track of the last position.
	m_last_us = pulse_width_us;
}

static int16_t pwm_calc_step_us(uint16_t current_us, uint16_t target_us, uint8_t smooth_steps)
{
	if (smooth_steps == 0u || target_us == current_us)
	{
		return 0;
	}
	if (target_us > current_us)
	{
		return (int16_t)smooth_steps * STEP_EASIER_FACTOR;
	}
	return (int16_t)smooth_steps * STEP_HARDER_FACTOR;
}

static void pwm_smooth_pulse(uint16_t target_us, uint8_t smooth_steps)
{
	uint16_t first_us;

	// Set the goal.
	m_target_us = target_us;
	m_step_us = pwm_calc_step_us(m_last_us, target_us, smooth_steps);

	if (m_step_us > 0)
	{
		int32_t next = (int32_t)m_last_us + (int32_t)m_step_us;
		first_us = (next > (int32_t)m_target_us) ? m_target_us : (uint16_t)next;
	}
	else if (m_step_us < 0)
	{
		int32_t next = (int32_t)m_last_us + (int32_t)m_step_us;
		first_us = (next < (int32_t)m_target_us) ? m_target_us : (uint16_t)next;
	}
	else
	{
		first_us = m_target_us;
	}

	// Set first target.
	pwm_set_pulse_us(first_us);
}

/**@brief Function for initializing the Timer 2 peripheral.
 */
static void pwm_timer_init(void)
{
	NRF_TIMER2->MODE        = TIMER_MODE_MODE_Timer;
	NRF_TIMER2->BITMODE     = TIMER_BITMODE_BITMODE_16Bit << TIMER_BITMODE_BITMODE_Pos;
	NRF_TIMER2->PRESCALER   = PWM_TIMER_PRESCALER;		// Such that each count is 1us.

	// Clears the timer, sets it to 0.
	NRF_TIMER2->TASKS_CLEAR = 1;

    sd_nvic_SetPriority(TIMER2_IRQn, APP_IRQ_PRIORITY_LOW);
}


/** @brief Function for initializing the GPIO Tasks/Events peripheral.
 */
static void pwm_gpiote_init(void)
{
    nrf_gpio_cfg_output(m_pwm_pin_output);

    // Configure GPIOTE channel 0 to toggle the PWM pin state
	// @note Only one GPIOTE task can be connected to an output pin.
    nrf_gpiote_task_config(IRT_GPIOTE_CH_TASK_TOGGLE,
    		m_pwm_pin_output,
    		NRF_GPIOTE_POLARITY_TOGGLE,
    		NRF_GPIOTE_INITIAL_VALUE_LOW);
}

/**@brief Function for initializing the Programmable Peripheral Interconnect peripheral.
 *
 * @note	The PPI allows an event on one peripheral to automatically execute a task on
 *			another peripheral without using the CPU.  Events are tied to the capture compare
 *			of the timer, when a time is hit, toggles the output pin forming the pulse width
 *			required to move the servo.  One channel per event/task pair.
 */
static void pwm_ppi_init(void)
{
	uint32_t err_code; 
	
	// Assign PPI channels.
	err_code = sd_ppi_channel_assign(IRT_PPI_CH_SERVO_1,
			&NRF_TIMER2->EVENTS_COMPARE[0],
			&NRF_GPIOTE->TASKS_OUT[IRT_GPIOTE_CH_TASK_TOGGLE]);

	APP_ERROR_CHECK(err_code);
	
	err_code = sd_ppi_channel_assign(IRT_PPI_CH_SERVO_2,
			&NRF_TIMER2->EVENTS_COMPARE[1],
			&NRF_GPIOTE->TASKS_OUT[IRT_GPIOTE_CH_TASK_TOGGLE]);

	APP_ERROR_CHECK(err_code);
	
	// Enable PPI channels.
	err_code = sd_ppi_channel_enable_set((PPI_CHEN_CH4_Enabled << PPI_CHEN_CH4_Pos)
			| (PPI_CHEN_CH5_Enabled << PPI_CHEN_CH5_Pos));

	APP_ERROR_CHECK(err_code);
}

/**@brief	Starts the process of moving the servo to valid range (1,000 - 2,000) as
 * 			defined in microseconds.
 *			This call returns immediately and doesn't wait for the move to complete.
 *
 *			NRF_ERROR_INVALID_PARAM returned if servo target is out of range.
 */
uint32_t pwm_set_servo(uint16_t pulse_width_us, uint8_t smooth_steps)
{
	if (pulse_width_us < PWM_PULSE_MIN ||
				pulse_width_us > PWM_PULSE_MAX)
	{
		PWM_LOG("[PWM]:pwm_set_servo ERROR: Attempt to set servo out of range: %u\r\n.",
				(unsigned int)pulse_width_us);

		return NRF_ERROR_INVALID_PARAM;
	}

	// Mask TIMER2_IRQn while inspecting/updating shared ramp state.
	sd_nvic_DisableIRQ(TIMER2_IRQn);
	__asm__ volatile("" ::: "memory");

	if (m_is_running)
	{
		// Seamlessly retarget on the next clean CC[2] frame boundary without stopping TIMER2.
		m_target_us = pulse_width_us;
		m_step_us = pwm_calc_step_us(m_last_us, pulse_width_us, smooth_steps);
		m_stop_requested = false;
		m_period_count = 0;

		__asm__ volatile("" ::: "memory");
		// Do NOT clear pending IRQ so any CC[2] edge during the brief mask fires immediately.
		sd_nvic_EnableIRQ(TIMER2_IRQn);
		return NRF_SUCCESS;
	}

	m_target_us = pulse_width_us;
	if (smooth_steps > 0 && m_last_us != 0)
	{
		// Setup smoothing.
		pwm_smooth_pulse(pulse_width_us, smooth_steps);
	}
	else
	{
		m_step_us = 0;	// Clear any prior smoothing.
		pwm_set_pulse_us(pulse_width_us);
	}

	// Reset the counter & flags.
	m_period_count = 0;
	m_stop_requested = false;
	m_is_running = true;

    // Assign the interrupt to fire on COMPARE[2].
    NRF_TIMER2->EVENTS_COMPARE[2] = 0;
    NRF_TIMER2->INTENSET = (TIMER_INTENSET_COMPARE2_Enabled << TIMER_INTENSET_COMPARE2_Pos);

	// Clear any stale pending IRQ and enable interrupt handler.
	sd_nvic_ClearPendingIRQ(TIMER2_IRQn);
	__asm__ volatile("" ::: "memory");
	sd_nvic_EnableIRQ(TIMER2_IRQn);

	//PWM_LOG("[PWM] Set Servo started: %.2f.\r\n", SECONDS_CURRENT);

	// Start the timer to begin moving the servo.
	NRF_TIMER2->TASKS_CLEAR = 1;
	NRF_TIMER2->TASKS_START = 1;

	return NRF_SUCCESS;
}

/**@brief	Attempts to stop current servo movement if running.  This call blocks until the
 * 			servo stops or a timeout occurs and an error is returned.
 *
 */
uint32_t pwm_stop_servo(void)
{
	uint8_t retries;

	// Flag a stop.
	m_stop_requested = true;
	retries = 0;

	while(nrf_gpio_pin_read(m_pwm_pin_output) == 1 && (retries++ < RETRY_STOP_MAX))
	{
		// This should never spin more than 2ms.
		nrf_delay_us(100);	// nominal delay
	}

	pwm_timer_stop();

	// Re-arm GPIOTE output LOW so toggle polarity can never be left inverted.
	nrf_gpiote_task_config(IRT_GPIOTE_CH_TASK_TOGGLE,
			m_pwm_pin_output,
			NRF_GPIOTE_POLARITY_TOGGLE,
			NRF_GPIOTE_INITIAL_VALUE_LOW);

	if (retries > RETRY_STOP_MAX)
	{
		// Force off.
		nrf_gpio_pin_write(m_pwm_pin_output, 0);

		PWM_LOG("[PWM] pwm_stop_servo ERROR: Unable to properly stop servo.\r\n");

		// Return error.
		return NRF_ERROR_INVALID_STATE;
	}
	else
	{
		return NRF_SUCCESS;
	}
}

/**@brief	Returns the current servo position.
 */
uint16_t pwm_get_servo_position()
{
	return m_last_us;
}

/**@brief	Returns the ultimate commanded servo target position.
 */
uint16_t pwm_get_target_position(void)
{
	return m_target_us;
}

bool pwm_is_moving(void)
{
	if (!m_is_running)
	{
		return false;
	}
	int16_t step  = m_step_us;
	uint8_t count = m_period_count;
	__asm__ volatile("" ::: "memory");
	return m_is_running && (step != 0 || count < 15);
}

/**@brief 	Initializes PWM.
 *
 */
void pwm_init(uint32_t pwm_pin_output_number)
{
    m_pwm_pin_output = pwm_pin_output_number;
    m_last_us = 0;
    m_target_us = 0;
    m_step_us = 0;

    pwm_gpiote_init();
    pwm_ppi_init();
    pwm_timer_init();
}

/**@brief Function for handling timer 2 peripheral interrupts.
 */
void TIMER2_IRQHandler(void)
{
    if ((NRF_TIMER2->EVENTS_COMPARE[2] != 0) &&
       ((NRF_TIMER2->INTENSET & TIMER_INTENSET_COMPARE2_Msk) != 0))
	{
    	// Clear the event compare interrupt, otherwise interrupt handler will get
    	// called continuously.
		NRF_TIMER2->EVENTS_COMPARE[2] = 0;
	}

	// This interrupt handler should get called every 20ms - not more frequently.
	//PWM_LOG("[PWM] IRQ: %i @ %.2f Stop? %i.\r\n", NRF_TIMER2->CC[2], SECONDS_CURRENT, m_stop_requested);

	if (m_step_us != 0)
	{
		int32_t next_pulse_us = (int32_t)m_last_us + (int32_t)m_step_us;

		if ( m_step_us > 0 && m_last_us < m_target_us )
		{
			// Don't overshoot the goal.
			pwm_set_pulse_us(
					next_pulse_us < (int32_t)m_target_us ? (uint16_t)next_pulse_us : m_target_us);
		}
		else if ( m_step_us < 0 && m_last_us > m_target_us )
		{
			// Don't overshoot the goal.
			pwm_set_pulse_us(
					next_pulse_us > (int32_t)m_target_us ? (uint16_t)next_pulse_us : m_target_us);
		}
		else
		{
			// Reached target: clear stepping and hold final pulse for ~5 frames (100 ms settling).
			m_step_us = 0;
			m_period_count = PULSE_TRAIN_MAX_COUNT - 5u;
		}
	}
	else if (m_last_us != m_target_us)
	{
		// Unsmoothed retarget while running: apply new target on the clean frame boundary.
		pwm_set_pulse_us(m_target_us);
		m_period_count = 0;
	}
	else if (m_period_count++ >= PULSE_TRAIN_MAX_COUNT)
	{
		m_stop_requested = true;
	}

	if (m_stop_requested)
    {
    	pwm_timer_stop();
    }
	else
	{
		// Clear the timer and restart.
		NRF_TIMER2->TASKS_CLEAR = 1;
	}
}
