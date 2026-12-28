#ifndef PWM_TEST_NRF_GPIOTE_H__
#define PWM_TEST_NRF_GPIOTE_H__

#include <stdint.h>

typedef enum {
    NRF_GPIOTE_POLARITY_LOTOHI = 1,
    NRF_GPIOTE_POLARITY_HITOLO = 2,
    NRF_GPIOTE_POLARITY_TOGGLE = 3
} nrf_gpiote_polarity_t;

typedef enum {
    NRF_GPIOTE_INITIAL_VALUE_LOW  = 0,
    NRF_GPIOTE_INITIAL_VALUE_HIGH = 1
} nrf_gpiote_outinit_t;

void nrf_gpiote_task_config(uint32_t channel_number,
                            uint32_t pin_number,
                            nrf_gpiote_polarity_t polarity,
                            nrf_gpiote_outinit_t initial_value);

#endif /* PWM_TEST_NRF_GPIOTE_H__ */
