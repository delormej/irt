/* Copyright (c) 2013 Inside Ride Technologies, LLC. All Rights Reserved.
 */

#include <stdbool.h>
#include <stdint.h>
#include "ant_bike_speed.h"
#include "ant_interface.h"
#include "ble_ant.h"
#include "nrf_error.h"
#include "irt_common.h"
#include "irt_ant_channels.h"
#include "app_error.h"
#include "debug.h"

#define MSG_PAGE_CHANGE			4u
#define MSG_MANUFACTURER		65u
#define MSG_PRODUCT				130u

/**@brief Debug logging for module.
 *
 */
#ifdef ENABLE_DEBUG_LOG
#define BS_LOG debug_log
#else
#define BS_LOG(...)
#endif // ENABLE_DEBUG_LOG

typedef struct ant_sp_page_s {
	uint8_t page_number:7;
	uint8_t page_change:1;
	uint8_t reserved1;
	uint8_t reserved2;
	uint8_t reserved3;
	uint8_t event_time_lsb;
	uint8_t event_time_msb;
	uint8_t rev_count_lsb;
	uint8_t rev_count_msb;
} ant_sp_page_t;

static ant_sp_page_t page = {
		.page_change = 0,
		.page_number = 0,
		.reserved1 = 0xFF,
		.reserved2 = 0xFF,
		.reserved3 = 0xFF,
		.event_time_lsb = 0,
		.event_time_msb = 0,
		.rev_count_lsb = 0,
		.rev_count_msb = 0
};
static uint8_t message_count = 0;
static volatile uint8_t m_ch_flags = 0u;

static bool ch_is_state_active(void)
{
    uint8_t status = 0u;
    if (sd_ant_channel_status_get(ANT_SP_TX_CHANNEL, &status) != NRF_SUCCESS)
    {
        return false;
    }
    uint8_t state = status & STATUS_CHANNEL_STATE_MASK;
    return (state == STATUS_SEARCHING_CHANNEL) || (state == STATUS_TRACKING_CHANNEL);
}

static bool ch_is_state_closed(void)
{
    uint8_t status = 0u;
    if (sd_ant_channel_status_get(ANT_SP_TX_CHANNEL, &status) != NRF_SUCCESS)
    {
        return false;
    }
    uint8_t state = status & STATUS_CHANNEL_STATE_MASK;
    return (state == STATUS_ASSIGNED_CHANNEL) || (state == STATUS_UNASSIGNED_CHANNEL);
}

static bool ch_is_state_assigned(void)
{
    uint8_t status = 0u;
    if (sd_ant_channel_status_get(ANT_SP_TX_CHANNEL, &status) != NRF_SUCCESS)
    {
        return false;
    }
    return (status & STATUS_CHANNEL_STATE_MASK) == STATUS_ASSIGNED_CHANNEL;
}

static void ch_do_open(void)
{
    uint32_t err_code = sd_ant_channel_open(ANT_SP_TX_CHANNEL);
    bool err_ok = (err_code == NRF_SUCCESS);
    bool err_wrong_state = (err_code == (NRF_ANT_ERROR_CHANNEL_IN_WRONG_STATE));
    bool hw_active = err_wrong_state ? ch_is_state_active() : false;

    if (!err_ok)
    {
        BS_LOG("[BS] open err: 0x%08lx\r\n", (unsigned long)err_code);
    }

    uint8_t flags = m_ch_flags;
    ant_aux_ch_on_open_result(&flags, err_ok, err_wrong_state, hw_active);
    m_ch_flags = flags;
    __asm__ volatile("" ::: "memory");
}

static void ch_do_close(void)
{
    uint32_t err_code = sd_ant_channel_close(ANT_SP_TX_CHANNEL);
    bool err_ok = (err_code == NRF_SUCCESS);
    bool err_wrong_state = (err_code == (NRF_ANT_ERROR_CHANNEL_IN_WRONG_STATE));
    bool hw_closed = err_wrong_state ? ch_is_state_closed() : false;

    if (!err_ok)
    {
        BS_LOG("[BS] close err: 0x%08lx\r\n", (unsigned long)err_code);
    }

    uint8_t flags = m_ch_flags;
    ant_aux_ch_on_close_result(&flags, err_ok, err_wrong_state, hw_closed);
    m_ch_flags = flags;
    __asm__ volatile("" ::: "memory");
}

/**@brief	Initialize the speed channel.
 *
 */
void ant_sp_tx_init(void)
{
    uint32_t err_code;

    m_ch_flags = 0u;
    __asm__ volatile("" ::: "memory");

    err_code = sd_ant_channel_assign(ANT_SP_TX_CHANNEL,
                                     ANT_SP_CHANNEL_TYPE,
                                     ANTPLUS_NETWORK_NUMBER,
                                     ANT_SP_EXT_ASSIGN);
    APP_ERROR_CHECK(err_code);

    err_code = sd_ant_channel_id_set(ANT_SP_TX_CHANNEL,
                                     ANT_DEVICE_NUMBER,
                                     ANT_SP_DEVICE_TYPE,
                                     ANT_SP_TRANS_TYPE);
    APP_ERROR_CHECK(err_code);

    err_code = sd_ant_channel_radio_freq_set(ANT_SP_TX_CHANNEL, ANTPLUS_RF_FREQ);
    APP_ERROR_CHECK(err_code);

    err_code = sd_ant_channel_period_set(ANT_SP_TX_CHANNEL, ANT_SP_MSG_PERIOD);
    APP_ERROR_CHECK(err_code);

    BS_LOG("[BS] ant_sp_tx_init bike speed initialized.\r\n");
}

void ant_sp_set_enabled(bool enable)
{
    uint8_t flags = m_ch_flags;
    ant_aux_action_e action = ant_aux_ch_request(&flags, enable);
    m_ch_flags = flags;
    __asm__ volatile("" ::: "memory");

    if (enable && (action == ANT_AUX_ACT_NONE) && ((flags & ANT_AUX_FLAG_CLOSING) != 0u))
    {
        if (ch_is_state_assigned())
        {
            flags = (uint8_t)(m_ch_flags & (uint8_t)~ANT_AUX_FLAG_CLOSING);
            m_ch_flags = flags;
            __asm__ volatile("" ::: "memory");
            action = ANT_AUX_ACT_OPEN;
        }
    }

    if (action == ANT_AUX_ACT_OPEN)
    {
        ch_do_open();
    }
    else if (action == ANT_AUX_ACT_CLOSE)
    {
        ch_do_close();
    }
}

bool ant_sp_is_enabled(void)
{
    return ant_aux_ch_is_tx_ready(m_ch_flags);
}

void ant_sp_rx_handle(ant_evt_t * p_ant_evt)
{
    if (p_ant_evt == NULL)
    {
        return;
    }

    if (p_ant_evt->event == EVENT_CHANNEL_CLOSED)
    {
        uint8_t flags = m_ch_flags;
        ant_aux_action_e action = ant_aux_ch_on_closed_event(&flags);
        m_ch_flags = flags;
        __asm__ volatile("" ::: "memory");
        if (action == ANT_AUX_ACT_OPEN)
        {
            ch_do_open();
        }
    }
}

/**@brief	Opens the channel to start sending speed data.
 *
 */
void ant_sp_tx_start(void)
{
    ant_sp_set_enabled(true);
}

/**@brief	Closes the channel to stop sending speed data.
 *
 */
void ant_sp_tx_stop(void)
{
    ant_sp_set_enabled(false);
}

/**@brief	Sends the required ANT speed message.
 *			Determines when to send MANUF and PROD pages.
 */
uint32_t ant_sp_tx_send(uint16_t event_time_1024, uint16_t cum_rev_count)
{
	uint32_t err_code;

	if (!ant_sp_is_enabled())
	{
		return NRF_SUCCESS;
	}

	// Toggle page change every 4th message.
	if (message_count % MSG_PAGE_CHANGE == 0)
	{
		page.page_change = ~page.page_change;
	}

	if (message_count % MSG_PRODUCT == 0)
	{
		// Send product page.
		page.page_number = 0x03;
		page.reserved1 = HW_REVISION;
		page.reserved2 = SW_REVISION_MAJ;
		page.reserved3 = LOW_BYTE(MODEL_NUMBER);	// Truncate to fit.
	}
	else if (message_count % MSG_MANUFACTURER == 0)
	{
		 // Send manufacturer page.
		page.page_number = 0x02;
		page.reserved1 = LOW_BYTE(MANUFACTURER_ID);
		page.reserved2 = LOW_BYTE(SERIAL_NUMBER >> 16);
		page.reserved3 = HIGH_BYTE(SERIAL_NUMBER >> 16);
	}
	else
	{
		// Send default page 0.
		page.page_number = 0;
		page.reserved1 = 0xFF;
		page.reserved2 = 0xFF;
		page.reserved3 = 0xFF;
	}

	// Always send this payload.
	page.event_time_lsb = LOW_BYTE(event_time_1024);
	page.event_time_msb = HIGH_BYTE(event_time_1024);
	page.rev_count_lsb = LOW_BYTE(cum_rev_count);
	page.rev_count_msb = HIGH_BYTE(cum_rev_count);

	err_code = sd_ant_broadcast_message_tx(ANT_SP_TX_CHANNEL, TX_BUFFER_SIZE, (uint8_t*)&page);

	/*
	 uint8_t* p_page = (uint8_t)&page;
	 BS_LOG("[BS] [%.2x][%.2x][%.2x][%.2x][%.2x][%.2x][%.2x][%.2x]\r\n",
			p_page[0],
			p_page[1],
			p_page[2],
			p_page[3],
			p_page[4],
			p_page[5],
			p_page[6],
			p_page[7]); */

	if (ANT_ERROR_AS_WARN(err_code) ||
		err_code == (NRF_ANT_ERROR_CHANNEL_IN_WRONG_STATE) ||
		err_code == (NRF_ANT_ERROR_CHANNEL_NOT_OPENED))
	{
		BS_LOG("[BS] ant_sp_tx_send WARN: 0x%08lx\r\n", (unsigned long)err_code);
		err_code = NRF_SUCCESS;
	}

	message_count++;

	return err_code;
}
