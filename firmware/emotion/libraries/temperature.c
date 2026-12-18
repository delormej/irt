/*
 * Driver for the NCT75 temperature sensor.
 *
 *  Created on: Feb 8, 2014
 *      Author: jasondel
 */
#include "temperature.h"
#include "twi_master.h"

/* Interrupt Macros */
#define _BIT(x)					(0x01 << x)

#define NCT75_I2C_ADDRESS 		0x48
#define NCT75_WRITE				(NCT75_I2C_ADDRESS << 1)	// 0x3A
#define NCT75_READ				(NCT75_WRITE | 0x1)			// 0x3B

/* Bit fields */
#define NCT75_ONE_SHOT_CONFIG	_BIT(5)		// Configuration Register bit for One shot
#define NCT75_SHUTDOWN			_BIT(0)		// Configuration Register bit for Shutdown

/* Register Map for the NCT75. */
enum {
	REGNCT75_STORED_TEMP = 0x00,	// Read-only register.
	REGNCT75_CONFIG,
	REGNCT75_THYST,
	REGNCT75_TOS,
	REGNCT75_ONE_SHOT
};


static float m_last_temp = 0.0f;

static bool temperature_trigger_oneshot(void)
{
	uint8_t buffer[2] = { REGNCT75_ONE_SHOT, 0x00u };
	return twi_master_transfer(NCT75_WRITE,
							   buffer,
							   sizeof(buffer),
							   true);
}

/* Configures single shot mode for power savings.
 * In single-shot device is powered down and wakes only when asked for temp.
 * */
void temperature_init(void)
{
	uint8_t buffer[2];
	buffer[0] = REGNCT75_CONFIG;
	buffer[1] = NCT75_ONE_SHOT_CONFIG;

	twi_master_transfer(NCT75_WRITE,
						buffer,
						sizeof(buffer),
						true);

	// Arm initial one-shot conversion; read later after startup so we don't block.
	(void)temperature_trigger_oneshot();
}

void temperature_shutdown(void)
{
	uint8_t buffer[2];
	buffer[0] = REGNCT75_CONFIG;
	buffer[1] = NCT75_SHUTDOWN;

	twi_master_transfer(NCT75_WRITE,
						buffer,
						sizeof(buffer),
						true);
}

// Reads the completed 12-bit temperature value and arms the next one-shot conversion (0 ms blocking).
float temperature_read(void)
{
	uint8_t reg = REGNCT75_STORED_TEMP;
	uint8_t buffer[2] = { 0u, 0u };

	bool ok = twi_master_transfer(NCT75_WRITE,
								  &reg,
								  sizeof(reg),
								  false);
	if (ok)
	{
		ok = twi_master_transfer(NCT75_READ,
								 buffer,
								 sizeof(buffer),
								 true);
	}

	if (ok)
	{
		// Combine two bytes and align to 12-bit two's complement (0.0625 C/LSB).
		uint16_t value = (uint16_t)(((uint16_t)buffer[0] << 4) | (buffer[1] >> 4));
		int16_t signed_value = (value & 0x0800u)
			? (int16_t)(value | 0xF000u)
			: (int16_t)value;
		m_last_temp = (float)signed_value / 16.0f;
	}

	(void)temperature_trigger_oneshot();

	return m_last_temp;
}
