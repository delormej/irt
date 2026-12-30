#ifndef ACCELEROMETER_H
#define ACCELEROMETER_H

#define ACCELEROMETER_SRC_FF_MT			0x04
#define ACCELEROMETER_SRC_WAKE_SLEEP	0x80

typedef struct
{
	uint8_t mode;
	uint8_t source;
	uint8_t data;
	uint8_t out_y_lsb;
	uint8_t out_y_msb;
} accelerometer_data_t;

/**@brief Initializes I2C Two wire interface (TWI) and addresses the MMA8652FC 
 * 				accelerometer.
 */ 
void accelerometer_init(void);

/**@brief Resets all settings to default; disables all interrupts and puts device in standby mode. */
bool accelerometer_reset(void);

/**@brief Puts the accelerometer in standby mode. */
void accelerometer_standby(void);

/**@brief Clears and returns the interrupt source of the last event. */
uint8_t accelerometer_src(void);

uint32_t accelerometer_data_get(accelerometer_data_t* p_data);

/**@brief Starts opt-in 50 Hz F_READ=1 circular FIFO capture mode (0xF9) using non-fatal TWI. */
bool accelerometer_stream_start(void);

/**@brief Stops FIFO capture and restores normal wake/sleep accelerometer config (non-fatal TWI). */
void accelerometer_stream_stop(void);

/**@brief Returns true when 50 Hz FIFO streaming mode is active. */
bool accelerometer_stream_is_enabled(void);

/**@brief Drains 12..16 fore-aft 8-bit samples from FIFO into a 0xF9 packet (stack I2C buf).
 * @return Encoded packet length (4..20), or 0 if not ready / TWI error.
 */
uint8_t accelerometer_stream_poll(uint8_t out_pkt[20]);

/**@brief SoftDevice-free write-only restore of MMA8652FC wake-on-motion before SYSTEMOFF
 *        (safe to invoke from check_reset_reason() on WDT reset before s310_init()).
 */
void accelerometer_restore_wakeup_for_sleep(void);

#endif // ACCELEROMETER_H
