/* Copyright (c) 2013 Inside Ride Technologies, LLC. All Rights Reserved.
*/

#include <stdbool.h>
#include <stdint.h>
#include "stdio.h"
#include <stddef.h>
#include <math.h>
#include "string.h"
#include "app_util.h"
#include "ant_bike_power.h"
#include "ant_parameters.h"
#include "ant_interface.h"
#include "ant_error.h"
#include "app_error.h"
#include "nordic_common.h"
#include "irt_common.h"
#include "irt_peripheral.h"
#include "speed_event_fifo.h"
#include "ctf_power.h"
#include "debug.h"

#define POWER_PAGE_INTERLEAVE_COUNT			5u
#define EXTRA_INFO_PAGE_INTERLEAVE_COUNT	8u
#define MANUFACTURER_PAGE_INTERLEAVE_COUNT	121u
#define PRODUCT_PAGE_INTERLEAVE_COUNT		242u
#define BATTERY_PAGE_INTERLEAVE_COUNT		61u

#define EVENT_COUNT_INDEX               1u                  /**< Index of the event count field in the power-only main data page. */
#define PEDAL_POWER_INDEX               2u                  /**< Index of the pedal power field in the power-only main data page. */
#define INSTANT_CADENCE_INDEX           3u                  /**< Index of the instantaneous cadence field in the power-only main data page. */
#define ACCUM_POWER_LSB_INDEX    		4u                  /**< Index of the accumulated power LSB field in the power-only main data page. */
#define ACCUM_POWER_MSB_INDEX    		5u                  /**< Index of the accumulated power MSB field in the power-only main data page. */
#define INSTANT_POWER_LSB_INDEX         6u                  /**< Index of the instantaneous power LSB field in the power-only main data page. */
#define INSTANT_POWER_MSB_INDEX         7u                  /**< Index of the instantaneous power MSB field in the power-only main data page. */

// Standard Wheel Torque Main Data Page (0x11)
#define WHEEL_TICKS_INDEX				2u
#define	WHEEL_PERIOD_LSB_INDEX			4u
#define	WHEEL_PERIOD_MSB_INDEX			5u
#define ACCUM_TORQUE_LSB_INDEX			6u
#define ACCUM_TORQUE_MSB_INDEX			7u

#define ANT_BP_CHANNEL_TYPE          0x00                   /**< Channel Type RX. */
#define ANT_BP_DEVICE_TYPE           0x0B                   /**< Channel ID device type. */
#define ANT_BP_TRANS_TYPE            0x00 					/**< Transmission Type. */
#define ANT_BP_MSG_PERIOD            0x1FF6                 /**< Message Periods, decimal 8182 (~4.00Hz) data is transmitted every 8182/32768 seconds. */
#define ANT_BP_EXT_ASSIGN            0	                    /**< ANT Ext Assign. */

// Battery Status page.
#define ANT_BAT_ID_INDEX		 	 2
#define ANT_BAT_TIME_LSB_INDEX	 	 3
#define ANT_BAT_TIME_INDEX	 	 	 4
#define ANT_BAT_TIME_MSB_INDEX	 	 5
#define ANT_BAT_FRAC_VOLT_INDEX	 	 6
#define ANT_BAT_DESC_INDEX	 	 	 7

#define ANT_BURST_MSG_ID_SET_RESISTANCE	0x48									/** Message ID used when setting resistance via an ANT BURST. */
#define ANT_BURST_MSG_ID_SET_POSITIONS	0x59									/** Message ID used when setting servo button stop positions via an ANT BURST. */
#define ANT_BURST_MSG_ID_SET_MAGNET_CA	0x60									/** Message ID used when setting magnet calibration via an ANT BURST. */

#define BP_TS_SHIFT						4u										// Shift 20-bit 1/2048 s -> 16-bit 1/128 s (exact 512 s wrap)
#define BP_TS_HZ						128u
#define BP_WINDOW_TOL_TICKS				8u										// +62.5 ms tolerance for ANT jitter
#define BP_MAX_STALE_TICKS				(2u * BP_TS_HZ)							// 2.0 s max age since newest PM packet
#define BP_MAX_GAP_TICKS				(8u * BP_TS_HZ)							// 8.0 s gap triggers FIFO auto-reset

static inline uint16_t bp_now_128(void)
{
	return (uint16_t)((timestamp_get() & 0xFFFFFu) >> BP_TS_SHIFT);
}

/**@brief Debug logging for module.
 *
 */
#ifdef ENABLE_DEBUG_LOG
#define BP_LOG debug_log
#else
#define BP_LOG(...)
#endif // ENABLE_DEBUG_LOG

/**@brief Callback to invoke when power data arrives.
 *
 */
static bp_evt_handler_t m_on_bp_power_data;

/**@brief Standard Bike Power Only page structure.
 *
 */
typedef struct 
{
	uint8_t			page_number;
	uint8_t			event_count;
	uint8_t			pedal_power;
	uint8_t			instant_cadence;
	uint8_t			accum_power_lsb;
	uint8_t			accum_power_msb;
	uint8_t			instant_power_lsb;
	uint8_t			instant_power_msb;	
} ant_bp_standard_power_only_t;

typedef struct
{
	uint8_t 		event_count;
	uint16_t 		accum_power;
	uint16_t		timestamp_128;
} power_event_t;

typedef enum
{
	BP_CH_STATE_IDLE = 0u,		// Channel unassigned / closed
	BP_CH_STATE_ASSIGNED,		// Channel assigned & configured, ready for ant_bp_rx_start()
	BP_CH_STATE_OPEN,			// Channel open (searching or tracking)
	BP_CH_STATE_CLOSING			// sd_ant_channel_close() issued; awaiting EVENT_CHANNEL_CLOSED
} bp_ch_state_e;

/**@brief Maintain a buffer of events.
 *
 */
static power_event_t m_power_only_buffer[SPEED_EVENT_CACHE_SIZE];
static event_fifo_t m_power_only_fifo;
static uint16_t m_ctf_last_rx_128 = 0u;
static uint16_t m_ant_power_meter_id = 0; // tracks when a power meter is connected.
static uint8_t m_last_power_page[8] = { 0xFF }; // buffer for holding last power message received.
static uint8_t m_ch_state = BP_CH_STATE_IDLE;
static bool m_pending_reopen = false;
static bool m_pending_start = false;
static uint16_t m_pending_device_id = 0u;

/**@brief	Clears the buffer holding the last power message.
 * 
 */
static void resetLastPowerPage()
{
	memset(m_last_power_page, 0xFF, 
		sizeof(uint8_t) * sizeof(m_last_power_page));
}

static void bp_reset_rx_data(void)
{
	m_ant_power_meter_id = 0u;
	resetLastPowerPage();
	ctf_clear();
	m_ctf_last_rx_128 = 0u;
	ant_bp_avg_power_reset();
}

static uint32_t bp_channel_configure(uint16_t device_id);
static uint32_t bp_channel_open_now(void);

/**@brief Parses ant data page to combine bits for power in watts.
 *
 */
static int16_t GetWatts(uint8_t msb, uint8_t lsb)
{
	//									    LSB MSB
	// Example Tx: [10][44][FF][5A][2C][4B][1B][01] // 283 watts
	int16_t watts = msb << 8 | lsb;
	return  watts;
}

/**@brief Ask ANT for the channelID & raises an event that the power meter
 * 		  was found, if device id > 0.
 *
 */
static uint32_t GetPowerMeterId() 
{
	uint8_t channelType, transmissionType;
	uint32_t err_code = sd_ant_channel_id_get(ANT_BP_RX_CHANNEL, 
		&m_ant_power_meter_id, &channelType, &transmissionType);

	APP_ERROR_CHECK(err_code);
	
	BP_LOG("[BP] Got Power Meter ANT ID: %i!\r\n", m_ant_power_meter_id);

	if (m_ant_power_meter_id > 0) {
		// Channel ID message, which means we've connected.
		// Make a callback here which sets irt_context_t.power_meter_paired = true;
		m_on_bp_power_data( BP_MSG_DEVICE_CONNECTED, m_ant_power_meter_id );
		BP_LOG("[BP] DEVICE CONNECTED!\r\n");
	}

	return err_code;
}

/**@brief	Calculates average power in watts between two events.
 *
 */
static float CalcAveragePower(power_event_t first, power_event_t last)
{
	// Deltas between first and last events (unsigned subtraction handles rollover exactly).
	uint8_t event_count = (uint8_t)(last.event_count - first.event_count);
	float average_power = 0.0f;

	//
	// Only calculate power if events have occurred, otherwise return last power reading.
	//
	if (event_count == 0)
	{
		ant_bp_standard_power_only_t* p_page = (ant_bp_standard_power_only_t*)m_last_power_page;
		average_power = GetWatts(p_page->instant_power_msb, p_page->instant_power_lsb);
		BP_LOG("[BP] CalcAveragePower:: %i events, %i first.accum_power, average: %i\r\n",
			event_count, first.accum_power, (int16_t)average_power);
	}
	else
	{
		uint16_t accum_power = (uint16_t)(last.accum_power - first.accum_power);

		// Calculate average power.
		average_power = (float)accum_power / (float)event_count;
	}

	return average_power;
}


static void HandleStandardPowerOnlyPage(uint8_t* p_payload)
{
	power_event_t event;
	uint16_t now_128 = bp_now_128();

	// If switching from a CTF PM to a standard Page 0x10 PM without disconnect, clear CTF latch.
	if (ctf_power_in_use())
	{
		ctf_clear();
		m_ctf_last_rx_128 = 0u;
	}

	// Auto-reset FIFO if a long RF dropout / pause exceeded BP_MAX_GAP_TICKS.
	if (m_power_only_fifo.count > 0u)
	{
		power_event_t* p_newest = (power_event_t*)speed_event_fifo_get(&m_power_only_fifo);
		uint16_t gap_ticks = (uint16_t)(now_128 - p_newest->timestamp_128);
		if (gap_ticks > BP_MAX_GAP_TICKS)
		{
			ant_bp_avg_power_reset();
		}
	}

	// Parse page.
	ant_bp_standard_power_only_t* p_page = (ant_bp_standard_power_only_t*)p_payload;
	memset(&event, 0, sizeof(event));
	event.event_count   = p_page->event_count;
	event.accum_power   = (uint16_t)GetWatts(p_page->accum_power_msb, p_page->accum_power_lsb);
	event.timestamp_128 = now_128;

	// Add to the queue for later averaging.
	speed_event_fifo_put(&m_power_only_fifo, (uint8_t*)&event);

	// Make a copy of the last power page.
	memcpy((uint8_t*)m_last_power_page, (uint8_t*)p_page, sizeof(m_last_power_page));

	// Raise event with instantnew power in watts.
	m_on_bp_power_data(BP_MSG_POWER_DATA,
		GetWatts(p_page->instant_power_msb, p_page->instant_power_lsb));
}

static void HandleCTFPage(uint8_t* p_payload)
{
	int16_t watts;
	ant_bp_ctf_t* p_page = (ant_bp_ctf_t*)p_payload;
	uint16_t now_128 = bp_now_128();

	// Ignore repeated coasting pages where neither event_count nor timestamp advanced.
	if (!ctf_is_new_main_page(p_page))
	{
		return;
	}

	// Auto-reset CTF FIFO after >8.0 s gap to prevent 32.768 s 16-bit timestamp aliasing.
	if (ctf_power_in_use() && ctf_avg_power_samples() > 0u)
	{
		uint16_t gap_ticks = (uint16_t)(now_128 - m_ctf_last_rx_128);
		if (gap_ticks > BP_MAX_GAP_TICKS)
		{
			ctf_avg_power_reset();
		}
	}

	m_ctf_last_rx_128 = now_128;
	if (ctf_set_main_page(p_page) && ctf_get_power(&watts) == CTF_SUCCESS)
	{
		m_on_bp_power_data(BP_MSG_POWER_DATA, watts);
	}
}

static void HandleCTFOffset(uint8_t* p_payload)
{
	ant_bp_ctf_calibration_t* p_page = (ant_bp_ctf_calibration_t*)p_payload;
	ctf_set_calibration_page(p_page);
	// We're getting calibration data, so there is no power.
	m_on_bp_power_data(BP_MSG_POWER_DATA, 0);
}

/**@brief Returns the connected power meter ID or 0 if not connected.
 *
 */
uint16_t ant_bp_power_meter_id_get()
{
	return m_ant_power_meter_id;
}

/**@brief Invoked when a event occurs on the ant_bp channel.
 *
 */
void ant_bp_rx_handle(ant_evt_t * p_ant_evt)
{
	ANT_MESSAGE* p_mesg = (ANT_MESSAGE*)p_ant_evt->evt_buffer;

	switch (p_ant_evt->event)
	{
		case EVENT_RX_SEARCH_TIMEOUT:
		case EVENT_RX_FAIL_GO_TO_SEARCH:
			if (m_ch_state != BP_CH_STATE_OPEN)
			{
				break;
			}
			// Timed out looking for a power meter.
			bp_reset_rx_data();
			if (m_on_bp_power_data != NULL)
			{
				m_on_bp_power_data(BP_MSG_DEVICE_SEARCH_TIME_OUT, 0);
			}
			BP_LOG("[BP] SEARCH TIMEOUT!\r\n");
			break;

		case EVENT_CHANNEL_CLOSED:
		{
			uint8_t hw_status = STATUS_ASSIGNED_CHANNEL;
			if (m_ch_state == BP_CH_STATE_OPEN &&
				sd_ant_channel_status_get(ANT_BP_RX_CHANNEL, &hw_status) == NRF_SUCCESS &&
				(hw_status == STATUS_SEARCHING_CHANNEL || hw_status == STATUS_TRACKING_CHANNEL))
			{
				// Stale queued EVENT_CHANNEL_CLOSED from a prior session; new channel is actively open.
				break;
			}

			bool should_reopen = m_pending_reopen;
			bool should_start  = m_pending_start;
			uint16_t reopen_id = m_pending_device_id;

			m_pending_reopen = false;
			m_pending_start = false;
			m_pending_device_id = 0u;

			bp_reset_rx_data();
			BP_LOG("[BP] CHANNEL CLOSED!\r\n");

			if (should_reopen)
			{
				// Channel is now STATUS_ASSIGNED_CHANNEL; reconfigure and reopen for the queued PM ID.
				m_ch_state = BP_CH_STATE_ASSIGNED;
				uint32_t err = bp_channel_configure(reopen_id);
				if (err == NRF_SUCCESS && should_start)
				{
					err = bp_channel_open_now();
				}
				if (err != NRF_SUCCESS)
				{
					m_ch_state = BP_CH_STATE_IDLE;
					(void)sd_ant_channel_unassign(ANT_BP_RX_CHANNEL);
					if (m_on_bp_power_data != NULL)
					{
						m_on_bp_power_data(BP_MSG_DEVICE_CLOSED, 0);
					}
				}
			}
			else
			{
				m_ch_state = BP_CH_STATE_IDLE;
				(void)sd_ant_channel_unassign(ANT_BP_RX_CHANNEL);
				if (m_on_bp_power_data != NULL)
				{
					m_on_bp_power_data(BP_MSG_DEVICE_CLOSED, 0);
				}
			}
			break;
		}

		case EVENT_RX:
			// Drop any queued RX frames arriving after a close was requested or while idle.
			if (m_ch_state != BP_CH_STATE_OPEN)
			{
				break;
			}

			// If this is the first message, grab the power meter Id.
			if (m_ant_power_meter_id == 0) 
			{
				GetPowerMeterId();
			}

			// Switch on page number.
			switch (p_mesg->ANT_MESSAGE_aucPayload[0])
			{
				case ANT_BP_PAGE_CALIBRATION:
					// Try to parse CTF offset.
					HandleCTFOffset(p_mesg->ANT_MESSAGE_aucPayload);
					break;

				case ANT_BP_PAGE_STANDARD_POWER_ONLY:
					HandleStandardPowerOnlyPage(p_mesg->ANT_MESSAGE_aucPayload);
					break;

				case ANT_BP_PAGE_CTF_MAIN:
					// Calculate power based on Crank Torque Frequency.
					HandleCTFPage(p_mesg->ANT_MESSAGE_aucPayload);
					break;

				default:
					/*
					BP_LOG("[BP]:unrecognized message [%.2x][%.2x][%.2x][%.2x][%.2x][%.2x][%.2x][%.2x][%.2x]\r\n",
							p_mesg->ANT_MESSAGE_aucPayload[0],
							p_mesg->ANT_MESSAGE_aucPayload[1],
							p_mesg->ANT_MESSAGE_aucPayload[2],
							p_mesg->ANT_MESSAGE_aucPayload[3],
							p_mesg->ANT_MESSAGE_aucPayload[4],
							p_mesg->ANT_MESSAGE_aucPayload[5],
							p_mesg->ANT_MESSAGE_aucPayload[6],
							p_mesg->ANT_MESSAGE_aucPayload[7],
							p_mesg->ANT_MESSAGE_aucPayload); */
					break;
			}
			break;

		default:
			break;
	}
}

/**@brief	Close & unassign if the channel is open or in use.
 *          S310 closes open ANT channels asynchronously; unassign happens on EVENT_CHANNEL_CLOSED.
 *
 */
uint32_t ant_bp_rx_close()
{
	uint8_t status = STATUS_UNASSIGNED_CHANNEL;
	uint32_t err;
	
	// Cancel any deferred reopen and clear stale power meter state immediately.
	m_pending_reopen = false;
	m_pending_start = false;
	m_pending_device_id = 0u;
	bp_reset_rx_data();

	err = sd_ant_channel_status_get(ANT_BP_RX_CHANNEL, &status);
	if (err != NRF_SUCCESS)
	{
		BP_LOG("[BP] Error getting bp channel status: %lu\r\n", (unsigned long)err);
		return err;
	}

	switch (status)
	{
		case STATUS_SEARCHING_CHANNEL:
		case STATUS_TRACKING_CHANNEL:
			if (m_ch_state != BP_CH_STATE_CLOSING)
			{
				BP_LOG("[BP] Closing previously opened bp channel (status=%u).\r\n", status);
				err = sd_ant_channel_close(ANT_BP_RX_CHANNEL);
				if (err == NRF_ANT_ERROR_CHANNEL_IN_WRONG_STATE)
				{
					// Channel may have closed asynchronously right before sd_ant_channel_close().
					if (sd_ant_channel_status_get(ANT_BP_RX_CHANNEL, &status) == NRF_SUCCESS)
					{
						if (status == STATUS_ASSIGNED_CHANNEL)
						{
							(void)sd_ant_channel_unassign(ANT_BP_RX_CHANNEL);
							m_ch_state = BP_CH_STATE_IDLE;
							return NRF_SUCCESS;
						}
						if (status == STATUS_UNASSIGNED_CHANNEL)
						{
							m_ch_state = BP_CH_STATE_IDLE;
							return NRF_SUCCESS;
						}
					}
					BP_LOG("[BP] Close returned WRONG_STATE with status=%u\r\n", status);
					return err;
				}
				else if (err != NRF_SUCCESS)
				{
					BP_LOG("[BP] Error closing previously opened bp channel: %lu\r\n",
						(unsigned long)err);
					return err;
				}
			}
			// Wait asynchronously for EVENT_CHANNEL_CLOSED; never recurse or busy-wait.
			m_ch_state = BP_CH_STATE_CLOSING;
			break;
			
		case STATUS_ASSIGNED_CHANNEL:
			BP_LOG("[BP] Unassigning previously used bp channel.\r\n");
			err = sd_ant_channel_unassign(ANT_BP_RX_CHANNEL);
			if (err != NRF_SUCCESS) 
			{
				BP_LOG("[BP] Error unassigning previously used bp channel: %lu.\r\n",
					(unsigned long)err);
				return err;
			}
			m_ch_state = BP_CH_STATE_IDLE;
			break;

		case STATUS_UNASSIGNED_CHANNEL:
			m_ch_state = BP_CH_STATE_IDLE;
			break;

		default:
			// do nothing if the channel status is not one of the above states.
			BP_LOG("[BP] Unexpected channel state: %u.\r\n", status);	
			m_ch_state = BP_CH_STATE_IDLE;
			break;
	}

	// If we got this far, it was a success.
	return NRF_SUCCESS;
}

static uint32_t bp_channel_configure(uint16_t device_id)
{
	uint8_t status = STATUS_UNASSIGNED_CHANNEL;
	uint32_t err_code = sd_ant_channel_status_get(ANT_BP_RX_CHANNEL, &status);
	if (err_code != NRF_SUCCESS)
	{
		return err_code;
	}

	if (status == STATUS_UNASSIGNED_CHANNEL)
	{
		err_code = sd_ant_channel_assign(ANT_BP_RX_CHANNEL,
		                                 ANT_BP_CHANNEL_TYPE,
		                                 ANTPLUS_NETWORK_NUMBER,
		                                 ANT_BP_EXT_ASSIGN);
		if (err_code != NRF_SUCCESS)
		{
			return err_code;
		}
	}
	else if (status != STATUS_ASSIGNED_CHANNEL)
	{
		return NRF_ANT_ERROR_CHANNEL_IN_WRONG_STATE;
	}

	err_code = sd_ant_channel_id_set(ANT_BP_RX_CHANNEL,
	                                 device_id,
	                                 ANT_BP_DEVICE_TYPE,
	                                 ANT_BP_TRANS_TYPE);
	if (err_code != NRF_SUCCESS)
	{
		return err_code;
	}

	#define LOW_PRI_SEARCH_TIMEOUT         	0xFE	// 2.5s * 254 = ~10.6 minutes cooperative LP search
	#define HI_PRI_SEARCH_TIMEOUT 			0x00	// Disabled: avoids 7.5s exclusive RX blackout of BLE adv

	// Search cooperatively at low priority so BLE advertising and ANT+ FE-C stay uninterrupted.
	err_code = sd_ant_channel_low_priority_rx_search_timeout_set(ANT_BP_RX_CHANNEL, LOW_PRI_SEARCH_TIMEOUT);
	if (err_code != NRF_SUCCESS)
	{
		return err_code;
	}

	err_code = sd_ant_channel_rx_search_timeout_set(ANT_BP_RX_CHANNEL, HI_PRI_SEARCH_TIMEOUT);
	if (err_code != NRF_SUCCESS)
	{
		return err_code;
	}

	err_code = sd_ant_channel_radio_freq_set(ANT_BP_RX_CHANNEL, ANTPLUS_RF_FREQ);
	if (err_code != NRF_SUCCESS)
	{
		return err_code;
	}

	err_code = sd_ant_channel_period_set(ANT_BP_RX_CHANNEL, ANT_BP_MSG_PERIOD);
	if (err_code != NRF_SUCCESS)
	{
		return err_code;
	}

	m_ch_state = BP_CH_STATE_ASSIGNED;
	BP_LOG("[BP] Attempting to open Bike Power channel with ANT device id: %i\r\n",
		device_id);

	return NRF_SUCCESS;
}

static uint32_t bp_channel_open_now(void)
{
	uint32_t err_code = sd_ant_channel_open(ANT_BP_RX_CHANNEL);
	if (err_code == NRF_SUCCESS)
	{
		m_ch_state = BP_CH_STATE_OPEN;
		ant_bp_avg_power_reset();
	}
	else
	{
		BP_LOG("[BP] Error opening bp channel: %lu\r\n", (unsigned long)err_code);
	}
	return err_code;
}

/**@brief Initialize the module with callback and power meter device id to search for.
 *
 */
uint32_t ant_bp_rx_init(bp_evt_handler_t on_bp_power_data, uint16_t device_id)
{
    uint32_t err_code;
    
	// Assign callback for when resistance message is processed.	
    m_on_bp_power_data = on_bp_power_data;
    
	// Because this function can be called multiple times with new power meter connections,
	// close any previous use first (asynchronously if currently open).
	err_code = ant_bp_rx_close();
	if (err_code != NRF_SUCCESS)
	{
		return err_code;
	}

	if (m_ch_state == BP_CH_STATE_CLOSING)
	{
		// Defer reconfiguration/open until S310 delivers EVENT_CHANNEL_CLOSED.
		m_pending_reopen = true;
		m_pending_start = false;
		m_pending_device_id = device_id;
		BP_LOG("[BP] Deferring Bike Power init for ANT device id: %u\r\n", device_id);
		return NRF_SUCCESS;
	}

	return bp_channel_configure(device_id);
}

/**@brief Opens the channel and begins to search.
 *
 */
void ant_bp_rx_start(void)
{
	if (m_ch_state == BP_CH_STATE_CLOSING)
	{
		if (m_pending_reopen)
		{
			m_pending_start = true;
			ant_bp_avg_power_reset();
		}
		return;
	}

	if (m_ch_state != BP_CH_STATE_ASSIGNED)
	{
		BP_LOG("[BP] Ignoring ant_bp_rx_start in state %u\r\n", (unsigned)m_ch_state);
		return;
	}

	(void)bp_channel_open_now();
}

void ant_bp_avg_power_reset()
{
	// Initialize fifo for collecting power events to average.
	m_power_only_fifo = speed_event_fifo_init((uint8_t*)m_power_only_buffer, 
		sizeof(power_event_t));

	if (ctf_power_in_use())
	{
		ctf_avg_power_reset();
	}
}

uint8_t ant_bp_avg_power_samples(void)
{
	return ctf_power_in_use() ? ctf_avg_power_samples() : m_power_only_fifo.count;
}

/**@brief Calculates time-windowed average power and metadata over the requested period.
 *
 */
bool ant_bp_avg_power_window(uint8_t seconds, ant_bp_avg_result_t* p_result)
{
	if (p_result == NULL)
	{
		return false;
	}

	memset(p_result, 0, sizeof(*p_result));

	if (seconds == 0u)
	{
		return false;
	}

	uint16_t now_128 = bp_now_128();

	if (ctf_power_in_use())
	{
		uint8_t count = ctf_avg_power_samples();
		if (count < 2u)
		{
			return false;
		}

		uint16_t age_ticks = (uint16_t)(now_128 - m_ctf_last_rx_128);
		if (age_ticks > BP_MAX_STALE_TICKS)
		{
			return false;
		}

		float avg_watts = 0.0f;
		float span_s = 0.0f;
		if (!ctf_get_average_power_window(seconds, &avg_watts, &span_s))
		{
			return false;
		}

		p_result->avg_watts    = avg_watts;
		p_result->span_s       = span_s;
		p_result->age_s        = (float)age_ticks / (float)BP_TS_HZ;
		p_result->sample_count = count;
		p_result->valid        = true;
		return true;
	}

	uint8_t count = m_power_only_fifo.count;
	if (count < 2u)
	{
		return false;
	}

	power_event_t* p_current = (power_event_t*)speed_event_fifo_get(&m_power_only_fifo);
	uint16_t age_ticks = (uint16_t)(now_128 - p_current->timestamp_128);
	if (age_ticks > BP_MAX_STALE_TICKS)
	{
		return false;
	}

	uint8_t clamped_sec = (seconds > 10u) ? 10u : seconds;
	uint16_t target_ticks = (uint16_t)clamped_sec * BP_TS_HZ;
	uint16_t max_ticks = (uint16_t)(target_ticks + BP_WINDOW_TOL_TICKS);
	uint16_t fallback_max_ticks = (uint16_t)(target_ticks + BP_TS_HZ);

	power_event_t* p_best = NULL;
	uint16_t best_dt = 0u;

	for (uint8_t i = 1u; i < count; i++)
	{
		power_event_t* p_cand = (power_event_t*)speed_event_fifo_oldest(&m_power_only_fifo, i);
		uint16_t dt = (uint16_t)(p_current->timestamp_128 - p_cand->timestamp_128);

		if (dt <= max_ticks)
		{
			if (dt >= best_dt)
			{
				best_dt = dt;
				p_best = p_cand;
			}
		}
		else if (i == 1u && dt <= fallback_max_ticks)
		{
			best_dt = dt;
			p_best = p_cand;
		}
		else
		{
			break;
		}
	}

	if (p_best == NULL || best_dt == 0u)
	{
		return false;
	}

	p_result->avg_watts    = CalcAveragePower(*p_best, *p_current);
	p_result->span_s       = (float)best_dt / (float)BP_TS_HZ;
	p_result->age_s        = (float)age_ticks / (float)BP_TS_HZ;
	p_result->sample_count = count;
	p_result->valid        = true;

	BP_LOG("[BP] %i:%i, %i:%i (dt:%u)\r\n",
		p_best->event_count, p_current->event_count,
		p_best->accum_power, p_current->accum_power,
		(unsigned int)best_dt);

	return true;
}

/**@brief Calculates average power for the period in seconds.
 *
 */
float ant_bp_avg_power(uint8_t seconds)
{
	ant_bp_avg_result_t result;
	if (!ant_bp_avg_power_window(seconds, &result))
	{
		return 0.0f;
	}

	#ifdef ENABLE_DEBUG_LOG
	static float last_average_power = 0.0f;
	if (last_average_power != result.avg_watts)
	{
		BP_LOG("[BP] last_average_power: %i, average_power: %i\r\n",
			(uint16_t)last_average_power, (uint16_t)result.avg_watts);
		last_average_power = result.avg_watts;
	}
	#endif

	return result.avg_watts;
}
