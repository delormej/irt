#ifndef PWM_TEST_NRF_SDM_H__
#define PWM_TEST_NRF_SDM_H__

#include <stdint.h>
#include "nrf51.h"

uint32_t sd_ppi_channel_assign(uint8_t channel_num,
                               const volatile void * evt_endpoint,
                               const volatile void * task_endpoint);
uint32_t sd_ppi_channel_enable_set(uint32_t channel_enable_set_msk);
uint32_t sd_nvic_SetPriority(IRQn_Type IRQn, uint32_t priority);
uint32_t sd_nvic_DisableIRQ(IRQn_Type IRQn);
uint32_t sd_nvic_EnableIRQ(IRQn_Type IRQn);
uint32_t sd_nvic_ClearPendingIRQ(IRQn_Type IRQn);

#endif /* PWM_TEST_NRF_SDM_H__ */
