#ifndef PWM_TEST_NRF51_H__
#define PWM_TEST_NRF51_H__

#include <stdint.h>

typedef enum {
    TIMER2_IRQn = 10
} IRQn_Type;

typedef struct {
    volatile uint32_t TASKS_START;
    volatile uint32_t TASKS_STOP;
    volatile uint32_t TASKS_CLEAR;
    volatile uint32_t EVENTS_COMPARE[4];
    volatile uint32_t INTENSET;
    volatile uint32_t MODE;
    volatile uint32_t BITMODE;
    volatile uint32_t PRESCALER;
    volatile uint32_t CC[4];
} NRF_TIMER_Type;

typedef struct {
    volatile uint32_t TASKS_OUT[4];
} NRF_GPIOTE_Type;

extern NRF_TIMER_Type  *NRF_TIMER2;
extern NRF_GPIOTE_Type *NRF_GPIOTE;

#define TIMER_MODE_MODE_Timer               0u
#define TIMER_BITMODE_BITMODE_16Bit         0u
#define TIMER_BITMODE_BITMODE_Pos           0u
#define TIMER_INTENSET_COMPARE2_Enabled     1u
#define TIMER_INTENSET_COMPARE2_Pos         18u
#define TIMER_INTENSET_COMPARE2_Msk         (1u << TIMER_INTENSET_COMPARE2_Pos)

#define PPI_CHEN_CH4_Enabled                1u
#define PPI_CHEN_CH4_Pos                    4u
#define PPI_CHEN_CH5_Enabled                1u
#define PPI_CHEN_CH5_Pos                    5u

#endif /* PWM_TEST_NRF51_H__ */
