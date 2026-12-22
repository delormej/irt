#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "cutest/CuTest.h"
#include "battery.h"

static void test_adc_mv_exhaustive_8bit_types(CuTest* tc)
{
    for (uint32_t adc = 0u; adc <= 255u; adc++)
    {
        uint32_t step1 = adc * 1200u;
        uint32_t t = (step1 / 255u) * 3u;
        uint32_t step2 = t * 5u;
        uint32_t expected = step2 / 2u;

        CuAssertTrue(tc, step1 <= 306000u);
        CuAssertTrue(tc, t <= 3600u);
        CuAssertTrue(tc, (t % 3u) == 0u);
        CuAssertTrue(tc, step2 <= 18000u);
        CuAssertTrue(tc, expected <= 9000u);

        uint32_t mv_u8  = ADC_RESULT_IN_MILLI_VOLTS((uint8_t)adc);
        uint32_t mv_u16 = ADC_RESULT_IN_MILLI_VOLTS((uint16_t)adc);
        uint32_t mv_int = ADC_RESULT_IN_MILLI_VOLTS((int)adc);
        uint32_t mv_u32 = ADC_RESULT_IN_MILLI_VOLTS((uint32_t)adc);

        CuAssertIntEquals(tc, (int)expected, (int)mv_u8);
        CuAssertIntEquals(tc, (int)expected, (int)mv_u16);
        CuAssertIntEquals(tc, (int)expected, (int)mv_int);
        CuAssertIntEquals(tc, (int)expected, (int)mv_u32);

        CuAssertIntEquals(tc, (int)(uint32_t)((double)t / 0.4), (int)mv_u32);
        CuAssertIntEquals(tc, (int)(uint32_t)((float)t / 0.4f), (int)mv_u32);
    }
}

static void test_adc_mv_boundary_and_rounding(CuTest* tc)
{
    CuAssertIntEquals(tc, 0, (int)ADC_RESULT_IN_MILLI_VOLTS(0u));
    CuAssertIntEquals(tc, 30, (int)ADC_RESULT_IN_MILLI_VOLTS(1u));
    CuAssertIntEquals(tc, 67, (int)ADC_RESULT_IN_MILLI_VOLTS(2u));
    CuAssertIntEquals(tc, 1935, (int)ADC_RESULT_IN_MILLI_VOLTS(55u));
    CuAssertIntEquals(tc, 8400, (int)ADC_RESULT_IN_MILLI_VOLTS(238u));
    CuAssertIntEquals(tc, 9000, (int)ADC_RESULT_IN_MILLI_VOLTS(255u));
}

static void test_adc_mv_precedence_and_single_eval(CuTest* tc)
{
    CuAssertIntEquals(tc, 134, (int)(2u * ADC_RESULT_IN_MILLI_VOLTS(2u)));
    CuAssertIntEquals(tc, 14, (int)(1000u / ADC_RESULT_IN_MILLI_VOLTS(2u)));
    CuAssertIntEquals(tc, 67, (int)ADC_RESULT_IN_MILLI_VOLTS(1 + 1));

    uint8_t x = 238u;
    uint32_t mv = ADC_RESULT_IN_MILLI_VOLTS(x++);
    CuAssertIntEquals(tc, 8400, (int)mv);
    CuAssertIntEquals(tc, 239, (int)x);
}

static void test_battery_status_thresholds_and_hysteresis(CuTest* tc)
{
    typedef struct {
        uint16_t mv;
        uint8_t  expected_no_prior;
        uint8_t  expected_prior;
    } threshold_case_t;

    const threshold_case_t cases[] = {
        { 6800u, BAT_CRITICAL, BAT_CRITICAL },
        { 6801u, BAT_LOW,      BAT_LOW      },
        { 7300u, BAT_LOW,      BAT_LOW      },
        { 7301u, BAT_OK,       BAT_LOW      },
        { 7349u, BAT_OK,       BAT_LOW      },
        { 7350u, BAT_OK,       BAT_OK       },
        { 7600u, BAT_OK,       BAT_OK       },
        { 7601u, BAT_GOOD,     BAT_GOOD     },
        { 7900u, BAT_GOOD,     BAT_GOOD     },
        { 7901u, BAT_NEW,      BAT_NEW      }
    };

    size_t count = sizeof(cases) / sizeof(cases[0]);
    for (size_t i = 0u; i < count; i++)
    {
        irt_battery_status_t s_false = battery_status(cases[i].mv, 123u, false);
        irt_battery_status_t s_true  = battery_status(cases[i].mv, 123u, true);
        irt_battery_status_t s_again = battery_status(cases[i].mv, 456u, false);

        CuAssertIntEquals(tc, (int)cases[i].expected_no_prior, (int)s_false.status);
        CuAssertIntEquals(tc, (int)cases[i].expected_prior,    (int)s_true.status);
        CuAssertIntEquals(tc, (int)cases[i].expected_no_prior, (int)s_again.status);
    }
}

static void test_battery_status_adc_boundaries_and_wire_encoding(CuTest* tc)
{
    typedef struct {
        uint8_t  adc;
        uint16_t expected_mv;
        uint8_t  expected_coarse;
        uint8_t  expected_no_prior;
        uint8_t  expected_prior;
    } adc_case_t;

    const adc_case_t cases[] = {
        { 191u, 6735u, 6u, BAT_CRITICAL, BAT_CRITICAL },
        { 192u, 6772u, 6u, BAT_CRITICAL, BAT_CRITICAL },
        { 193u, 6810u, 6u, BAT_LOW,      BAT_LOW      },
        { 206u, 7267u, 7u, BAT_LOW,      BAT_LOW      },
        { 207u, 7305u, 7u, BAT_OK,       BAT_LOW      },
        { 208u, 7335u, 7u, BAT_OK,       BAT_LOW      },
        { 209u, 7372u, 7u, BAT_OK,       BAT_OK       }
    };

    size_t count = sizeof(cases) / sizeof(cases[0]);
    for (size_t i = 0u; i < count; i++)
    {
        uint16_t mv = (uint16_t)ADC_RESULT_IN_MILLI_VOLTS(cases[i].adc);
        CuAssertIntEquals(tc, (int)cases[i].expected_mv, (int)mv);

        uint32_t op_time = 1000u + (uint32_t)i;
        irt_battery_status_t s_false = battery_status(mv, op_time, false);
        irt_battery_status_t s_true  = battery_status(mv, op_time, true);

        float volts = mv / 1000.0f;
        uint8_t expected_frac = (uint8_t)((volts - cases[i].expected_coarse) * 255);

        CuAssertIntEquals(tc, (int)cases[i].expected_coarse, (int)s_false.coarse_volt);
        CuAssertIntEquals(tc, (int)expected_frac,            (int)s_false.fractional_volt);
        CuAssertIntEquals(tc, 0,                             (int)s_false.resolution);
        CuAssertIntEquals(tc, (int)op_time,                  (int)s_false.operating_time);
        CuAssertIntEquals(tc, (int)cases[i].expected_no_prior, (int)s_false.status);

        CuAssertIntEquals(tc, (int)cases[i].expected_coarse, (int)s_true.coarse_volt);
        CuAssertIntEquals(tc, (int)expected_frac,            (int)s_true.fractional_volt);
        CuAssertIntEquals(tc, 0,                             (int)s_true.resolution);
        CuAssertIntEquals(tc, (int)op_time,                  (int)s_true.operating_time);
        CuAssertIntEquals(tc, (int)cases[i].expected_prior,  (int)s_true.status);
    }
}

static void test_battery_warning_led_latch_recovery_and_deadband(CuTest* tc)
{
    volatile bool warning_active = false;
    irt_battery_status_t st;
    battery_led_action_t action;

    // Clean boot at ADC 209 (7372 mV): OK, no warning, no LED_POWER_ON write.
    st = battery_status((uint16_t)ADC_RESULT_IN_MILLI_VOLTS(209u), 0u, warning_active);
    CuAssertIntEquals(tc, BAT_OK, (int)st.status);
    action = battery_warning_led_step(st.status, st.coarse_volt, 6u, false, &warning_active);
    CuAssertIntEquals(tc, BATTERY_LED_NONE, (int)action);
    CuAssertTrue(tc, !warning_active);

    // Dip to ADC 206 (7267 mV): enters BAT_LOW and latches warning.
    st = battery_status((uint16_t)ADC_RESULT_IN_MILLI_VOLTS(206u), 8u, warning_active);
    CuAssertIntEquals(tc, BAT_LOW, (int)st.status);
    action = battery_warning_led_step(st.status, st.coarse_volt, 6u, false, &warning_active);
    CuAssertIntEquals(tc, BATTERY_LED_LOW, (int)action);
    CuAssertTrue(tc, warning_active);

    // Deadband ADC 207 (7305 mV) and ADC 208 (7335 mV): stay latched at BAT_LOW.
    st = battery_status((uint16_t)ADC_RESULT_IN_MILLI_VOLTS(207u), 16u, warning_active);
    CuAssertIntEquals(tc, BAT_LOW, (int)st.status);
    action = battery_warning_led_step(st.status, st.coarse_volt, 6u, false, &warning_active);
    CuAssertIntEquals(tc, BATTERY_LED_LOW, (int)action);
    CuAssertTrue(tc, warning_active);

    st = battery_status((uint16_t)ADC_RESULT_IN_MILLI_VOLTS(208u), 24u, warning_active);
    CuAssertIntEquals(tc, BAT_LOW, (int)st.status);
    action = battery_warning_led_step(st.status, st.coarse_volt, 6u, false, &warning_active);
    CuAssertIntEquals(tc, BATTERY_LED_LOW, (int)action);
    CuAssertTrue(tc, warning_active);

    // BAT_INVALID must not clear an active warning latch.
    action = battery_warning_led_step(BAT_INVALID, 7u, 6u, false, &warning_active);
    CuAssertIntEquals(tc, BATTERY_LED_NONE, (int)action);
    CuAssertTrue(tc, warning_active);

    // Recovery at ADC 209 (7372 mV): clears latch and emits POWER_ON once.
    st = battery_status((uint16_t)ADC_RESULT_IN_MILLI_VOLTS(209u), 32u, warning_active);
    CuAssertIntEquals(tc, BAT_OK, (int)st.status);
    action = battery_warning_led_step(st.status, st.coarse_volt, 6u, false, &warning_active);
    CuAssertIntEquals(tc, BATTERY_LED_POWER_ON, (int)action);
    CuAssertTrue(tc, !warning_active);

    // Second healthy read must not emit POWER_ON (protects unrelated front-LED states).
    st = battery_status((uint16_t)ADC_RESULT_IN_MILLI_VOLTS(209u), 40u, warning_active);
    CuAssertIntEquals(tc, BAT_OK, (int)st.status);
    action = battery_warning_led_step(st.status, st.coarse_volt, 6u, false, &warning_active);
    CuAssertIntEquals(tc, BATTERY_LED_NONE, (int)action);
    CuAssertTrue(tc, !warning_active);

    // Also confirm recovery directly to BAT_GOOD and BAT_NEW clears warning.
    warning_active = true;
    action = battery_warning_led_step(BAT_GOOD, 7u, 6u, false, &warning_active);
    CuAssertIntEquals(tc, BATTERY_LED_POWER_ON, (int)action);
    CuAssertTrue(tc, !warning_active);

    warning_active = true;
    action = battery_warning_led_step(BAT_NEW, 8u, 6u, false, &warning_active);
    CuAssertIntEquals(tc, BATTERY_LED_POWER_ON, (int)action);
    CuAssertTrue(tc, !warning_active);
}

static void test_battery_warning_led_override_clear_and_plugged_in(CuTest* tc)
{
    volatile bool warning_active = true;
    battery_led_action_t action;

    // Front-LED override clears warning ownership; subsequent healthy read does not clobber.
    battery_warning_clear(&warning_active);
    CuAssertTrue(tc, !warning_active);
    action = battery_warning_led_step(BAT_OK, 7u, 6u, false, &warning_active);
    CuAssertIntEquals(tc, BATTERY_LED_NONE, (int)action);
    CuAssertTrue(tc, !warning_active);

    // Plugged-in suppresses warning LED actions without mutating warning_active.
    warning_active = true;
    CuAssertIntEquals(tc, BATTERY_LED_NONE, (int)battery_warning_led_step(BAT_LOW, 7u, 6u, true, &warning_active));
    CuAssertTrue(tc, warning_active);
    CuAssertIntEquals(tc, BATTERY_LED_NONE, (int)battery_warning_led_step(BAT_CRITICAL, 5u, 6u, true, &warning_active));
    CuAssertTrue(tc, warning_active);
    CuAssertIntEquals(tc, BATTERY_LED_NONE, (int)battery_warning_led_step(BAT_OK, 7u, 6u, true, &warning_active));
    CuAssertTrue(tc, warning_active);

    // Once unplugged, preserved warning flag still clears on healthy read.
    action = battery_warning_led_step(BAT_OK, 7u, 6u, false, &warning_active);
    CuAssertIntEquals(tc, BATTERY_LED_POWER_ON, (int)action);
    CuAssertTrue(tc, !warning_active);
}

static void test_battery_warning_led_critical_boundaries(CuTest* tc)
{
    volatile bool warning_active = false;
    irt_battery_status_t st;
    battery_led_action_t action;

    // ADC 169 (5962 mV, coarse_volt == 5 < 6): immediate single-sample shutdown.
    st = battery_status((uint16_t)ADC_RESULT_IN_MILLI_VOLTS(169u), 10u, warning_active);
    CuAssertIntEquals(tc, 5962, (int)(uint16_t)ADC_RESULT_IN_MILLI_VOLTS(169u));
    CuAssertIntEquals(tc, 5, (int)st.coarse_volt);
    CuAssertIntEquals(tc, BAT_CRITICAL, (int)st.status);
    action = battery_warning_led_step(st.status, st.coarse_volt, 6u, false, &warning_active);
    CuAssertIntEquals(tc, BATTERY_LED_CRITICAL_SHUTDOWN, (int)action);
    CuAssertTrue(tc, warning_active);

    // ADC 170 (6000 mV, coarse_volt == 6 >= 6): low-power warn branch.
    warning_active = false;
    st = battery_status((uint16_t)ADC_RESULT_IN_MILLI_VOLTS(170u), 11u, warning_active);
    CuAssertIntEquals(tc, 6000, (int)(uint16_t)ADC_RESULT_IN_MILLI_VOLTS(170u));
    CuAssertIntEquals(tc, 6, (int)st.coarse_volt);
    CuAssertIntEquals(tc, BAT_CRITICAL, (int)st.status);
    action = battery_warning_led_step(st.status, st.coarse_volt, 6u, false, &warning_active);
    CuAssertIntEquals(tc, BATTERY_LED_WARN_LOW_POWER, (int)action);
    CuAssertTrue(tc, warning_active);

    // ADC 192 (6772 mV, coarse_volt == 6 >= 6): still low-power warn branch.
    warning_active = false;
    st = battery_status((uint16_t)ADC_RESULT_IN_MILLI_VOLTS(192u), 12u, warning_active);
    CuAssertIntEquals(tc, 6, (int)st.coarse_volt);
    CuAssertIntEquals(tc, BAT_CRITICAL, (int)st.status);
    action = battery_warning_led_step(st.status, st.coarse_volt, 6u, false, &warning_active);
    CuAssertIntEquals(tc, BATTERY_LED_WARN_LOW_POWER, (int)action);
    CuAssertTrue(tc, warning_active);

    // Subsequent healthy read clears warning flag and requests POWER_ON.
    st = battery_status((uint16_t)ADC_RESULT_IN_MILLI_VOLTS(209u), 13u, warning_active);
    CuAssertIntEquals(tc, BAT_OK, (int)st.status);
    action = battery_warning_led_step(st.status, st.coarse_volt, 6u, false, &warning_active);
    CuAssertIntEquals(tc, BATTERY_LED_POWER_ON, (int)action);
    CuAssertTrue(tc, !warning_active);
}

static void test_battery_defer_idle_and_delayed_flush(CuTest* tc)
{
    battery_defer_state_t state = { false, 0u };

    // Idle 4 Hz ticks with nothing pending never start a read.
    CuAssertTrue(tc, !battery_defer_on_4hz_tick(&state, false));
    CuAssertTrue(tc, !battery_defer_on_4hz_tick(&state, true));
    CuAssertTrue(tc, !state.pending);
    CuAssertIntEquals(tc, 0, (int)state.ticks);

    // Idle sensor tick starts read immediately.
    CuAssertTrue(tc, battery_defer_on_sensor_tick(&state, false));
    CuAssertTrue(tc, !state.pending);
    CuAssertIntEquals(tc, 0, (int)state.ticks);

    // Moving sensor tick defers read with counter reset to 0.
    CuAssertTrue(tc, !battery_defer_on_sensor_tick(&state, true));
    CuAssertTrue(tc, state.pending);
    CuAssertIntEquals(tc, 0, (int)state.ticks);

    // Moving 4 Hz ticks increment counter without firing.
    CuAssertTrue(tc, !battery_defer_on_4hz_tick(&state, true));
    CuAssertIntEquals(tc, 1, (int)state.ticks);
    CuAssertTrue(tc, !battery_defer_on_4hz_tick(&state, true));
    CuAssertIntEquals(tc, 2, (int)state.ticks);

    // First idle 4 Hz tick flushes the pending read and clears state.
    CuAssertTrue(tc, battery_defer_on_4hz_tick(&state, false));
    CuAssertTrue(tc, !state.pending);
    CuAssertIntEquals(tc, 0, (int)state.ticks);

    // Next idle 4 Hz tick does not double-fire.
    CuAssertTrue(tc, !battery_defer_on_4hz_tick(&state, false));

    // Idle sensor tick clears any prior pending flag and reads immediately.
    CuAssertTrue(tc, !battery_defer_on_sensor_tick(&state, true));
    CuAssertTrue(tc, battery_defer_on_sensor_tick(&state, false));
    CuAssertTrue(tc, !state.pending);
    CuAssertIntEquals(tc, 0, (int)state.ticks);
}

static void test_battery_defer_starvation_cap_tick_40_and_retrigger(CuTest* tc)
{
    battery_defer_state_t state = { false, 0u };

    CuAssertTrue(tc, !battery_defer_on_sensor_tick(&state, true));
    CuAssertTrue(tc, state.pending);
    CuAssertIntEquals(tc, 0, (int)state.ticks);

    // 4 Hz calls #1..#40 defer and increment ticks 0 -> 40.
    for (uint8_t i = 0u; i < BATTERY_DEFER_MAX_TICKS; i++)
    {
        CuAssertTrue(tc, !battery_defer_on_4hz_tick(&state, true));
        CuAssertTrue(tc, state.pending);
        CuAssertIntEquals(tc, (int)(i + 1u), (int)state.ticks);
    }

    // Call #41 (0-indexed tick 40) forces the read even while servo is still moving.
    CuAssertTrue(tc, battery_defer_on_4hz_tick(&state, true));
    CuAssertTrue(tc, !state.pending);
    CuAssertIntEquals(tc, 0, (int)state.ticks);

    // Re-trigger while already pending resets ticks to 0 without dropping pending.
    CuAssertTrue(tc, !battery_defer_on_sensor_tick(&state, true));
    for (uint8_t i = 0u; i < 25u; i++)
    {
        CuAssertTrue(tc, !battery_defer_on_4hz_tick(&state, true));
    }
    CuAssertIntEquals(tc, 25, (int)state.ticks);
    CuAssertTrue(tc, !battery_defer_on_sensor_tick(&state, true));
    CuAssertTrue(tc, state.pending);
    CuAssertIntEquals(tc, 0, (int)state.ticks);

    for (uint8_t i = 0u; i < BATTERY_DEFER_MAX_TICKS; i++)
    {
        CuAssertTrue(tc, !battery_defer_on_4hz_tick(&state, true));
    }
    CuAssertTrue(tc, battery_defer_on_4hz_tick(&state, true));
    CuAssertTrue(tc, !state.pending);
    CuAssertIntEquals(tc, 0, (int)state.ticks);
}

CuSuite* cu_getsuite_battery(void)
{
    CuSuite* suite = CuSuiteNew();
    SUITE_ADD_TEST(suite, test_adc_mv_exhaustive_8bit_types);
    SUITE_ADD_TEST(suite, test_adc_mv_boundary_and_rounding);
    SUITE_ADD_TEST(suite, test_adc_mv_precedence_and_single_eval);
    SUITE_ADD_TEST(suite, test_battery_status_thresholds_and_hysteresis);
    SUITE_ADD_TEST(suite, test_battery_status_adc_boundaries_and_wire_encoding);
    SUITE_ADD_TEST(suite, test_battery_warning_led_latch_recovery_and_deadband);
    SUITE_ADD_TEST(suite, test_battery_warning_led_override_clear_and_plugged_in);
    SUITE_ADD_TEST(suite, test_battery_warning_led_critical_boundaries);
    SUITE_ADD_TEST(suite, test_battery_defer_idle_and_delayed_flush);
    SUITE_ADD_TEST(suite, test_battery_defer_starvation_cap_tick_40_and_retrigger);
    return suite;
}
