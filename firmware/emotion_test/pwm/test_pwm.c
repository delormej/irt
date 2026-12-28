#include <stdio.h>
#include <stdint.h>
#include <stdbool.h>
#include <string.h>
#include "cutest/CuTest.h"
#include "nrf_error.h"
#include "nrf51.h"
#include "nrf_sdm.h"
#include "nrf_delay.h"
#include "nrf_pwm.h"

extern void TIMER2_IRQHandler(void);

// ---------------------------------------------------------------------------
// Hardware & SoftDevice stubs for direct host-side testing of nrf_pwm.c
// ---------------------------------------------------------------------------

static NRF_TIMER_Type  s_timer2;
static NRF_GPIOTE_Type s_gpiote;
NRF_TIMER_Type  *NRF_TIMER2 = &s_timer2;
NRF_GPIOTE_Type *NRF_GPIOTE = &s_gpiote;

static uint32_t s_irq_disable_count = 0u;
static uint32_t s_irq_enable_count = 0u;
static uint32_t s_irq_clear_pending_count = 0u;
static bool     s_irq_enabled = false;
static uint32_t s_gpiote_config_count = 0u;
static nrf_gpiote_outinit_t s_last_gpiote_init = NRF_GPIOTE_INITIAL_VALUE_HIGH;
static uint32_t s_gpio_pin_read_val = 0u;
static uint32_t s_gpio_write_count = 0u;
static uint32_t s_gpio_last_write_val = 1u;
static uint32_t s_app_error_count = 0u;

void app_error_handler(uint32_t error_code, uint32_t line_num, const uint8_t * p_file_name)
{
    (void)error_code;
    (void)line_num;
    (void)p_file_name;
    s_app_error_count++;
}

void nrf_gpio_cfg_output(uint32_t pin_number)
{
    (void)pin_number;
}

uint32_t nrf_gpio_pin_read(uint32_t pin_number)
{
    (void)pin_number;
    return s_gpio_pin_read_val;
}

void nrf_gpio_pin_write(uint32_t pin_number, uint32_t value)
{
    (void)pin_number;
    s_gpio_write_count++;
    s_gpio_last_write_val = value;
}

void nrf_gpiote_task_config(uint32_t channel_number,
                            uint32_t pin_number,
                            nrf_gpiote_polarity_t polarity,
                            nrf_gpiote_outinit_t initial_value)
{
    (void)channel_number;
    (void)pin_number;
    (void)polarity;
    s_gpiote_config_count++;
    s_last_gpiote_init = initial_value;
}

uint32_t sd_ppi_channel_assign(uint8_t channel_num,
                               const volatile void * evt_endpoint,
                               const volatile void * task_endpoint)
{
    (void)channel_num;
    (void)evt_endpoint;
    (void)task_endpoint;
    return NRF_SUCCESS;
}

uint32_t sd_ppi_channel_enable_set(uint32_t channel_enable_set_msk)
{
    (void)channel_enable_set_msk;
    return NRF_SUCCESS;
}

uint32_t sd_nvic_SetPriority(IRQn_Type IRQn, uint32_t priority)
{
    (void)IRQn;
    (void)priority;
    return NRF_SUCCESS;
}

uint32_t sd_nvic_DisableIRQ(IRQn_Type IRQn)
{
    (void)IRQn;
    s_irq_disable_count++;
    s_irq_enabled = false;
    return NRF_SUCCESS;
}

uint32_t sd_nvic_EnableIRQ(IRQn_Type IRQn)
{
    (void)IRQn;
    s_irq_enable_count++;
    s_irq_enabled = true;
    return NRF_SUCCESS;
}

uint32_t sd_nvic_ClearPendingIRQ(IRQn_Type IRQn)
{
    (void)IRQn;
    s_irq_clear_pending_count++;
    return NRF_SUCCESS;
}

void nrf_delay_us(uint32_t volatile number_of_us)
{
    (void)number_of_us;
}

// ---------------------------------------------------------------------------
// Fixture & IRQ helpers
// ---------------------------------------------------------------------------

static void setup_pwm(void)
{
    memset(&s_timer2, 0, sizeof(s_timer2));
    memset(&s_gpiote, 0, sizeof(s_gpiote));
    s_irq_disable_count = 0u;
    s_irq_enable_count = 0u;
    s_irq_clear_pending_count = 0u;
    s_irq_enabled = false;
    s_gpiote_config_count = 0u;
    s_last_gpiote_init = NRF_GPIOTE_INITIAL_VALUE_HIGH;
    s_gpio_pin_read_val = 0u;
    s_gpio_write_count = 0u;
    s_gpio_last_write_val = 1u;
    s_app_error_count = 0u;

    pwm_init(15u);
}

static void tick_timer2_irq(void)
{
    s_timer2.TASKS_STOP = 0u;
    s_timer2.TASKS_CLEAR = 0u;
    s_timer2.EVENTS_COMPARE[2] = 1u;
    TIMER2_IRQHandler();
}

static uint32_t run_until_stopped(uint32_t max_ticks)
{
    uint32_t ticks = 0u;
    while (s_irq_enabled && ticks < max_ticks)
    {
        tick_timer2_irq();
        ticks++;
    }
    return ticks;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

// 1. Fresh unsmoothed move sets m_target_us == m_last_us, holds 50 frames, and stops cleanly.
static void test_pwm_unsmoothed_fresh_start_and_hold(CuTest* tc)
{
    setup_pwm();
    CuAssertIntEquals(tc, 0, (int)pwm_get_servo_position());
    CuAssertIntEquals(tc, 0, (int)pwm_get_target_position());
    CuAssertTrue(tc, !pwm_is_moving());

    CuAssertIntEquals(tc, NRF_SUCCESS, (int)pwm_set_servo(2000u, 0u));
    CuAssertIntEquals(tc, 2000, (int)pwm_get_servo_position());
    CuAssertIntEquals(tc, 2000, (int)pwm_get_target_position());
    CuAssertIntEquals(tc, 2000, (int)s_timer2.CC[0]);
    CuAssertIntEquals(tc, 4000, (int)s_timer2.CC[1]);
    CuAssertIntEquals(tc, 16000, (int)s_timer2.CC[2]);
    CuAssertTrue(tc, pwm_is_moving());
    CuAssertTrue(tc, s_irq_enabled);
    CuAssertIntEquals(tc, 1, (int)s_timer2.TASKS_START);

    // pwm_is_moving() stays true for first 15 frames (m_period_count < 15), then false.
    for (int i = 0; i < 14; i++)
    {
        tick_timer2_irq();
        CuAssertTrue(tc, pwm_is_moving());
    }
    tick_timer2_irq(); // m_period_count transitions 14 -> 15
    CuAssertTrue(tc, !pwm_is_moving());
    CuAssertTrue(tc, s_irq_enabled);

    // Remaining frames complete and timer stops cleanly.
    uint32_t rem = run_until_stopped(100u);
    CuAssertTrue(tc, !s_irq_enabled);
    CuAssertIntEquals(tc, 1, (int)s_timer2.TASKS_STOP);
    CuAssertIntEquals(tc, 36, (int)rem); // 15..50 inclusive = 36 ticks until m_period_count++ >= 50
    CuAssertIntEquals(tc, 2000, (int)pwm_get_servo_position());
    CuAssertIntEquals(tc, 2000, (int)pwm_get_target_position());
}

// 2. Smoothed move steps at -1x harder / +2x easier without overshoot, holds ~5 settling frames
//    while pwm_is_moving() goes false immediately upon reaching target.
static void test_pwm_smoothed_ramp_and_settling_hold(CuTest* tc)
{
    setup_pwm();
    CuAssertIntEquals(tc, NRF_SUCCESS, (int)pwm_set_servo(1500u, 0u));
    run_until_stopped(100u);
    CuAssertTrue(tc, !s_irq_enabled);

    // Harder ramp: 1500 -> 1490 with smooth_steps = 4 -> step = -4 (1496, 1492, 1490).
    CuAssertIntEquals(tc, NRF_SUCCESS, (int)pwm_set_servo(1490u, 4u));
    CuAssertIntEquals(tc, 1496, (int)pwm_get_servo_position());
    CuAssertIntEquals(tc, 1490, (int)pwm_get_target_position());
    CuAssertTrue(tc, pwm_is_moving());

    tick_timer2_irq();
    CuAssertIntEquals(tc, 1492, (int)pwm_get_servo_position());
    CuAssertTrue(tc, pwm_is_moving());

    tick_timer2_irq();
    CuAssertIntEquals(tc, 1490, (int)pwm_get_servo_position());
    CuAssertTrue(tc, pwm_is_moving()); // final 1490 frame is now being emitted

    // Next IRQ sees m_last_us == m_target_us: clears m_step_us, sets hold to ~5 frames,
    // and pwm_is_moving() goes false immediately.
    tick_timer2_irq();
    CuAssertIntEquals(tc, 1490, (int)pwm_get_servo_position());
    CuAssertTrue(tc, !pwm_is_moving());
    CuAssertTrue(tc, s_irq_enabled); // Still holding for settling frames!

    uint32_t hold_ticks = run_until_stopped(20u);
    CuAssertTrue(tc, !s_irq_enabled);
    CuAssertIntEquals(tc, 6, (int)hold_ticks); // 45, 46, 47, 48, 49, 50 -> stops

    // Easier ramp: 1490 -> 1505 with smooth_steps = 4 -> step = +8 (1498, 1505).
    CuAssertIntEquals(tc, NRF_SUCCESS, (int)pwm_set_servo(1505u, 4u));
    CuAssertIntEquals(tc, 1498, (int)pwm_get_servo_position());
    CuAssertIntEquals(tc, 1505, (int)pwm_get_target_position());

    tick_timer2_irq();
    CuAssertIntEquals(tc, 1505, (int)pwm_get_servo_position()); // clamped, no overshoot!
    tick_timer2_irq();
    CuAssertTrue(tc, !pwm_is_moving());
    CuAssertTrue(tc, s_irq_enabled);
    run_until_stopped(20u);
    CuAssertTrue(tc, !s_irq_enabled);
}

// 3. Seamless mid-ramp smoothed retarget & reversal NEVER stops TIMER2 mid-pulse and
//    NEVER clears pending IRQ during retarget.
static void test_pwm_mid_ramp_smoothed_retarget_and_reversal(CuTest* tc)
{
    setup_pwm();
    CuAssertIntEquals(tc, NRF_SUCCESS, (int)pwm_set_servo(1500u, 0u));
    run_until_stopped(100u);

    // Start harder ramp 1500 -> 1300 (step -4): first pulse 1496.
    CuAssertIntEquals(tc, NRF_SUCCESS, (int)pwm_set_servo(1300u, 4u));
    tick_timer2_irq(); // 1492
    tick_timer2_irq(); // 1488
    CuAssertIntEquals(tc, 1488, (int)pwm_get_servo_position());
    CuAssertIntEquals(tc, 1300, (int)pwm_get_target_position());

    // Crest reversal while running: retarget to 1500 (easier, step +8).
    s_timer2.TASKS_STOP = 0u;
    uint32_t clear_pending_before = s_irq_clear_pending_count;
    uint32_t gpiote_cfg_before = s_gpiote_config_count;

    CuAssertIntEquals(tc, NRF_SUCCESS, (int)pwm_set_servo(1500u, 4u));

    // Must NOT stop TIMER2, must NOT re-init GPIOTE, must NOT clear pending IRQ.
    CuAssertIntEquals(tc, 0, (int)s_timer2.TASKS_STOP);
    CuAssertIntEquals(tc, (int)clear_pending_before, (int)s_irq_clear_pending_count);
    CuAssertIntEquals(tc, (int)gpiote_cfg_before, (int)s_gpiote_config_count);
    CuAssertTrue(tc, s_irq_enabled);
    CuAssertIntEquals(tc, 1488, (int)pwm_get_servo_position());
    CuAssertIntEquals(tc, 1500, (int)pwm_get_target_position());
    CuAssertTrue(tc, pwm_is_moving());

    // Next IRQs step cleanly +8 -> 1496 -> 1500 -> settle -> stop.
    tick_timer2_irq();
    CuAssertIntEquals(tc, 1496, (int)pwm_get_servo_position());
    tick_timer2_irq();
    CuAssertIntEquals(tc, 1500, (int)pwm_get_servo_position());
    tick_timer2_irq();
    CuAssertTrue(tc, !pwm_is_moving());
    CuAssertTrue(tc, s_irq_enabled);
    run_until_stopped(20u);
    CuAssertTrue(tc, !s_irq_enabled);
    CuAssertIntEquals(tc, 1500, (int)pwm_get_servo_position());
}

// 4. Seamless mid-ramp unsmoothed retarget updates m_target_us immediately, defers CC[0..2]
//    update to next clean CC[2] boundary without stopping TIMER2, and runs a full 50-frame hold.
static void test_pwm_mid_ramp_unsmoothed_retarget(CuTest* tc)
{
    setup_pwm();
    CuAssertIntEquals(tc, NRF_SUCCESS, (int)pwm_set_servo(1600u, 0u));
    // Advance 30 frames into the hold train.
    for (int i = 0; i < 30; i++)
    {
        tick_timer2_irq();
    }
    CuAssertTrue(tc, s_irq_enabled);
    CuAssertTrue(tc, !pwm_is_moving());

    // Retarget unsmoothed to 1200 while TIMER2 is running.
    s_timer2.TASKS_STOP = 0u;
    uint32_t clear_pending_before = s_irq_clear_pending_count;
    CuAssertIntEquals(tc, NRF_SUCCESS, (int)pwm_set_servo(1200u, 0u));

    CuAssertIntEquals(tc, 0, (int)s_timer2.TASKS_STOP);
    CuAssertIntEquals(tc, (int)clear_pending_before, (int)s_irq_clear_pending_count);
    CuAssertIntEquals(tc, 1600, (int)pwm_get_servo_position());   // in-flight frame still 1600
    CuAssertIntEquals(tc, 1200, (int)pwm_get_target_position());  // target updated immediately
    CuAssertTrue(tc, pwm_is_moving());                            // m_period_count reset to 0

    // Next CC[2] IRQ applies 1200 on the clean frame boundary and resets hold count.
    tick_timer2_irq();
    CuAssertIntEquals(tc, 1200, (int)pwm_get_servo_position());
    CuAssertIntEquals(tc, 1200, (int)s_timer2.CC[0]);
    CuAssertIntEquals(tc, 2400, (int)s_timer2.CC[1]);
    CuAssertIntEquals(tc, 17600, (int)s_timer2.CC[2]);
    CuAssertTrue(tc, pwm_is_moving());

    // Verify full 50-frame hold train runs from 0 after applying 1200.
    uint32_t hold_ticks = run_until_stopped(100u);
    CuAssertTrue(tc, !s_irq_enabled);
    CuAssertIntEquals(tc, 51, (int)hold_ticks); // 0..50 inclusive = 51 ticks
}

// 5. Retarget during final 5-frame settling hold resumes smoothly toward new target.
static void test_pwm_retarget_during_settling_hold(CuTest* tc)
{
    setup_pwm();
    CuAssertIntEquals(tc, NRF_SUCCESS, (int)pwm_set_servo(1500u, 0u));
    run_until_stopped(100u);

    // Ramp 1500 -> 1492 (step -4: 1496 -> 1492 -> enter settling hold).
    CuAssertIntEquals(tc, NRF_SUCCESS, (int)pwm_set_servo(1492u, 4u));
    tick_timer2_irq(); // 1492
    tick_timer2_irq(); // enters settling hold (m_step_us = 0, m_period_count = 45)
    CuAssertTrue(tc, !pwm_is_moving());
    CuAssertTrue(tc, s_irq_enabled);

    // Retarget to 1480 mid-hold!
    CuAssertIntEquals(tc, NRF_SUCCESS, (int)pwm_set_servo(1480u, 4u));
    CuAssertTrue(tc, pwm_is_moving());
    CuAssertIntEquals(tc, 1480, (int)pwm_get_target_position());

    tick_timer2_irq(); // 1488
    CuAssertIntEquals(tc, 1488, (int)pwm_get_servo_position());
    tick_timer2_irq(); // 1484
    CuAssertIntEquals(tc, 1484, (int)pwm_get_servo_position());
    tick_timer2_irq(); // 1480
    CuAssertIntEquals(tc, 1480, (int)pwm_get_servo_position());
    run_until_stopped(20u);
    CuAssertTrue(tc, !s_irq_enabled);
    CuAssertIntEquals(tc, 1480, (int)pwm_get_servo_position());
}

// 6. Out-of-range pulse width returns NRF_ERROR_INVALID_PARAM without disturbing active ramp.
static void test_pwm_out_of_range_rejected(CuTest* tc)
{
    setup_pwm();
    CuAssertIntEquals(tc, NRF_SUCCESS, (int)pwm_set_servo(1500u, 0u));
    CuAssertIntEquals(tc, NRF_ERROR_INVALID_PARAM, (int)pwm_set_servo(PWM_PULSE_MIN - 1u, 0u));
    CuAssertIntEquals(tc, NRF_ERROR_INVALID_PARAM, (int)pwm_set_servo(PWM_PULSE_MAX + 1u, 4u));
    CuAssertIntEquals(tc, 1500, (int)pwm_get_servo_position());
    CuAssertIntEquals(tc, 1500, (int)pwm_get_target_position());
    CuAssertTrue(tc, s_irq_enabled);
}

// 7. pwm_stop_servo() stops timer and re-configures GPIOTE to NRF_GPIOTE_INITIAL_VALUE_LOW.
static void test_pwm_stop_servo_rearms_gpiote_low(CuTest* tc)
{
    setup_pwm();
    CuAssertIntEquals(tc, NRF_SUCCESS, (int)pwm_set_servo(1500u, 0u));
    uint32_t gpiote_before = s_gpiote_config_count;
    s_last_gpiote_init = NRF_GPIOTE_INITIAL_VALUE_HIGH;

    // Normal stop (pin reads LOW).
    s_gpio_pin_read_val = 0u;
    CuAssertIntEquals(tc, NRF_SUCCESS, (int)pwm_stop_servo());
    CuAssertTrue(tc, !s_irq_enabled);
    CuAssertTrue(tc, !pwm_is_moving());
    CuAssertIntEquals(tc, (int)(gpiote_before + 1u), (int)s_gpiote_config_count);
    CuAssertIntEquals(tc, (int)NRF_GPIOTE_INITIAL_VALUE_LOW, (int)s_last_gpiote_init);

    // Timeout stop (pin stuck HIGH): still re-arms GPIOTE LOW and writes 0.
    CuAssertIntEquals(tc, NRF_SUCCESS, (int)pwm_set_servo(1400u, 4u));
    gpiote_before = s_gpiote_config_count;
    s_last_gpiote_init = NRF_GPIOTE_INITIAL_VALUE_HIGH;
    s_gpio_pin_read_val = 1u;
    CuAssertIntEquals(tc, NRF_ERROR_INVALID_STATE, (int)pwm_stop_servo());
    CuAssertTrue(tc, !s_irq_enabled);
    CuAssertTrue(tc, !pwm_is_moving());
    CuAssertIntEquals(tc, (int)(gpiote_before + 1u), (int)s_gpiote_config_count);
    CuAssertIntEquals(tc, (int)NRF_GPIOTE_INITIAL_VALUE_LOW, (int)s_last_gpiote_init);
    CuAssertTrue(tc, s_gpio_write_count > 0u);
    CuAssertIntEquals(tc, 0, (int)s_gpio_last_write_val);
    CuAssertIntEquals(tc, 0, (int)s_app_error_count);
}

// 8. Mid-ramp smoothed retarget where pulse_width_us == m_last_us clears stepping
//    and transitions cleanly into the hold train at the current position.
static void test_pwm_mid_ramp_retarget_to_current_pos(CuTest *tc)
{
    setup_pwm();

    CuAssertIntEquals(tc, NRF_SUCCESS, (int)pwm_set_servo(1600u, 0u));
    run_until_stopped(100u);

    // Start smoothed harder ramp 1600 -> 1400 with step 4 (-4/tick).
    CuAssertIntEquals(tc, NRF_SUCCESS, (int)pwm_set_servo(1400u, 4u));
    CuAssertIntEquals(tc, 1596, (int)pwm_get_servo_position());
    for (int i = 0; i < 5; i++)
    {
        tick_timer2_irq();
    }
    CuAssertIntEquals(tc, 1576, (int)pwm_get_servo_position());

    // Retarget to exact current position (1576) with smoothing enabled.
    CuAssertIntEquals(tc, NRF_SUCCESS, (int)pwm_set_servo(1576u, 4u));
    CuAssertIntEquals(tc, 1576, (int)pwm_get_target_position());
    CuAssertIntEquals(tc, 1576, (int)pwm_get_servo_position());

    // Should stay pinned at 1576 through the hold train and stop after 51 ticks.
    for (int i = 0; i < 15; i++)
    {
        tick_timer2_irq();
    }
    CuAssertIntEquals(tc, 1576, (int)pwm_get_servo_position());
    CuAssertTrue(tc, !pwm_is_moving());
    uint32_t rem = run_until_stopped(100u);
    CuAssertIntEquals(tc, 36, (int)rem);
    CuAssertTrue(tc, !s_irq_enabled);
    CuAssertIntEquals(tc, 1576, (int)pwm_get_servo_position());
}

// 9. Boundary smooth_steps = 255 (+510 easier / -255 harder) without int16 overflow.
static void test_pwm_max_smooth_steps_255_boundary(CuTest *tc)
{
    setup_pwm();

    CuAssertIntEquals(tc, NRF_SUCCESS, (int)pwm_set_servo(1600u, 0u));
    run_until_stopped(100u);

    // Harder ramp 1600 -> 1000 with smooth_steps = 255 (-255/tick):
    //   first_us = 1345, tick1 = 1090, tick2 = 1000 (clamped, no underflow).
    CuAssertIntEquals(tc, NRF_SUCCESS, (int)pwm_set_servo(1000u, 255u));
    CuAssertIntEquals(tc, 1345, (int)pwm_get_servo_position());
    tick_timer2_irq();
    CuAssertIntEquals(tc, 1090, (int)pwm_get_servo_position());
    tick_timer2_irq();
    CuAssertIntEquals(tc, 1000, (int)pwm_get_servo_position());

    // Mid-ramp reversal easier 1000 -> 2000 with smooth_steps = 255 (+510/tick):
    //   tick1 = 1510, tick2 = 2000 (clamped, no overshoot).
    CuAssertIntEquals(tc, NRF_SUCCESS, (int)pwm_set_servo(2000u, 255u));
    CuAssertIntEquals(tc, 2000, (int)pwm_get_target_position());
    tick_timer2_irq();
    CuAssertIntEquals(tc, 1510, (int)pwm_get_servo_position());
    tick_timer2_irq();
    CuAssertIntEquals(tc, 2000, (int)pwm_get_servo_position());
    uint32_t rem = run_until_stopped(20u);
    CuAssertTrue(tc, rem > 0u && rem < 10u);
    CuAssertTrue(tc, !s_irq_enabled);
}

static int RunAllTests(void)
{
    CuString *output = CuStringNew();
    CuSuite  *suite  = CuSuiteNew();

    SUITE_ADD_TEST(suite, test_pwm_unsmoothed_fresh_start_and_hold);
    SUITE_ADD_TEST(suite, test_pwm_smoothed_ramp_and_settling_hold);
    SUITE_ADD_TEST(suite, test_pwm_mid_ramp_smoothed_retarget_and_reversal);
    SUITE_ADD_TEST(suite, test_pwm_mid_ramp_unsmoothed_retarget);
    SUITE_ADD_TEST(suite, test_pwm_retarget_during_settling_hold);
    SUITE_ADD_TEST(suite, test_pwm_out_of_range_rejected);
    SUITE_ADD_TEST(suite, test_pwm_stop_servo_rearms_gpiote_low);
    SUITE_ADD_TEST(suite, test_pwm_mid_ramp_retarget_to_current_pos);
    SUITE_ADD_TEST(suite, test_pwm_max_smooth_steps_255_boundary);

    CuSuiteRun(suite);
    CuSuiteSummary(suite, output);
    CuSuiteDetails(suite, output);
    printf("%s\n", output->buffer);

    return (suite->failCount > 0) ? 1 : 0;
}

int main(void)
{
    return RunAllTests();
}
