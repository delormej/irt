/*
Battery

Copyright (c) Inside Ride Technologies, LLC 2013
All rights reserved.
*/

#ifndef BATTERY_H
#define BATTERY_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "boards.h"	// Included for status pins.
#include "irt_common.h"

#define BATTERY_NEW_MV          7900u
#define BATTERY_GOOD_MV         7600u
#define BATTERY_OK_MV           7300u
#define BATTERY_OK_RECOVERY_MV  7350u
#define BATTERY_CRITICAL_MV     6800u
#define BATTERY_DEFER_MAX_TICKS 40u

#define ADC_REF_VOLTAGE_IN_MILLIVOLTS        1200                           /**< Reference voltage (in milli volts) used by ADC while doing conversion. */
#define ADC_PRE_SCALING_COMPENSATION         3                              /**< The ADC is configured to use VDD with 1/3 prescaling as input. And hence the result of conversion is to be multiplied by 3 to get the actual value of the battery voltage.*/

/**@brief Macro to convert the result of ADC conversion in millivolts.
 *
 * @param[in]	ADC_VALUE   ADC result.
 * @retval     	Result converted to millivolts.
 * @notes		The current resistor values will multiply the battery voltage by 0.4
 * 				giving a voltage of 3.36 volts for a fully charged 8.4 volt battery.
 * 				Dividing by 1/3 (pre-scalar) should yield 1120 millivolts for a fully
 * 				charged battery which is about 93% of the 1.2 volt band gap reference.
 * 				100% charged (8.4v) should result in 238 returned from ADC.
 */
#define ADC_RESULT_IN_MILLI_VOLTS(ADC_VALUE)\
        (((((((uint32_t)(ADC_VALUE)) * ADC_REF_VOLTAGE_IN_MILLIVOLTS) / 255u) * ADC_PRE_SCALING_COMPENSATION) * 5u) / 2u)

/* Battery status indicators, uses 2 GPIO pins combined to get status.
 *
 * 10k pull-up resistor is on these pins so: 1 == "OFF",  0 == "ON"
 *
 * 	2 bits (MSB)	(LSB)
 * 			STAT2	STAT1
			0		1				Charge complete
			1		0				Charge-in-progress
			1		1				Charge suspend, timer fault, overvoltage, sleep mode, battery absent
 */
typedef enum
{
	BATTERY_CHARGE_NONE			= 0u,	// No battery charger is present.
	BATTERY_CHARGE_COMPLETE		= 1u,
	BATTERY_CHARGING			= 2u,
	BATTERY_CHARGE_OFF			= 3u
} irt_charger_status_t;

/**@brief Returns true if battery charger is off.
 */
#define BATTERY_CHARGER_IS_OFF 			(battery_charge_status() == BATTERY_CHARGE_OFF)

typedef void (*on_battery_result_t)(uint16_t battery_level);

/**@brief	Battery statuses defined in ANT spec for common page 0x82.
 */
typedef enum 
{
	BAT_NEW = 0x01,
	BAT_GOOD,
	BAT_OK,
	BAT_LOW,
	BAT_CRITICAL,
	BAT_INVALID = 0x07
} irt_battery_level_t;

typedef enum
{
	BATTERY_LED_NONE = 0,
	BATTERY_LED_POWER_ON,
	BATTERY_LED_LOW,
	BATTERY_LED_CRITICAL_SHUTDOWN,
	BATTERY_LED_WARN_LOW_POWER
} battery_led_action_t;

typedef struct
{
	bool pending;
	uint8_t ticks;
} battery_defer_state_t;

// Begins a read of the battery voltage.
void battery_read_start(void);

/**@brief	Converts millivolt reading into status structure with optional recovery hysteresis.
 */
irt_battery_status_t battery_status(uint16_t millivolts, uint32_t operating_time, bool prior_warning);

/**@brief	Updates the battery warning latch and returns the front-LED action to apply.
 */
battery_led_action_t battery_warning_led_step(uint8_t status,
                                              uint8_t coarse_volt,
                                              uint8_t shutdown_volts,
                                              bool plugged_in,
                                              volatile bool *p_warning_active);

/**@brief	Clears battery warning front-LED ownership when another state takes over.
 */
static inline void battery_warning_clear(volatile bool *p_warning_active)
{
	if (p_warning_active != NULL)
	{
		*p_warning_active = false;
	}
}

/**@brief	Handles a periodic sensor read tick; returns true to start ADC read immediately.
 */
bool battery_defer_on_sensor_tick(battery_defer_state_t *p_state, bool servo_moving);

/**@brief	Handles a 4 Hz tick for deferred battery reads; returns true to flush pending read.
 */
bool battery_defer_on_4hz_tick(battery_defer_state_t *p_state, bool servo_moving);

// Reads the charger status.
// TODO: Connect this with PPI to one of the LEDs.
irt_charger_status_t battery_charge_status(void);

/**@brief	Starts or stops the battery charge process.
 */
void battery_charge_set(bool turn_on);

// Enables the Analog to Digital Converter and registers a callback for results. 
void battery_init(uint8_t pin_battery_enable, uint8_t pin_charge_stop, on_battery_result_t on_battery_result);

#endif // BATTERY_H
