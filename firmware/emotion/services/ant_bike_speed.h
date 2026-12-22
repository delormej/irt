/* Copyright (c) 2014 Inside Ride Technologies, LLC. All Rights Reserved.
*/

#ifndef ANT_BIKE_SPEED_H__
#define ANT_BIKE_SPEED_H__

#include <stdbool.h>
#include "ant_parameters.h"
#include "ant_stack_handler_types.h"

#define ANT_SP_CHANNEL_TYPE          CHANNEL_TYPE_MASTER_TX_ONLY                /**< Channel Type TX-only (0x50). */
#define ANT_SP_DEVICE_TYPE           0x7B                                       /**< Channel ID device type. */
#define ANT_SP_TRANS_TYPE            0x01 										/**< Transmission Type. */
#define ANT_SP_MSG_PERIOD            0x1FB6                                     /**< Message Periods, decimal 8118  */
#define ANT_SP_EXT_ASSIGN            0	                                        /**< ANT Ext Assign. */

/**@brief	Initialize the speed channel.
 *
 */
void ant_sp_tx_init(void);

/**@brief	Opens the channel to start sending speed data.
 *
 */
void ant_sp_tx_start(void);

/**@brief	Closes the speed channel to stop sending speed data.
 *
 */
void ant_sp_tx_stop(void);

/**@brief	Enables or disables the ANT+ bike speed channel idempotently.
 */
void ant_sp_set_enabled(bool enable);

/**@brief	Returns true when the bike speed channel is desired and open.
 */
bool ant_sp_is_enabled(void);

/**@brief	Handles ANT stack events for the bike speed channel.
 */
void ant_sp_rx_handle(ant_evt_t * p_ant_evt);

/**@brief	Sends the required ANT speed message.
 *			Determines when to send MANUF and PROD pages.
 */
uint32_t ant_sp_tx_send(uint16_t event_time_1024, uint16_t cum_rev_count);

#endif /* ANT_BIKE_SPEED_H__ */
