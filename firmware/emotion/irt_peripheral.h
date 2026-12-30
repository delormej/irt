#ifndef IRT_PERIPHERAL_H__
#define IRT_PERIPHERAL_H__

#include <stdbool.h>
#include <stdint.h>
#include "battery.h"
#include "irt_button.h"

#define APP_TIMER_PRESCALER         0   /**< Value of the RTC1 PRESCALER register. */
#define APP_TIMER_MAX_TIMERS        6   /**< Maximum number of simultaneously created timers. */
#define APP_TIMER_OP_QUEUE_SIZE     8   /**< Size of timer operation queues. */
#define APP_GPIOTE_MAX_USERS        3	/**< Maximum number of users of the GPIOTE handler. */

// Number of ticks per second.
// RTC1 is based on a 32.768khz crystal, or in other words it oscillates
// 32768 times per second.  The PRESCALER determines how often a tick gets
// 32768 times per second.  The PRESCALER determins how often a tick gets
// counted.  With a prescaler of 0, there are 32,768 ticks in 1 second
// 1/2048th of a second would be 16 ticks (32768/2048)
// # of 2048th's would then be ticks / 16.
#define	TICK_FREQUENCY	(32768 / (NRF_RTC1->PRESCALER + 1))

typedef struct peripheral_evt_s
{
	void (*on_button_pbsw)(press_delay_e press_delay);
	void (*on_accelerometer_evt)(void);
	void (*on_power_plug)(bool plugged_in);
	void (*on_battery_result)(uint16_t battery_level);
	void (*on_charge_status)(irt_charger_status_t status);
} peripheral_evt_t;

/**@brief	Sets the pins to wake the device from sleep.
 *
 * @param[in] enable_shake_wake  When true, arms PIN_SHAKE SENSE_Low only if PIN_SHAKE currently
 *                               reads HIGH (prevents immediate SYSTEMOFF wake loops).
 */
void peripheral_wakeup_set(bool enable_shake_wake);
void peripheral_init(peripheral_evt_t *p_on_peripheral_evt);
void peripheral_powerdown(bool accelerometer_off);

/**@brief Returns true if the ac adapter is plugged in, otherwise false.
 *
 */
bool peripheral_plugged_in(void);

/**@brief	Cuts power to all non-critical components.
 *
 */
void peripheral_low_power_set(void);

/**@brief	Turn J7-6 power on/off.
 */
void peripheral_aux_pwr_set(bool turn_on);

/**@brief 	Returns the count of 1/2048th seconds (2048 per second) since the
 *			the counter started.
 *
 * @note	This value rolls over at 32 seconds.
 */
uint32_t timestamp_get(void);

/**@brief	Returns raw 24-bit NRF_RTC1->COUNTER (32,768 Hz, 30.517 us/LSB).
 */
uint32_t timestamp_raw_rtc1_get(void);

#endif // IRT_PERIPHERAL_H__
