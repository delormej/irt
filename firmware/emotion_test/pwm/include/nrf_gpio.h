#ifndef PWM_TEST_NRF_GPIO_H__
#define PWM_TEST_NRF_GPIO_H__

#include <stdint.h>

void nrf_gpio_cfg_output(uint32_t pin_number);
uint32_t nrf_gpio_pin_read(uint32_t pin_number);
void nrf_gpio_pin_write(uint32_t pin_number, uint32_t value);

#endif /* PWM_TEST_NRF_GPIO_H__ */
