#ifndef NRF_GPIO_H__
#define NRF_GPIO_H__

#include <stdint.h>

#define NRF_GPIO_PIN_NOPULL 0u

static inline void nrf_gpio_cfg_input(uint32_t pin, uint32_t pull)
{
    (void)pin;
    (void)pull;
}

#endif // NRF_GPIO_H__
