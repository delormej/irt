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

/**@brief Starts opt-in 50 Hz F_READ=1 circular FIFO capture mode (0xF9) using non-fatal TWI.
 *        Idempotent when already enabled (preserves FIFO and sequence counter).
 */
bool accelerometer_stream_start(void);

/**@brief Stops FIFO capture and restores normal wake/sleep accelerometer config (non-fatal TWI).
 * @return true if streaming was active and normal mode was restored (caller should reload WDT
 *         so MMA8652FC has a full 300 s window to enter SLEEP before WDT reset).
 */
bool accelerometer_stream_stop(void);

/**@brief Marks FIFO capture stopped and clears the .NoInit dirty marker without TWI traffic
 *        (for power-down paths that immediately invoke accelerometer_reset()).
 */
void accelerometer_stream_mark_stopped(void);

/**@brief Returns true when 50 Hz FIFO streaming mode is active. */
bool accelerometer_stream_is_enabled(void);

/**@brief Returns true when .NoInit RAM indicates 0xF9 streaming left MMA8652FC modified
 *        (e.g. WDT reset fired while 0xF9 was active).
 */
bool accelerometer_stream_was_dirty(void);

/**@brief Drains up to 16 fore-aft 8-bit samples from FIFO into a 0xF9 packet when
 *        at least min_samples (clamped >= 1) are queued (stack I2C buf, non-fatal TWI).
 * @return Encoded packet length (5..20), or 0 if not ready / TWI error.
 */
uint8_t accelerometer_stream_poll_min(uint8_t out_pkt[20], uint8_t min_samples);

/**@brief Drains 12..16 fore-aft 8-bit samples from FIFO into a 0xF9 packet (stack I2C buf).
 * @return Encoded packet length (16..20), or 0 if not ready / TWI error.
 */
uint8_t accelerometer_stream_poll(uint8_t out_pkt[20]);

/**@brief SoftDevice-free bare-metal TWI1 restore of MMA8652FC to non-ASLP HPF Transient
 *        wake-on-motion before SYSTEMOFF (safe from check_reset_reason() before s310_init()).
 * @return true if wake-on-motion is active and PIN_SHAKE reads HIGH (safe to arm SENSE_Low);
 *         false if fallback to STANDBY ran or PIN_SHAKE is still LOW (do not arm PIN_SHAKE wake).
 */
bool accelerometer_restore_wakeup_for_sleep(void);

/**@brief SoftDevice-free bare-metal TWI1 reset + STANDBY with all interrupts disabled
 *        (used by rapid-fault loop breaker before SYSTEMOFF so only PIN_PBSW wakes).
 */
void accelerometer_bare_standby_for_sleep(void);

#ifdef UNIT_TEST
void test_accel_set_dirty_magic_raw(uint32_t raw_magic);
#endif

#endif // ACCELEROMETER_H
