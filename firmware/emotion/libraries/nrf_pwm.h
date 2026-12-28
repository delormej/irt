#ifndef __NRF_PWM_H__
#define __NRF_PWM_H__

#include <stdint.h>
#include <stdbool.h>
#include "nrf.h"
#include "nrf_assert.h"
#include "nrf_gpiote.h"
#include "nrf_gpio.h"
#include "nrf_pwm.h"

#define PWM_PULSE_MIN				699u
#define PWM_PULSE_MAX				2107u

void pwm_init(uint32_t pwm_pin_output_number);
uint32_t pwm_set_servo(uint16_t pulse_width_us, uint8_t smooth_steps);
uint32_t pwm_stop_servo(void);
uint16_t pwm_get_servo_position(void);
uint16_t pwm_get_target_position(void);
bool pwm_is_moving(void);
#endif
