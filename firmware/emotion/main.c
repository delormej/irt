/****************************************************************************** 
 * Copyright (c) 2013 Inside Ride Technologies, LLC. All Rights Reserved.
 *
 * E-Motion Roller firmware using BLE and ANT.
 *
 * The application uses the follwowing BLE services:
 *		Cycling Power Service
 *		Device Information Service, 
 * 		Battery Service 
 *		Nordic UART Service (for debugging purposes)
 *
 * The application uses the following ANT services:
 *		ANT FE-C profile
 *		ANT Controls profile
 *		ANT Cycling Power RX profile
 *		ANT Speed Sensor TX profile
 *
 * @file 		main.c 
 * @brief 		The purpose of main is to control program flow and manage any
 *				application specific state.  All other protocol details are handled
 *				in referenced modules.
 *
 *				This module is responsible for the timing of all activities, for
 *				example it determines when (not how) to adjust resistance, send
 *				ANT & BLE messages, etc...
 *
 *
 ******************************************************************************/

#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <float.h>
#include "nrf_gpio.h"
#include "nordic_common.h"
#include "nrf51.h"
#include "softdevice_handler.h"
#include "nrf_error.h"
#include "app_scheduler.h"
#include "app_util.h"
#include "app_util_platform.h"
#include "pstorage.h"
#include "irt_common.h"
#include "irt_ant_channels.h"
#include "irt_peripheral.h"
#include "temperature.h"
#include "resistance.h"
#include "accelerometer.h"
#include "speed.h"
#include "raw_stream.h"
#include "power.h"
#include "user_profile.h"
#include "ble_ant.h"
#include "ant_bike_power.h"
#include "ant_bike_speed.h"
#include "ant_fec.h"
#include "nrf_delay.h"
#include "ant_ctrl.h"
#include "app_timer.h"
#include "debug.h"
#include "boards.h"
#include "battery.h"
#include "magnet.h"
//#include "irt_error_log.h"
#include "irt_led.h"
#include "calibration.h"
#include "nrf_pwm.h"
#include "ant_bg_scanner.h"
#include "boot_diag.h"

#define ANT_4HZ_INTERVAL				APP_TIMER_TICKS(250, APP_TIMER_PRESCALER)  	// Remote control & bike power sent at 4hz.
#define SENSOR_READ_INTERVAL			APP_TIMER_TICKS(128768, APP_TIMER_PRESCALER) // ~2 minutes sensor read interval, which should be out of sequence with 4hz.

#define WATCHDOG_TICK_COUNT				APP_TIMER_CLOCK_FREQ * 60 * 5 				// (NRF_WDT->CRV + 1)/32768 seconds * 60 seconds * 'n' minutes
#define WDT_RELOAD()					NRF_WDT->RR[0] = WDT_RR_RR_Reload			// Keep the device awake.

#ifdef ENABLE_DEBUG_LOG
#define SCHED_QUEUE_SIZE                32
#else // ENABLE_DEBUG_LOG
#define SCHED_QUEUE_SIZE                16                                         /**< Maximum number of events in the scheduler queue. */
#endif // ENABLE_DEBUG_LOG
#define SCHED_MAX_EVENT_DATA_SIZE       MAX(APP_TIMER_SCHED_EVT_SIZE,\
                                            BLE_STACK_HANDLER_SCHED_EVT_SIZE)       /**< Maximum size of scheduler events. */
//
// Default simulation values.
//
#define SHUTDOWN_VOLTS					6											// Shut the device down when battery drops below 6.0v

//
// General purpose retention register states used.
//
#define IRT_GPREG_DFU	 				0x1
#define IRT_GPREG_ERROR 				0x2

#define DATA_PAGE_RESPONSE_TYPE			0x80										// 0X80 For acknowledged response or number of times to send broadcast data requests.

static irt_context_t 					m_current_state =	{						// Current state structure, initalized:
    .fe_state = FE_READY,
    .elapsed_time = 0, 
    .distance_m = 0, 
    .lap_toggle = 0,
    .instant_speed_mps = 0.0f,
    .target_power_limits = TARGET_UNDETERMINED,
    .bike_power_calibration_required = 0,
	.resistance_calibration_required = 0,
	.user_configuration_required = 0    
    };
    
static app_timer_id_t               	m_ant_4hz_timer_id;                    		// ANT 4hz timer.  TOOD: should rename since it's the core timer for all reporting (not just ANT).
static app_timer_id_t					m_sensor_read_timer_id;						// Timer used to read sensors, out of phase from the 4hz messages.

static user_profile_t*                  mp_user_profile;                             // Pointer to user profile object.
static accelerometer_data_t 			m_accelerometer_data;
static const irt_resistance_state_t* 	mp_resistance_state;

static uint16_t							m_ant_ctrl_remote_ser_no; 					// Serial number of remote if connected.

static uint32_t 						m_battery_start_ticks __attribute__ ((section (".NoInit")));			// Time (in ticks) when we started running on battery.
static volatile bool					m_battery_warning_active = false;
static battery_defer_state_t			m_battery_defer = { false, 0u };
static bool m_forced_pause = false;
static bool m_ble_forced_pause = false;
static uint16_t m_raw_stream_idle_ticks = 0u;
static void on_enable_dfu_mode();
static void on_resistance_off();
static void on_request_calibration(uint8_t action, bool skip_warmup);
static void on_bp_power_data(ant_bp_message_type_e state, uint16_t data);

/**@brief Debug logging for main module.
 *
 */
#ifdef ENABLE_DEBUG_LOG
#define LOG debug_log
#else
#define LOG(...)
#endif // ENABLE_DEBUG_LOG

/*----------------------------------------------------------------------------
 * Error Handlers
 * ----------------------------------------------------------------------------*/

/**@brief	Immediately stop TIMER2 PWM and cut servo power via direct registers.
 *          Safe from HardFault and app_error_handler() even while S310 is enabled
 *          (NRF_TIMER2 and NRF_GPIO are not SoftDevice-restricted peripherals).
 */
static inline void fault_kill_servo(void)
{
	NRF_TIMER2->TASKS_STOP  = 1;
	NRF_TIMER2->TASKS_CLEAR = 1;
#if defined(PIN_EN_SERVO_PWR)
	nrf_gpio_pin_clear(PIN_EN_SERVO_PWR);
#endif
}

#if defined(__arm__) && !defined(UNIT_TEST)
extern uint32_t __StackTop;

/**@brief	C-level HardFault handler invoked after HardFault_Handler resets MSP to __StackTop.
 *          Must never invoke SoftDevice SVCs or write NRF_POWER (MPU-protected under S310).
 */
void __attribute__((used, noinline, noreturn)) hardfault_c_handler(uint32_t fault_sp)
{
	fault_kill_servo();

	uint32_t fault_pc = 0u;
	if (((fault_sp & 3u) == 0u) &&
	    (fault_sp >= 0x20000000UL) &&
	    (fault_sp <= 0x20003FE0UL))
	{
		fault_pc = ((const uint32_t *)fault_sp)[6];
	}

	// Latch 0xDEAD + encoded faulting PC (PC >> 2, lossless across 256 KB nRF51 flash) in .NoInit RAM.
	boot_diag_record_error(BOOT_DIAG_HARDFAULT_CODE,
	                       boot_diag_encode_pc16(fault_pc),
	                       "HardFault");

#if defined(ENABLE_DEBUG_ASSERT)
	// Preserve live crash state for SWD debugger (never __BKPT(0) or CoreDebug on Cortex-M0).
	for (;;) {}
#else
	NVIC_SystemReset();
	for (;;) {}
#endif
}

/**@brief	Stack-overflow-safe HardFault trampoline overriding weak gcc_startup_nrf51.s stub.
 */
void __attribute__((naked, used)) HardFault_Handler(void)
{
	__asm volatile(
		"cpsid i                   \n\t"
		"mov   r0, sp              \n\t"
		"ldr   r1, =__StackTop     \n\t"
		"msr   msp, r1             \n\t"
		"bl    hardfault_c_handler \n\t"
		".ltorg                    \n\t"
	);
}
#endif /* __arm__ && !UNIT_TEST */

/**@brief Error handler function, which is called when an error has occurred. 
 *
 * @warning This handler is an example only and does not fit a final product. You need to analyze 
 *          how your product is supposed to react in case of error.
 *
 * @param[in] error_code  Error code supplied to the handler.
 * @param[in] line_num    Line number where the handler is called.
 * @param[in] p_file_name Pointer to the file name. 
 */
void app_error_handler(uint32_t error_code, uint32_t line_num, const uint8_t * p_file_name)
{
	// Guard against recursive faults (e.g., if led_set/app_timer fails) so we never
	// overwrite the original root-cause fault in .NoInit RAM or overflow the stack.
	static volatile bool m_in_error_handler = false;
	if (m_in_error_handler)
	{
		fault_kill_servo();
		__disable_irq();
		NVIC_SystemReset();
	}
	m_in_error_handler = true;

	// Stop TIMER2 PPI pulses and cut servo power immediately in both release and debug builds.
	fault_kill_servo();

	// Latch fault diagnostics in .NoInit RAM FIRST (pure RAM writes, safe in any IRQ context).
	boot_diag_record_error(error_code, line_num, (const char *)p_file_name);

	// SoftDevice SVCs are only legal in Thread mode or APP_IRQ_PRIORITY_LOW (prio >= 3).
	// Executing an SVC from a SoftDevice assert, core exception (<16), or APP_IRQ_PRIORITY_HIGH
	// triggers a HardFault -> 5-min WDT -> SYSTEMOFF which would wipe .NoInit RAM.
	uint32_t vectactive = SCB->ICSR & SCB_ICSR_VECTACTIVE_Msk;
	bool can_call_svc = (vectactive == 0u) ||
						(vectactive >= EXTERNAL_INT_VECTOR_OFFSET &&
						 current_int_priority_get() >= APP_IRQ_PRIORITY_LOW);

	if (!can_call_svc)
	{
		// .NoInit pending_error is already latched (sets BOOT_REASON_APP_ERROR on reboot).
		// Skip app_timer/led_set, SoftDevice SVCs, and direct NRF_POWER writes.
		__disable_irq();
		NVIC_SystemReset();
	}

	// Indicate error state in General Purpose Register and safely disable SoftDevice.
	uint8_t sd_enabled = 0;
	bool can_touch_power_reg = true;
	if (sd_softdevice_is_enabled(&sd_enabled) == NRF_SUCCESS && sd_enabled)
	{
		(void)sd_power_gpregret_set(IRT_GPREG_ERROR);
		// Set LED indicator while SoftDevice is still active; protected by m_in_error_handler.
		led_set(LED_ERROR);
		if (sd_softdevice_disable() != NRF_SUCCESS)
		{
			can_touch_power_reg = false;
		}
	}
	else
	{
		led_set(LED_ERROR);
	}

	__disable_irq();
	if (can_touch_power_reg)
	{
		NRF_POWER->GPREGRET |= IRT_GPREG_ERROR;
	}

#if defined(ENABLE_DEBUG_ASSERT)
	//irt_error_log_data_t* p_error = irt_error_last();

	LOG("[MAIN]:app_error_handler {HALTED ON ERROR: %#.8x}: %s:%lu\r\n", //COUNT = %i\r\n",
			error_code, p_file_name, line_num /*, p_error->failure*/);

	// TODO: figure out how to display the stack (p_error->stack_info).

#if defined(PIN_PBSW)
	// Note this function does not return - it will hang waiting for a debugger to attach.
	LOG("[MAIN]:app_error_handler -- PRESS BUTTON TO RESET\r\n.");
	while (nrf_gpio_pin_read(PIN_PBSW) == 1) {}			// Do nothing, attach debugger until the button is pressed.
#else // PIN_PBSW
	for (;;) {}
#endif // PIN_PBSW

#endif // ENABLE_DEBUG_ASSERT
	// Wait 1 second, to give user a chance to see LED indicators and then reset the system.
	nrf_delay_ms(1000);
	NVIC_SystemReset();
}

/**@brief	Handle Soft Device system events. */
static void sys_evt_dispatch(uint32_t sys_evt)
{
	if ((sys_evt == NRF_EVT_FLASH_OPERATION_SUCCESS) ||
            (sys_evt == NRF_EVT_FLASH_OPERATION_ERROR))
	{
    		// Process storage events.
		pstorage_sys_event_handler(sys_evt);
    }
}

/**@brief	Helper method that updates context object with current resistance state.
 * 			Copies the resistance state for point in time reporting.
 *          NOTE: this must be called @4hz in main handler.
 *
 */
static void update_resistance_state()
{
	resistance_poll();

	m_current_state.servo_position = resistance_servo_position();
	m_current_state.resistance_mode = mp_resistance_state->mode;

	switch (m_current_state.resistance_mode)
	{
		case RESISTANCE_SET_ERG:
			m_current_state.resistance_level = (int16_t)mp_resistance_state->erg_watts;
            m_current_state.target_power_limits = mp_resistance_state->power_limit;
			break;

        case RESISTANCE_SET_SIM:
            m_current_state.target_power_limits = mp_resistance_state->power_limit;
            break;

		case RESISTANCE_SET_STANDARD:
			m_current_state.resistance_level = mp_resistance_state->level;
            m_current_state.target_power_limits = TARGET_UNDETERMINED;
			break;

		default:
			m_current_state.resistance_level = 0;
            m_current_state.target_power_limits = TARGET_UNDETERMINED;
			break;
	}
    
    /* 
     * State transition: READY -> IN_USE <-> FINISHED/PAUSED
     * If we're moving and in READY, move to IN USE
     * If we're IN USE and stopped, move to FINISHED/PAUSED
     */
    switch (m_current_state.fe_state)
    {
        case FE_READY:
        case FE_FINISHED_PAUSED:		
			if (!m_forced_pause && m_current_state.instant_speed_mps > 1.0f)
            {
                // Transition to in use before resuming ERG/SIM timer so resistance_adjust() does not early-return.
                m_current_state.fe_state = FE_IN_USE;
                if (!calibration_is_active())
                {
                    resistance_resume();
                }
            }
			break;
        case FE_IN_USE:
            if (m_current_state.instant_speed_mps < 1.0f)
            {
                // Transition to finished / paused.
                m_current_state.fe_state = FE_FINISHED_PAUSED;   
                m_current_state.target_power_limits = TARGET_UNDETERMINED;             
            }
            else
            {
                // Increment time & distance.
                m_current_state.distance_m = speed_distance_get();
                m_current_state.elapsed_time++;
            }
            break;
            
        default:
            break;
    }
}

/**@brief	Notifies BLE FTMS clients of the current resistance state (0x2ADA).
 */
static void notify_ftms_resistance_state(void)
{
	switch (mp_resistance_state->mode)
	{
		case RESISTANCE_SET_ERG:
			ble_ant_ftms_notify_target_power(mp_resistance_state->erg_watts);
			break;

		case RESISTANCE_SET_STANDARD:
		case RESISTANCE_SET_PERCENT:
		{
			uint8_t lvl = resistance_pct_get(resistance_target_position()) / 2u;
			if (lvl > (uint8_t)BLE_FTMS_RES_MAX)
			{
				lvl = (uint8_t)BLE_FTMS_RES_MAX;
			}
			ble_ant_ftms_notify_resistance(lvl);
			break;
		}

		case RESISTANCE_SET_SIM:
			ble_ant_ftms_notify_sim(mp_resistance_state->wind_speed_mps,
			                        mp_resistance_state->grade,
			                        mp_resistance_state->crr,
			                        mp_resistance_state->c);
			break;

		default:
			break;
	}
}

static bool is_forced_pause_active(void)
{
	return m_forced_pause;
}

static void enter_forced_pause(bool from_ble, bool notify_ftms)
{
	if (m_forced_pause)
	{
		return;
	}
	m_forced_pause = true;
	m_ble_forced_pause = from_ble;
	m_current_state.fe_state = FE_FINISHED_PAUSED;
	resistance_pause();
	if (notify_ftms)
	{
		ble_ant_ftms_notify_stop_pause(BLE_FTMS_STOP_PAUSE_PAUSE);
	}
}

static void exit_forced_pause(bool notify_ftms)
{
	if (!m_forced_pause)
	{
		return;
	}
	m_forced_pause = false;
	m_ble_forced_pause = false;
	m_current_state.fe_state = (m_current_state.instant_speed_mps > 1.0f) ? FE_IN_USE : FE_READY;
	resistance_resume();
	if (notify_ftms)
	{
		ble_ant_ftms_notify_start_resume();
	}
	notify_ftms_resistance_state();
}

static void reset_to_ready(bool notify_ftms_reset)
{
	m_forced_pause = false;
	m_ble_forced_pause = false;
	m_current_state.fe_state = FE_READY;
	resistance_level_set(0);
	if (notify_ftms_reset)
	{
		ble_ant_ftms_notify_reset();
	}
}

static void on_raw_stream_stop(void)
{
	m_raw_stream_idle_ticks = 0u;
	speed_tick_stream_stop();
	if (accelerometer_stream_stop())
	{
		// Restoring normal mode re-entered MMA8652FC WAKE state (81.6 s ASLP_COUNT).
		// Reload WDT so MMA8652FC always reaches SLEEP before WDT expires (closes late-probe race).
		WDT_RELOAD();
	}
}

static void raw_stream_drain_ticks(bool allow_partial)
{
	if (!speed_tick_stream_is_enabled())
	{
		return;
	}

	uint8_t pkt[RAW_STREAM_MAX_PKT_LEN];
	for (uint8_t i = 0u; i < 4u; i++)
	{
		uint8_t n_samples = 0u;
		uint8_t prev_ovr  = 0u;
		uint8_t pkt_len = speed_tick_stream_pop_packet(allow_partial, pkt, &n_samples, &prev_ovr);
		if (pkt_len == 0u)
		{
			break;
		}
		uint32_t err_code = ble_ant_admin_notify_raw(pkt, pkt_len);
		if (err_code != NRF_SUCCESS)
		{
			speed_tick_stream_record_drop(n_samples, prev_ovr);
			break;
		}
	}
}

static void raw_stream_drain_accel(void)
{
	if (!accelerometer_stream_is_enabled())
	{
		return;
	}

	uint8_t pkt[RAW_STREAM_MAX_PKT_LEN];
	for (uint8_t i = 0u; i < RAW_ACCEL_QUIET_DRAIN_MAX_PKTS; i++)
	{
		uint8_t pkt_len = accelerometer_stream_poll_min(pkt, raw_accel_drain_min_for_pass(i));
		if (pkt_len == 0u)
		{
			break;
		}
		if (ble_ant_admin_notify_raw(pkt, pkt_len) != NRF_SUCCESS)
		{
			break;
		}
	}
}

/**@brief	Sends a heart beat message for the ANT+ remote control.
  */
static void ant_ctrl_available(void)
{
	// Send remote control availability.
	ant_ctrl_device_avail_tx((uint8_t) (m_ant_ctrl_remote_ser_no != 0));
}

/*----------------------------------------------------------------------------
 * Timer functions
 * ----------------------------------------------------------------------------*/

/**@brief Function for handling the ANT 4hz measurement timer timeout.
 *
 * @details This function will be called each timer expiration.  The default period
 * 			for the ANT Bike Power service is 4hz.
 *
 * @param[in]   p_context   Pointer used for passing some arbitrary information (context) from the
 *                          app_start_timer() call to the timeout handler.
 */
static void ant_4hz_timeout_handler(void * p_context)
{
	UNUSED_PARAMETER(p_context);
	uint32_t err_code;

	// Monotonic 4 Hz uptime tick (runs even while stopped or calibrating).
	boot_diag_tick_4hz();

	// Consume deferred BLE Admin DFU reset request after ACK_OK has flushed.
	ble_ant_process_pending_dfu();

	// All ANT messages on the Bike Power channel are sent in this function:

	// Standard ANT+ Device broadcast (cycle of 5 messages)
	// Request Data Page responses
	// Extra Info debug messages (to be removed before production and replaced with request data page)
	// Acknowledgments to resistance control

	// Make a copy of the resistance state
	update_resistance_state();

	// Report on accelerometer data.
	if (m_accelerometer_data.source & ACCELEROMETER_SRC_FF_MT)
	{
		m_current_state.accel_y_lsb = m_accelerometer_data.out_y_lsb;
		m_current_state.accel_y_msb = m_accelerometer_data.out_y_msb;

		// Clear the source now that we've read it.
		m_accelerometer_data.source = 0;
	}

	// Calculate speed, power, and virtual drum thermal model at 4 Hz (250 ms).
	m_current_state.event_count++;	// Increment to indicate we're recording data.

	// Calculate speed.
	err_code = speed_calc(&m_current_state);
	APP_ERROR_CHECK(err_code);

	// Update 4 Hz EMA (d2v)^2 standing freeze gate with fresh flywheel speed sample.
	resistance_on_speed_sample(m_current_state.instant_speed_mps, speed_last_dt_s());

	// Track continuous tire warmup / idle cool-down from flywheel ticks.
	calibration_warmup_tick(m_current_state.accum_flywheel_ticks);

	// If we're moving.
	if (m_current_state.instant_speed_mps > 0.0f)
	{
		// Reload the WDT since there was motion, preventing the device from going to sleep.
		WDT_RELOAD();

		// Calculate estimated power if no power meter paired.
		if (!m_current_state.power_meter_paired)
		{
			err_code = power_calc(&m_current_state);
			APP_ERROR_CHECK(err_code);
		}
		else
		{
			// Keep virtual drum thermal state synchronized while PM provides power.
			power_thermal_step(m_current_state.instant_speed_mps,
				m_current_state.servo_position,
				speed_last_dt_s());
		}
	}
	else
	{
		//
		// Stopped, no speed = no power.
		//

		// From the ANT spec:
		// To indicate zero rotational velocity, do not increment the accumulated wheel period and do not increment the wheel ticks.
		// The update event count continues incrementing to indicate that updates are occurring, but since the wheel is not rotating
		// the wheel ticks do not increase.
		m_current_state.instant_power = 0;
		power_thermal_step(0.0f, m_current_state.servo_position, speed_last_dt_s());
	}

    if (calibration_is_active())
    {
        // Keep WDT fed across bounded calibration stage timeouts even while paused/slow.
        WDT_RELOAD();
        calibration_progress(&m_current_state);
        ble_ant_calibration_ble_send(&m_current_state);
        ant_fec_calibration_send(&m_current_state);
    }
    else 
    {
        ble_ant_ftms_spindown_idle_sync();

        // Transmit the power, FTMS Indoor Bike Data, and Admin 0xF1 messages.
        cycling_power_send(&m_current_state);

        // Transmit FE-C messages.
        ant_fec_tx_send(&m_current_state);

        // Auto-stop 0xF8/0xF9 streams after 120 s of zero speed (well before 300 s WDT)
        // so MMA8652FC wake-on-motion is restored while SoftDevice/TWI are active.
        bool raw_active = speed_tick_stream_is_enabled() || accelerometer_stream_is_enabled();
        if (raw_stream_idle_tick_4hz(&m_raw_stream_idle_ticks, raw_active,
                                     m_current_state.instant_speed_mps > 0.0f))
        {
            LOG("[MAIN] Raw stream idle timeout (120 s), auto-stopping.\r\n");
            on_raw_stream_stop();
        }

        // Flush partial 0xF8 tick batch and drain 50 Hz 0xF9 accelerometer FIFO (opt-in)
        // only on quiet sub-ticks (1 and 3) between 0x2A63/0x2AD2/0xF1 (0) and 0xF6/0xF7 (2).
        if (ble_ant_is_quiet_subtick())
        {
            raw_stream_drain_ticks(true);
            raw_stream_drain_accel();
        }
    }

	// Flush deferred battery reads outside the calibration branch so calibration cannot starve them.
	if (battery_defer_on_4hz_tick(&m_battery_defer, pwm_is_moving()))
	{
		battery_read_start();
	}

	if (ant_sp_is_enabled())
	{
		// Send speed data.
		ant_sp_tx_send(m_current_state.last_wheel_event_2048 / 2, 	// Requires 1/1024 time
				(int16_t)m_current_state.accum_wheel_revs); 		// Requires truncating to 16 bits.
	}

	if (ant_ctrl_is_enabled())
	{
		// Send remote control a heart beat.
		ant_ctrl_available();
	}
}

/**@brief	Timer handler for reading sensors.
 *
 */
static void sensor_read_timeout_handler(void * p_context)
{
	// Increment battery ticks.  Each "tick" represents 16 seconds.
	m_battery_start_ticks += (uint32_t)(SENSOR_READ_INTERVAL / 32768 / 16);

	// Initiate async battery read, or defer until the servo stops moving.
	if (battery_defer_on_sensor_tick(&m_battery_defer, pwm_is_moving()))
	{
		battery_read_start();
	}

	// Read temperature sensor.
	m_current_state.temp = temperature_read();
	// Commenting out as the float debug print often causes a hardfault when the device is buy.
	LOG("[MAIN] Temperature read.\r\n"); // %2.1f. \r\n", m_current_state.temp);
}

/**@brief Function for starting the application timers.
 */
static void application_timers_start(void)
{
    uint32_t err_code;

    // Start regular application timers.
    err_code = app_timer_start(m_ant_4hz_timer_id, ANT_4HZ_INTERVAL, NULL);
    APP_ERROR_CHECK(err_code);

    err_code = app_timer_start(m_sensor_read_timer_id, SENSOR_READ_INTERVAL, NULL);
    APP_ERROR_CHECK(err_code);
}

static void application_timers_stop(void)
{
	uint32_t err_code;
		
	err_code = app_timer_stop_all();
    APP_ERROR_CHECK(err_code);
}

/**@brief	Initializes the watchdog timer which is configured to
 * 			force a device reset after a period of inactivity, either
 * 			a CPU hang or no real user activity.  The reaset reason is
 * 			inspected on load to see if the WDT caused the reset.
 */
static void wdt_init(void)
{
    // Configure to keep running while CPU is in sleep mode.
    NRF_WDT->CONFIG = (WDT_CONFIG_SLEEP_Run << WDT_CONFIG_SLEEP_Pos);
    NRF_WDT->CRV = WATCHDOG_TICK_COUNT;
    // This is the reload register, write to this to signal activity.
    NRF_WDT->RREN = WDT_RREN_RR0_Enabled << WDT_RREN_RR0_Pos;
    NRF_WDT->TASKS_START = 1;
}

/**@brief Timer initialization.
 *
 * @details Initializes the timer module. This creates and starts application timers.
 */
static void timers_init(void)
{
    uint32_t err_code;

	// Initialize timer module
    APP_TIMER_INIT(APP_TIMER_PRESCALER, APP_TIMER_MAX_TIMERS, APP_TIMER_OP_QUEUE_SIZE, true);

    // Standard ANT 4hz interval to calculate and send messages.
    err_code = app_timer_create(&m_ant_4hz_timer_id,
                                APP_TIMER_MODE_REPEATED,
                                ant_4hz_timeout_handler);
	APP_ERROR_CHECK(err_code);

    // Reading battery / temp sensors less frequently.
	err_code = app_timer_create(&m_sensor_read_timer_id,
                                APP_TIMER_MODE_REPEATED,
                                sensor_read_timeout_handler);
	APP_ERROR_CHECK(err_code);
}

/**@brief Scheduler initialization.
 *
 * @details Initializes the scheduler module which is used under the covers to send
 * the ANT/BLE messages.
 */
static void scheduler_init(void)
{
    APP_SCHED_INIT(SCHED_MAX_EVENT_DATA_SIZE, SCHED_QUEUE_SIZE);
}

/**@brief	Clears battery warning ownership before another repeating state takes the front LED.
 */
static void set_front_led_override(led_state_e state)
{
	battery_warning_clear(&m_battery_warning_active);
	__asm__ volatile("" ::: "memory");
	led_set(state);
}

/**@brief	Initialize external bike power sensor listener and sets state accordingly.
 *			For instance, if an invalid power_meter_id (0xFFFF), set state to not paired.
 */
static void bike_power_init(uint16_t power_meter_id)
{
	uint32_t err_code;

	LOG("[MAIN] bike_power_init, power_meter_id: %i.\r\n.", power_meter_id);

	if (m_current_state.power_meter_paired == true && 
		power_meter_id == mp_user_profile->power_meter_ant_id)
	{
		LOG("[MAIN] Already connected to power meter id %i.\r\n", power_meter_id);
		return;
	}

	if (power_meter_id != 0xFFFF) 
	{
		// Initialize ANT bike power listening channel.
		// Open the ANT channel for receiving power.
		err_code = ant_bp_rx_init(&on_bp_power_data, power_meter_id);
		
		if (err_code == NRF_SUCCESS)
		{
			// Set state to searching and indicate visually.
			m_current_state.power_meter_paired = false;
			set_front_led_override(LED_POWER_METER_SEARCH);
			
			// Start searching.
			ant_bp_rx_start();
		}
		else
		{
			LOG("[MAIN] Failed to initialize bike power: %i\r\n.", err_code);
		}
	}
	else
	{
		LOG("[MAIN] Invalid bike power meter passed.\r\n.");

		// If we're passed an invalid power meter id and we were connected, disconnect.
		if (m_current_state.power_meter_paired)
		{
			m_current_state.power_meter_paired = false;
			// Indicate we've disconnected.
			set_front_led_override(LED_POWER_METER_SEARCH_TIMEOUT);
		}

		// Attempt to close regardless.
		ant_bp_rx_close();
	}
}

/*----------------------------------------------------------------------------
 * Event handlers
 * ----------------------------------------------------------------------------*/

// TODO: This event should be registered for a callback when it's time to
// power the system down.
static void on_power_down(bool accelerometer_wake_disable)
{
	LOG("[MAIN]:on_power_down \r\n");

	if (accelerometer_wake_disable)
	{
		// Avoid 12 redundant TWI writes restoring WAKE mode right before accelerometer_reset().
		m_raw_stream_idle_ticks = 0u;
		speed_tick_stream_stop();
		accelerometer_stream_mark_stopped();
	}
	else
	{
		on_raw_stream_stop();
	}

	CRITICAL_REGION_ENTER()
	//sd_softdevice_disable();							// Disable the radios, so no new commands come in.
	application_timers_stop();							// Stop running timers.
	//irt_power_meas_fifo_free();							// Free heap allocation.
	battery_warning_clear(&m_battery_warning_active);
	__asm__ volatile("" ::: "memory");
	peripheral_powerdown(accelerometer_wake_disable);	// Shutdown peripherals.
	CRITICAL_REGION_EXIT()

	sd_power_system_off();								// Enter lower power mode.
}

static void on_resistance_off(void)
{
	// Execute the command.
	resistance_level_set(0);

	ble_ant_ftms_notify_resistance(0u);

	// Quick blink for feedback.
	led_set(LED_MODE_STANDARD);
}

// Steps resistance up or down.
static void on_resistance_step(bool increment, bool minor)
{
	uint32_t err_code;

	err_code = resistance_step(increment, minor);

	// Decrement resistance.
	if (err_code == NRF_SUCCESS)
	{
		notify_ftms_resistance_state();

		// LED indication.
		led_set(increment ? LED_BUTTON_UP : LED_BUTTON_DOWN);
	}
	else
	{
		LOG("[MAIN] on_resistance_step hit min/max.\r\n");
		led_set(LED_MIN_MAX);
	}
}

static void on_button_up(void)
{
	if (!calibration_is_active() && !m_forced_pause)
	{
		// Increment resistance.
		on_resistance_step(true, true);
	}
}

static void on_button_down(void)
{
	if (!calibration_is_active() && !m_forced_pause)
	{
		// Decrement resistance.
		on_resistance_step(false, true);
	}
}

static void on_button_long_down(void)
{
	if (!calibration_is_active() && !m_forced_pause)
	{
		if (resistance_step(false, false) == NRF_SUCCESS)
		{
			notify_ftms_resistance_state();
		}
	}
}

static void on_button_long_up(void)
{
	if (!calibration_is_active() && !m_forced_pause)
	{
		if (resistance_step(true, false) == NRF_SUCCESS)
		{
			notify_ftms_resistance_state();
		}
	}
}

static void on_button_menu(void)
{
	if (!calibration_is_active())
	{
		if (m_forced_pause)
		{
			exit_forced_pause(true);
		}
		else
		{
			enter_forced_pause(false, true);
		}
	}
}

static void on_button_long_menu(void)
{
	if (!calibration_is_active() && !m_forced_pause)
	{
		float cur_pct = (float)resistance_pct_get(resistance_target_position()) / 200.0f;
		resistance_pct_set(cur_pct);
		notify_ftms_resistance_state();
		led_set(LED_MODE_STANDARD);
	}
}

// This is the button on the board.
static void on_button_pbsw(press_delay_e press_delay)
{
	switch (press_delay)
	{
		case press_delay_short:
			// Shutting device down.
			on_power_down(true);
			break;
		
		case press_delay_2_sec:
		case press_delay_4_sec:
			if (m_current_state.power_meter_paired)
			{
				// Save power meter id.
				LOG("[MAIN] Updated power_meter_ant_id:%i \r\n", mp_user_profile->power_meter_ant_id);			
				// Schedule update to the user profile.
				user_profile_store();
				set_front_led_override(LED_POWER_METER_FOUND);
			}
			else
			{
				// Attempt to pair to any power meter (0).
				bike_power_init(0);
			}
			break;
		
		case press_delay_8_sec:
			on_enable_dfu_mode();
			break;
		
		default:
			break;
	}
}

// This event is triggered when there is data to be read from accelerometer.
static void on_accelerometer(void)
{
	uint32_t err_code;

	// Reload the WDT.
	WDT_RELOAD();

	// Ignore stale PIN_SHAKE interrupts while 50 Hz FIFO streaming owns the MMA8652FC.
	if (accelerometer_stream_is_enabled())
	{
		return;
	}

	// Clear the struct.
	memset(&m_accelerometer_data, 0, sizeof(m_accelerometer_data));

	// Read event data from the accelerometer.
	err_code = accelerometer_data_get(&m_accelerometer_data);
	APP_ERROR_CHECK(err_code);

	// Received a sleep interrupt from the accelerometer meaning no motion for a while.
	if (m_accelerometer_data.source == ACCELEROMETER_SRC_WAKE_SLEEP)
	{
		//
		// This is a workaround to deal with GPIOTE toggling the SENSE bits which forces
		// the device to wake up immediately after going to sleep without this.
		//
        NRF_GPIO->PIN_CNF[PIN_SHAKE] &= ~GPIO_PIN_CNF_SENSE_Msk;
        NRF_GPIO->PIN_CNF[PIN_SHAKE] |= GPIO_PIN_CNF_SENSE_Low << GPIO_PIN_CNF_SENSE_Pos;

        LOG("[MAIN]:on_accelerometer received sleep signal.\r\n");;
	}
	else
	{
		LOG("[MAIN]:on_accelerometer source:%i y:%i \r\n",
				m_accelerometer_data.source,
				m_accelerometer_data.out_y_lsb |=
						m_accelerometer_data.out_y_msb << 8);
	}
}

// Called when the power adapter is plugged in.
static void on_power_plug(bool plugged_in)
{
	if (plugged_in)
	{
		LOG("[MAIN] Power plugged in.\r\n");
	}
	else
	{
		LOG("[MAIN] Power unplugged.\r\n");
	}

	// Either way, reset the battery ticks.
	m_battery_start_ticks = 0;
}

static void on_ble_connected(void) 
{
	led_set(LED_BLE_CONNECTED);
	LOG("[MAIN]:on_ble_connected\r\n");
}
	
static void on_ble_disconnected(void) 
{
	// Clear connection LED.
	led_set(LED_BLE_DISCONNECTED);
	LOG("[MAIN]:on_ble_disconnected\r\n");

	// Release a BLE-initiated pause so ANT+ FE-C is not permanently locked out after disconnect,
	// without disturbing an ANT+ remote control pause.
	if (m_ble_forced_pause)
	{
		exit_forced_pause(false);
	}

	// Restart advertising.
	ble_advertising_start();
}

static void on_ble_timeout(void) 
{
	LOG("[MAIN]:on_ble_timeout\r\n");
	led_set(LED_BLE_TIMEOUT);
}

static void on_ble_advertising(void)
{
	led_set(LED_BLE_ADVERTISTING);
}

static void on_ble_uart(uint8_t * data, uint16_t length)
{
	LOG("[MAIN]:on_ble_uart data: %*.*s\r\n", length, length, data);
}

/**@brief	Event handler called when an ANT+ FE-C or Admin resistance control
 *			command is received.
 */
static void on_set_resistance(rc_evt_t rc_evt)
{
	if (calibration_is_active() || m_forced_pause)
	{
		return;
	}

	LOG("[MAIN]:on_set_resistance {OP:%#.2x}\r\n",
			(uint8_t)rc_evt.operation);
	//
	// Parse the messages and set state or resistance as appropriate.
	// Snapshot resistance state before applying so repeated identical ANT+ FE-C
	// commands do not emit redundant BLE 0x2ADA notifications.
	//
	bool notify_ftms = false;
	resistance_mode_t prev_mode    = mp_resistance_state->mode;
	uint16_t          prev_erg     = mp_resistance_state->erg_watts;
	uint8_t           prev_res_pct = resistance_pct_get(resistance_target_position());
	float             prev_wind    = mp_resistance_state->wind_speed_mps;
	float             prev_grade   = mp_resistance_state->grade;
	float             prev_crr     = mp_resistance_state->crr;
	float             prev_c       = mp_resistance_state->c;

	switch (rc_evt.operation)
	{
		case RESISTANCE_SET_SERVO_POS:
			// Move the servo to a specific position.
			if (rc_evt.pBuffer != NULL)
			{
				resistance_position_set(uint16_decode(rc_evt.pBuffer), 0);
			}
			break;

		case RESISTANCE_SET_BASIC:
            resistance_pct_set(rc_evt.total_resistance);
            notify_ftms = (mp_resistance_state->mode != prev_mode) ||
                          (resistance_pct_get(resistance_target_position()) != prev_res_pct);
            break;

        case RESISTANCE_SET_TARGET_POWER:
             resistance_erg_set(rc_evt.target_power);
             notify_ftms = (mp_resistance_state->mode != prev_mode) ||
                           (mp_resistance_state->erg_watts != prev_erg);
            break;

        case RESISTANCE_SET_FE_WIND:
            resistance_sim_set((float)rc_evt.wind.wind_speed_km * 0.277778f,
                               mp_resistance_state->grade,
                               mp_resistance_state->crr,
                               rc_evt.wind.wind_coefficient,
                               rc_evt.wind.drafting_factor);
            notify_ftms = (mp_resistance_state->mode != prev_mode) ||
                          (mp_resistance_state->wind_speed_mps != prev_wind) ||
                          (mp_resistance_state->c != prev_c);
			break;

        case RESISTANCE_SET_TRACK:
            resistance_sim_set(mp_resistance_state->wind_speed_mps,
                               rc_evt.track.grade,
                               rc_evt.track.crr,
                               mp_resistance_state->c,
                               mp_resistance_state->drafting_factor);
			notify_ftms = (mp_resistance_state->mode != prev_mode) ||
			              (mp_resistance_state->grade != prev_grade) ||
			              (mp_resistance_state->crr != prev_crr);
			break;

		default:
			break;
	}

	if (notify_ftms)
	{
		notify_ftms_resistance_state();
	}
}

static void on_ftms_command(const ble_ftms_cmd_t * p_cmd)
{
	if (p_cmd == NULL)
	{
		return;
	}

	if (p_cmd->op_code == BLE_FTMS_OP_SPIN_DOWN_CONTROL)
	{
		if (p_cmd->params.spin_down_param == BLE_FTMS_SPIN_DOWN_IGNORE)
		{
			on_request_calibration((uint8_t)CAL_RX_ABORT, false);
		}
		else if ((p_cmd->params.spin_down_param == BLE_FTMS_SPIN_DOWN_START) &&
		         !calibration_is_active())
		{
			on_request_calibration((uint8_t)CAL_RX_START_MAG_OFF, false);
		}
		return;
	}

	if (calibration_is_active())
	{
		return;
	}

	switch (p_cmd->op_code)
	{
		case BLE_FTMS_OP_RESET:
			reset_to_ready(false);
			break;

		case BLE_FTMS_OP_SET_TARGET_RESISTANCE:
			if (m_forced_pause)
			{
				break;
			}
			resistance_pct_set((float)p_cmd->params.resistance_level / 100.0f);
			break;

		case BLE_FTMS_OP_SET_TARGET_POWER:
			if (m_forced_pause)
			{
				break;
			}
			if (p_cmd->params.target_power_watts == 0)
			{
				resistance_level_set(0);
			}
			else
			{
				resistance_erg_set((uint16_t)p_cmd->params.target_power_watts);
			}
			break;

		case BLE_FTMS_OP_START_OR_RESUME:
			if (m_forced_pause)
			{
				exit_forced_pause(false);
			}
			else if (m_current_state.fe_state == FE_FINISHED_PAUSED)
			{
				m_current_state.fe_state = (m_current_state.instant_speed_mps > 1.0f) ? FE_IN_USE : FE_READY;
				resistance_resume();
			}
			break;

		case BLE_FTMS_OP_STOP_OR_PAUSE:
			if (p_cmd->params.stop_pause_param == BLE_FTMS_STOP_PAUSE_PAUSE)
			{
				enter_forced_pause(true, false);
			}
			else if (p_cmd->params.stop_pause_param == BLE_FTMS_STOP_PAUSE_STOP)
			{
				m_forced_pause = false;
				m_ble_forced_pause = false;
				m_current_state.fe_state = FE_FINISHED_PAUSED;
				resistance_level_set(0);
			}
			break;

		case BLE_FTMS_OP_SET_INDOOR_BIKE_SIM:
			if (m_forced_pause)
			{
				break;
			}
			resistance_sim_set(p_cmd->params.sim.wind_speed_mps,
			                   p_cmd->params.sim.grade,
			                   p_cmd->params.sim.crr,
			                   p_cmd->params.sim.cw,
			                   1.0f);
			break;

		case BLE_FTMS_OP_SET_WHEEL_CIRCUMFERENCE:
			if (mp_user_profile->wheel_size_mm != p_cmd->params.wheel.circumference_mm)
			{
				mp_user_profile->wheel_size_mm = p_cmd->params.wheel.circumference_mm;
				user_profile_store();
			}
			break;

		default:
			break;
	}
}

// Invoked when a button is pushed on the remote control.
static void on_ant_ctrl_command(ctrl_evt_t evt)
{
	LOG("[MAIN]:on_ant_ctrl_command Command: %i\r\n", evt.command);
	
	// Remote can transmit no serial number as 0xFFFF, in which case
	// we can't bond specifically, so we'll just process commands.
	if (evt.remote_serial_no != 0xFFFF)
	{
		if (m_ant_ctrl_remote_ser_no == 0)
		{
			// Track the remote we're now connected to.
			m_ant_ctrl_remote_ser_no = evt.remote_serial_no;

			LOG("[MAIN]:on_ant_ctrl_command Remote {serial no:%i} now connected.\r\n",
					evt.remote_serial_no);
		}
		else if (m_ant_ctrl_remote_ser_no != evt.remote_serial_no)
		{
			// If already connected to a remote, don't process another's commands.
			LOG("[MAIN]:on_ant_ctrl_command received command from another serial no: %i\r\n",
					evt.remote_serial_no);
			return;
		}
	}
	
	switch (evt.command)
	{
		case ANT_CTRL_BUTTON_UP:
			on_button_up();
			break;

		case ANT_CTRL_BUTTON_DOWN:
			on_button_down();
			break;

		case ANT_CTRL_BUTTON_LONG_UP:
			on_button_long_up();
			break;

		case ANT_CTRL_BUTTON_LONG_DOWN:
			on_button_long_down();
			break;

		case ANT_CTRL_BUTTON_MIDDLE:
			on_button_menu();
			break;

		case ANT_CTRL_BUTTON_LONG_MIDDLE:
			on_button_long_menu();
			break;

		default:
			break;
	}
}

// Called when a relevant bike power message is received. 
static void on_bp_power_data(ant_bp_message_type_e state, uint16_t data)
{
	switch (state)
	{
		case BP_MSG_POWER_DATA:
			if (m_current_state.power_meter_paired) 
			{
				m_current_state.instant_power = data;
				// LOG("Watts: %i\r\n", data);
			}
			break;

		case BP_MSG_DEVICE_CONNECTED:
			if (mp_user_profile->power_meter_ant_id != data)
			{
				LOG("[MAIN] Power Meter Connected: %i\r\n", data);
				mp_user_profile->power_meter_ant_id = data;
				user_profile_store();
			}
			
			m_current_state.power_meter_paired = true;
			set_front_led_override(LED_POWER_METER_FOUND);
			break;

		case BP_MSG_DEVICE_SEARCH_TIME_OUT:
			m_current_state.power_meter_paired = false;
			set_front_led_override(LED_POWER_METER_SEARCH_TIMEOUT);
			LOG("[MAIN] Power meter search timed out.\r\n");				
			break;

		case BP_MSG_DEVICE_CLOSED:
			LOG("[MAIN] Power meter channel closed.\r\n");	
			m_current_state.power_meter_paired = false;
			break;

		case FEC_MSG_NEW_DEVICE_ID:
			// New device ID was passed, need to reset the channel.
			bike_power_init(data);
			break;

		default:
			break;
	}

	if (state == BP_MSG_DEVICE_CONNECTED || 
		state == BP_MSG_DEVICE_CLOSED)
	{
		// Send a message indicating power meter status.
		ant_fec_power_adjust_send();								
	}
}

static void on_power_meter_info(power_meter_info_t* p_pm_info, uint8_t size)
{
	if (size == 0)
		LOG("[MAIN] on_power_meter_info, no info.\r\n");

	for (int i = 0; i < size; i++)
		LOG("[MAIN] Power Meter info discovered: %i\r\n", p_pm_info[i].power_meter_id);
}

static void on_toggle_bg_scanning()
{
	uint32_t err;

	if (ant_bg_scanner_is_started())
		ant_bg_scanner_stop();
	else
	{
		LOG("[MAIN] Searching for Power Meters\r\n");
		bike_power_init(0xFFFF); // close any existing connection.
		err = ant_bg_scanner_start(on_power_meter_info);
		if (err != NRF_SUCCESS)
			LOG("[MAIN] ant_bg_scanner_start error: %i\r\n", err);
	}
}

static void on_blink_led()
{
	LOG("[MAIN] Blinking LEDs for identification.\r\n");
	led_set(LED_ID_BLINK);
}

// Called when instructed to enable device firmware update mode.
static void on_enable_dfu_mode(void)
{
	uint32_t err_code;

	LOG("[MAIN]:Enabling DFU mode.\n\r");

	// TODO: share the mask here in a common include file with bootloader.
	// bootloader needs to share PWM, device name / manuf, etc... so we need
	// to refactor anyways.
	err_code = sd_power_gpregret_set(IRT_GPREG_DFU);
	APP_ERROR_CHECK(err_code);

	// Resets the CPU to start in DFU mode.
	NVIC_SystemReset();
}

/**@brief	Device receives page (0x02) with values to set.
 */
static void on_set_parameter(uint8_t* buffer)
{
	LOG("[MAIN]:set param message [%.2x][%.2x][%.2x][%.2x][%.2x][%.2x][%.2x][%.2x]\r\n",
			buffer[0],
			buffer[1],
			buffer[2],
			buffer[3],
			buffer[4],
			buffer[5],
			buffer[6],
			buffer[7]);

	// SubPage index
	switch (buffer[IRT_MSG_PAGE2_SUBPAGE_INDEX])
	{
		case IRT_MSG_SUBPAGE_SLEEP:
			LOG("[MAIN] on_set_parameter: Request device sleep.\r\n");
			on_power_down(true);
			break;

		case IRT_MSG_SUBPAGE_CHARGER:
			if (FEATURE_AVAILABLE(FEATURE_BATTERY_CHARGER))
			{
				// Turns charger on if currently off, else turns off.
				battery_charge_set( (BATTERY_CHARGER_IS_OFF) );

				LOG("[MAIN] on_set_parameter: Toggled battery charger.\r\n");
			}
			else
			{
				LOG("[MAIN] on_set_parameter: No battery charger present.\r\n");
			}
			break;

		case IRT_MSG_SUBPAGE_GAP_OFFSET:
		{
			int16_t raw_offset = 0;
			memcpy(&raw_offset, &buffer[IRT_MSG_PAGE2_DATA_INDEX], sizeof(raw_offset));
			if (raw_offset == (int16_t)MAG_GAP_OFFSET_UNINIT)
			{
				raw_offset = 0;
			}
			mp_user_profile->ca_mag_factors.gap_offset = raw_offset;
			mp_user_profile->ca_mag_factors.version    = MAG_CAL_VERSION;
			LOG("[MAIN] on_set_parameter ca_gap_offset:%i\r\n", mp_user_profile->ca_mag_factors.gap_offset);
			magnet_init(&mp_user_profile->ca_mag_factors);
			// Schedule update to the user profile.
			user_profile_store();
			break;
		}

		case IRT_MSG_SUBPAGE_MAGNET_TYPE:
		{
			if (calibration_is_active())
			{
				LOG("[MAIN] on_set_parameter: Ignoring magnet_type during calibration.\r\n");
				break;
			}
			uint8_t mag_type = buffer[IRT_MSG_PAGE2_DATA_INDEX];
			if (mag_type > (uint8_t)MAG_TYPE_SMALL_17MM)
			{
				LOG("[MAIN] on_set_parameter: Invalid magnet_type:%u\r\n", mag_type);
				break;
			}
			mp_user_profile->ca_mag_factors.magnet_type = mag_type;
			mp_user_profile->ca_mag_factors.version     = MAG_CAL_VERSION;
			LOG("[MAIN] on_set_parameter magnet_type:%u\r\n", mag_type);
			magnet_init(&mp_user_profile->ca_mag_factors);
			user_profile_store();
			break;
		}

		case IRT_MSG_SUBPAGE_ANT_CHANNELS:
		{
			if (calibration_is_active())
			{
				LOG("[MAIN] on_set_parameter: Ignoring ant_channels during calibration.\r\n");
				break;
			}
			uint8_t mask = buffer[IRT_MSG_PAGE2_DATA_INDEX];
			if (!irt_ant_channels_mask_is_valid(mask))
			{
				LOG("[MAIN] on_set_parameter: Invalid ant_channels mask:0x%02x\r\n", mask);
				break;
			}
			uint16_t next_settings = mp_user_profile->settings;
			if (irt_ant_channels_apply_mask(mp_user_profile->settings, mask, &next_settings))
			{
				mp_user_profile->settings = next_settings;
				uint32_t err_code = user_profile_store();
				if (err_code != NRF_SUCCESS)
				{
					LOG("[MAIN] on_set_parameter: user_profile_store err:0x%08lx\r\n",
						(unsigned long)err_code);
				}
				(void)err_code;
			}
			LOG("[MAIN] on_set_parameter ant_channels mask:0x%02x settings:0x%04x\r\n",
				mask, mp_user_profile->settings);
			ant_sp_set_enabled(irt_ant_sp_setting_enabled(mp_user_profile->settings));
			ant_ctrl_set_enabled(irt_ant_ctrl_setting_enabled(mp_user_profile->settings));
			break;
		}

		case IRT_MSG_SUBPAGE_BLE_CPS:
		{
			if (calibration_is_active())
			{
				LOG("[MAIN] on_set_parameter: Ignoring ble_cps during calibration.\r\n");
				break;
			}
			uint8_t val = buffer[IRT_MSG_PAGE2_DATA_INDEX];
			if (!irt_ble_cps_value_is_valid(val))
			{
				LOG("[MAIN] on_set_parameter: Invalid ble_cps value:0x%02x\r\n", val);
				break;
			}
			uint16_t next_settings = mp_user_profile->settings;
			if (irt_ble_cps_apply_setting(mp_user_profile->settings, val, &next_settings))
			{
				mp_user_profile->settings = next_settings;
				uint32_t err_code = user_profile_store();
				if (err_code != NRF_SUCCESS)
				{
					LOG("[MAIN] on_set_parameter: user_profile_store err:0x%08lx\r\n",
						(unsigned long)err_code);
				}
				(void)err_code;
			}
			LOG("[MAIN] on_set_parameter ble_cps val:%u settings:0x%04x\r\n",
				val, mp_user_profile->settings);
			ble_ant_set_cps_enabled(irt_ble_cps_setting_enabled(mp_user_profile->settings));
			break;
		}

		case IRT_MSG_SUBPAGE_PAUSE:
		{
			if (calibration_is_active())
			{
				LOG("[MAIN] on_set_parameter: Ignoring pause during calibration.\r\n");
				break;
			}
			uint8_t val = buffer[IRT_MSG_PAGE2_DATA_INDEX];
			if (val == 1u)
			{
				enter_forced_pause(false, true);
			}
			else if (val == 0u)
			{
				exit_forced_pause(true);
			}
			else
			{
				LOG("[MAIN] on_set_parameter: Invalid pause value:0x%02x\r\n", val);
			}
			break;
		}

		case IRT_MSG_SUBPAGE_RAW_STREAM:
		{
			if (calibration_is_active())
			{
				LOG("[MAIN] on_set_parameter: Ignoring raw_stream during calibration.\r\n");
				break;
			}
			uint8_t flags = buffer[IRT_MSG_PAGE2_DATA_INDEX];
			if ((flags & (uint8_t)~RAW_STREAM_FLAGS_VALID_MASK) != 0u)
			{
				LOG("[MAIN] on_set_parameter: Invalid raw_stream flags:0x%02x\r\n", flags);
				break;
			}
			if (flags != 0u && !ble_ant_admin_is_notify_enabled())
			{
				LOG("[MAIN] on_set_parameter: Ignoring raw_stream enable without BLE Admin notify.\r\n");
				break;
			}
			m_raw_stream_idle_ticks = 0u;
			if ((flags & RAW_STREAM_FLAG_TICKS) != 0u)
			{
				speed_tick_stream_start();
			}
			else
			{
				speed_tick_stream_stop();
			}
			if ((flags & RAW_STREAM_FLAG_ACCEL) != 0u)
			{
				(void)accelerometer_stream_start();
			}
			else
			{
				if (accelerometer_stream_stop())
				{
					// Restoring normal mode re-entered MMA8652FC WAKE state (81.6 s ASLP_COUNT).
					// Reload WDT so MMA8652FC reaches SLEEP before WDT expires (closes late explicit-stop race).
					WDT_RELOAD();
				}
			}
			LOG("[MAIN] on_set_parameter raw_stream flags:0x%02x\r\n", flags);
			break;
		}

		case IRT_MSG_SUBPAGE_ANT_ERG_DIAG:
		{
			if (calibration_is_active())
			{
				LOG("[MAIN] on_set_parameter: Ignoring ant_erg_diag during calibration.\r\n");
				break;
			}
			uint8_t val = buffer[IRT_MSG_PAGE2_DATA_INDEX];
			if (!irt_ant_erg_diag_value_is_valid(val))
			{
				LOG("[MAIN] on_set_parameter: Invalid ant_erg_diag value:0x%02x\r\n", val);
				break;
			}
			uint16_t next_settings = mp_user_profile->settings;
			if (irt_ant_erg_diag_apply_setting(mp_user_profile->settings, val, &next_settings))
			{
				mp_user_profile->settings = next_settings;
				uint32_t err_code = user_profile_store();
				if (err_code != NRF_SUCCESS)
				{
					LOG("[MAIN] on_set_parameter: user_profile_store err:0x%08lx\r\n",
						(unsigned long)err_code);
				}
				(void)err_code;
			}
			LOG("[MAIN] on_set_parameter ant_erg_diag val:%u settings:0x%04x\r\n",
				val, mp_user_profile->settings);
			break;
		}

		default:
			LOG("[MAIN] on_set_parameter: Invalid setting, skipping. \r\n");
			return;
	}
}

/**@brief	Called when a charge status has been indicated.
 *
 */
static void on_charge_status(irt_charger_status_t status)
{
	LOG("[MAIN] on_charge_status: %i\r\n", status);

	switch  (status)
	{
		case BATTERY_CHARGING:
			set_front_led_override(LED_CHARGING);
			break;

		case BATTERY_CHARGE_COMPLETE:
			set_front_led_override(LED_CHARGED);
			break;

		default:
			set_front_led_override(LED_NOT_CHARGING);
			break;
	}
}

/**@brief	Called when the result of the battery is determined.
 *
 */
static void on_battery_result(uint16_t battery_level)
{
	LOG("[MAIN] on_battery_result %i, ticks: %i \r\n",
			battery_level, m_battery_start_ticks);

	bool prior_warning = m_battery_warning_active;
	__asm__ volatile("" ::: "memory");

	m_current_state.battery_status = battery_status(battery_level,
	                                                m_battery_start_ticks,
	                                                prior_warning);
	__asm__ volatile("" ::: "memory");

	// Re-reads m_battery_warning_active inside battery_warning_led_step() in case
	// on_charge_status() preempted battery_status().
	battery_led_action_t action = battery_warning_led_step(
		m_current_state.battery_status.status,
		m_current_state.battery_status.coarse_volt,
		SHUTDOWN_VOLTS,
		peripheral_plugged_in(),
		&m_battery_warning_active);

	switch (action)
	{
		case BATTERY_LED_LOW:
			// Blink a warning.
			led_set(LED_BATT_LOW);
			break;

		case BATTERY_LED_CRITICAL_SHUTDOWN:
			// Set the servo to HOME position.
			on_resistance_off();

			// Indicate and then shut down.
			led_set(LED_BATT_CRITICAL);

			// Critical battery level.
			LOG("[MAIN] on_battery_result critical low battery coarse volts: %i, powering down.\r\n",
					m_current_state.battery_status.coarse_volt);
			nrf_delay_ms(3000);
			on_power_down(true);
			break;

		case BATTERY_LED_WARN_LOW_POWER:
			// Set the servo to HOME position.
			on_resistance_off();

			// Blink a warning.
			led_set(LED_BATT_WARN);

			// Critical battery level.
			LOG("[MAIN] on_battery_result critical low battery coarse volts: %i, displaying warning.\r\n",
					m_current_state.battery_status.coarse_volt);

			// Turn all extra power off.
			peripheral_low_power_set();
			break;

		case BATTERY_LED_POWER_ON:
			led_set(LED_POWER_ON);
			break;

		case BATTERY_LED_NONE:
		default:
			break;
	}
}

static void cal_led_cb(bool active)
{
	led_set(active ? LED_CALIBRATION_ENTER : LED_CALIBRATION_EXIT);
}

static void cal_magnet_updated_cb(void)
{
	magnet_init(&mp_user_profile->ca_mag_factors);
}

static const calibration_ops_t m_cal_ops = {
	.hold_servo           = resistance_calibration_hold,
	.is_servo_moving      = pwm_is_moving,
	.get_last_speed_event = speed_last_event_get,
	.get_drum_delta_t     = power_drum_delta_t_get,
	.store_profile        = user_profile_store,
	.on_led               = cal_led_cb,
	.on_magnet_updated    = cal_magnet_updated_cb
};

/**@brief	When the display requests calibration start, abort, or unsupported zero-offset reject.
 *
 */
static void on_request_calibration(uint8_t action, bool skip_warmup)
{
	switch ((calibration_rx_action_e)action)
	{
		case CAL_RX_START_MAG_OFF:
			WDT_RELOAD();
			on_raw_stream_stop();
			m_forced_pause = false;
			m_ble_forced_pause = false;
			calibration_request_start(CAL_MODE_MAG_OFF, skip_warmup);
			break;

		case CAL_RX_START_MAG_ON:
			WDT_RELOAD();
			on_raw_stream_stop();
			m_forced_pause = false;
			m_ble_forced_pause = false;
			calibration_request_start(CAL_MODE_MAG_ON, skip_warmup);
			break;

		case CAL_RX_REJECT_ZERO_OFFSET:
			calibration_request_reject_zero_offset(m_current_state.temp);
			break;

		case CAL_RX_ABORT:
			calibration_request_abort();
			break;

		default:
			break;
	}
}

/**@brief	Configures chip power options.
 *
 * @note	Note this must happen after softdevice is enabled.
 */
static void config_dcpower()
{
	uint32_t err_code;

    // Enabling constant latency as indicated by PAN 11 "HFCLK: Base current with HFCLK
    // running is too high" found at Product Anomaly document found at
    // https://www.nordicsemi.com/eng/Products/Bluetooth-R-low-energy/nRF51822/#Downloads
    //
    // @note This setting will ensure correct behavior when routing TIMER events through
    //       PPI and low power mode simultaneously.
    // NRF_POWER->TASKS_CONSTLAT = 1; // Use sd call as the sd is enabled.
    err_code = sd_power_mode_set(NRF_POWER_MODE_CONSTLAT);
    APP_ERROR_CHECK(err_code);

	// Forces a reset if power drops below 2.7v.
	//NRF_POWER->POFCON = POWER_POFCON_POF_Enabled | POWER_POFCON_THRESHOLD_V27;
    err_code = sd_power_pof_threshold_set(NRF_POWER_THRESHOLD_V27);
    APP_ERROR_CHECK(err_code);

    err_code = sd_power_pof_enable(SD_POWER_POF_ENABLE);
    APP_ERROR_CHECK(err_code);

    // Configure the DCDC converter to save battery.
    // This shows now appreciable difference, see https://devzone.nordicsemi.com/question/5980/dcdc-and-softdevice/
    //err_code = sd_power_dcdc_mode_set(NRF_POWER_DCDC_MODE_AUTOMATIC);
	//err_code = sd_power_dcdc_mode_set(NRF_POWER_DCDC_MODE_OFF);
    //APP_ERROR_CHECK(err_code);
}


/**@brief	Check if there is a reset reason and log if enabled.
 */
static uint32_t check_reset_reason()
{
	uint32_t reason, gpreg;

	// Read both reset reason and retention register before clearing either or entering WDT SYSTEMOFF.
	reason = NRF_POWER->RESETREAS;
	gpreg  = NRF_POWER->GPREGRET;

	// Capture boot diagnostics into .NoInit RAM before clearing registers.
	boot_diag_init(reason, gpreg);

	// Reset the battery clock ONLY if the reset reason was NOT from an
	// interrupt or watch dog timer.
	if ( ((POWER_RESETREAS_OFF_Msk | POWER_RESETREAS_DOG_Msk) & reason) == 0)
	{
		// Reset the battery clock.
		m_battery_start_ticks = 0;
	}

	LOG("[MAIN]:Battery Ticks: %i\r\n", m_battery_start_ticks);

	#ifdef ENABLE_DEBUG_LOG
	{
		const irt_boot_diag_t * p_diag = boot_diag_get();
		LOG("[MAIN]:boot_diag count=%u reason=0x%.2x err=0x%.8lx line=%u file=0x%.4x\r\n",
				(unsigned int)p_diag->boot_count,
				(unsigned int)p_diag->reset_reason,
				(unsigned long)p_diag->last_error_code,
				(unsigned int)p_diag->last_line_num,
				(unsigned int)p_diag->last_file_hash);
	}
	#endif

	// Clear error bit from GPREGRET while preserving any other bits.
	if (gpreg & IRT_GPREG_ERROR)
	{
		LOG("[MAIN]:check_reset_reason Resetting from previous error.\r\n");
		NRF_POWER->GPREGRET = gpreg & ~IRT_GPREG_ERROR;
	}

	if (reason > 0)
	{
		// Clear the reason by writing 1 bit.
		NRF_POWER->RESETREAS = reason;
		LOG("[MAIN]:Reset reason: %#08lx\r\n", reason);

		// If reset from the WDT, we timed out from no activity or system hang.
		if (reason & POWER_RESETREAS_DOG_Msk)
		{
			LOG("[MAIN] WDT timeout caused reset, enabling interrupts and shutting down.\r\n");

			// Initialize the status LEDs, which ensures they are off.
			led_init();

			// Inspect live PIN_SHAKE before deciding whether bare-metal TWI1 restore is needed.
			nrf_gpio_cfg_input(PIN_SHAKE, NRF_GPIO_PIN_NOPULL);
			nrf_delay_us(5u);
			bool enable_shake_wake = true;

			// Only touch MMA8652FC if 0xF9 FIFO streaming left it dirty or PIN_SHAKE is LOW.
			// On normal idle WDT sleep, MMA8652FC is already in SLEEP with PIN_SHAKE HIGH.
			if (accelerometer_stream_was_dirty() || (nrf_gpio_pin_read(PIN_SHAKE) == 0u))
			{
				enable_shake_wake = accelerometer_restore_wakeup_for_sleep();
			}

			// Enable interrupts that will wake the system since retained registers are reset on WDT reset.
			peripheral_wakeup_set(enable_shake_wake);

			// Shut the system down.
			NRF_POWER->SYSTEMOFF = 1;
		}

		if (reason & POWER_RESETREAS_OFF_Msk)
		{
			// Reset was because of a SENSE input, print out the current state.
			LOG("[MAIN] Pins: %u\r\n", NRF_GPIO->IN);
		}
	}
	else
	{
		//  A "cold" start, first time after the battery was unplugged.
		LOG("[MAIN]:Normal power on.\r\n");
	}

	// Guard against rapid consecutive fault reboot loops (HardFault, app_error_handler, LOCKUP):
	// enter SYSTEMOFF before wdt_init()/peripheral_init()/s310_init() to protect servo, battery,
	// and flash (holding PIN_PBSW on wake still enters bootloader DFU cleanly).
	if (boot_diag_rapid_fault_limit_reached())
	{
		LOG("[MAIN] Rapid fault reboot loop detected, entering SYSTEMOFF.\r\n");
		led_init();
		accelerometer_bare_standby_for_sleep();
		peripheral_wakeup_set(false);
		NRF_POWER->SYSTEMOFF = 1;
	}

	return reason;
}

static volatile bool m_sd_evt_scheduled = false;

static void coalesced_sd_evt_get(void * p_event_data, uint16_t event_size)
{
	UNUSED_PARAMETER(p_event_data);
	APP_ERROR_CHECK_BOOL(event_size == 0);
	m_sd_evt_scheduled = false;
	__asm__ volatile("" ::: "memory");
	intern_softdevice_events_execute();
}

static uint32_t coalesced_sd_evt_schedule(void)
{
	if (m_sd_evt_scheduled)
	{
		return NRF_SUCCESS;
	}

	uint32_t err_code = app_sched_event_put(NULL, 0, coalesced_sd_evt_get);
	if (err_code == NRF_SUCCESS)
	{
		m_sd_evt_scheduled = true;
	}
	return err_code;
}

/**@brief	Initializes the Nordic Softdevice.  This must be done before
 * 			initializing ANT/BLE or calling any softdevice functions.
 */
static void s310_init()
{
	uint32_t err_code;
	static uint32_t ble_evt_buffer[CEIL_DIV(BLE_STACK_EVT_MSG_BUF_SIZE, sizeof(uint32_t))];

	// Initialize SoftDevice with coalesced scheduler callback so SWI2 bursts occupy at most 1 slot.
	err_code = softdevice_handler_init(NRF_CLOCK_LFCLKSRC_RC_250_PPM_4000MS_CALIBRATION,
	                                   ble_evt_buffer,
	                                   sizeof(ble_evt_buffer),
	                                   coalesced_sd_evt_schedule);
	APP_ERROR_CHECK(err_code);

    // Subscribe for system events.
    err_code = softdevice_sys_evt_handler_set(sys_evt_dispatch);
    APP_ERROR_CHECK(err_code);
}

/**@brief Power manager.
 */
void power_manage(void)
{
    uint32_t err_code;

    err_code = sd_app_evt_wait();
    APP_ERROR_CHECK(err_code);
}

/*----------------------------------------------------------------------------
 * Main program functions
 * ----------------------------------------------------------------------------*/

/**@brief Application main function.
 */
int main(void)
{
	// Initialize default remote serial number.
	m_ant_ctrl_remote_ser_no = 0;

	// Initialize debug logging if enabled.
	debug_init();

	LOG("**********************************************************************\r\n");
	LOG("[MAIN]:Starting ANT+ id: %i, firmware: %s, serial: %#.8x \r\n",
			ANT_DEVICE_NUMBER, SW_REVISION, SERIAL_NUMBER);
	LOG("[MAIN]:Features: %i, addr:%#.8x\r\n", *FEATURES, FEATURES);
	LOG("**********************************************************************\r\n");

	// Determine what the reason for startup is and log appropriately.
	check_reset_reason();

	// Initialize the watchdog timer.
	wdt_init();

    // Initialize the scheduler, make sure to init before timers.
	scheduler_init();

	// Initialize timers.
	timers_init();

	// Peripheral interrupt event handlers.
	static peripheral_evt_t on_peripheral_handlers = {
		on_button_pbsw,
		on_accelerometer,
		on_power_plug,
		on_battery_result,
		on_charge_status
	};

	// Initialize connected peripherals (temp, accelerometer, buttons, etc..).
	peripheral_init(&on_peripheral_handlers);

	// ANT+, BLE event handlers.
	static ant_ble_evt_handlers_t ant_ble_handlers = {
		on_ble_connected,
		on_ble_disconnected,
		on_ble_timeout,
		on_ble_advertising,
		on_ble_uart,
		on_set_resistance,
		on_ant_ctrl_command,
		on_enable_dfu_mode,
		on_set_parameter,
		on_request_calibration,
		on_bp_power_data,
		on_toggle_bg_scanning,
		on_blink_led,
		on_ftms_command,
		is_forced_pause_active,
		on_raw_stream_stop
	};

	// Initialize and enable the softdevice.
	s310_init();

	// Configure the chip's power options (after sd enabled).
	config_dcpower();

	// Initializes the Bluetooth and ANT stacks.
	ble_ant_set_context(&m_current_state);
	ble_ant_init(&ant_ble_handlers);

	// Initialize the user profile.
	mp_user_profile = user_profile_get();

	// Initialize the magnet module.
	magnet_init(&mp_user_profile->ca_mag_factors);

	// Initiate first battery read before resistance_init() pulses the servo.
	battery_read_start();

	// Initialize resistance module and initial values.
	mp_resistance_state = resistance_init(PIN_SERVO_SIGNAL, mp_user_profile, 
		&m_current_state);

	// Initialize module to read speed from flywheel.
	speed_init(PIN_FLYWHEEL, mp_user_profile);

	// Initialize power module with user profile.
	power_init(mp_user_profile);

	// Initialize spin-down calibration engine.
	calibration_init(mp_user_profile, &m_cal_ops);

	// Wait for the initial NCT75 one-shot conversion (armed in temperature_init(), <=60 ms)
	// before starting timers so t=0 telemetry has a valid PCB temperature without starving timers.
	nrf_delay_ms(60);
	m_current_state.temp = temperature_read();

	// Begin advertising and receiving ANT messages.
	ble_ant_start();

	// Start the main loop for reporting ble services.
	application_timers_start();

	// Initialize and listen for bike power, if possible.
	bike_power_init(mp_user_profile->power_meter_ant_id);

	LOG("[MAIN]:Initialization done.\r\n");

    // Enter main loop
    for (;;)
    {
		app_sched_execute();
		ble_ant_erg_diag_poll();
		raw_stream_drain_ticks(false);
    	power_manage();
    }
}
