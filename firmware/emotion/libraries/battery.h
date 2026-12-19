/*
Battery

Copyright (c) Inside Ride Technologies, LLC 2013
All rights reserved.
*/

#ifndef BATTERY_H
#define BATTERY_H

#include "boards.h"	// Included for status pins.
#include "irt_common.h"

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

// Begins a read of the battery voltage.
void battery_read_start(void);

/**@brief	Converts millivolt reading into status structure.
 */
irt_battery_status_t battery_status(uint16_t millivolts, uint32_t operating_time);

// Reads the charger status.
// TODO: Connect this with PPI to one of the LEDs.
irt_charger_status_t battery_charge_status(void);

/**@brief	Starts or stops the battery charge process.
 */
void battery_charge_set(bool turn_on);

// Enables the Analog to Digital Converter and registers a callback for results. 
void battery_init(uint8_t pin_battery_enable, uint8_t pin_charge_stop, on_battery_result_t on_battery_result);

#endif // BATTERY_H
