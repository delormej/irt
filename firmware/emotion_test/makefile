CC = gcc
CFLAGS = -g -Wall -fcommon -DANT_STACK_SUPPORT_REQD -DNRF51 -DUNIT_TEST -DSVCALL_AS_NORMAL_FUNCTION
TARGET = test.exe
POWER_SPEED_TARGET = test_power_speed.exe
ANT_BP_TARGET = test_ant_bp.exe
CALIBRATION_TARGET = test_calibration.exe
ANT_FEC_TARGET = test_ant_fec.exe
CTF_OFFSET_TARGET = test_ctf_offset.exe
PWM_TARGET = test_pwm.exe
ACCEL_TARGET = test_accelerometer.exe
LIB = -lm -std=gnu99

INCLUDES = -I./
INCLUDES += -I./include/
INCLUDES += -I../emotion/
INCLUDES += -I../emotion/services/
INCLUDES += -I../emotion/libraries/
INCLUDES += -I../nrf51sdk_7.2/libraries/util/
INCLUDES += -I../nrf51sdk_7.2/libraries/timer/
INCLUDES += -I../nrf51sdk_7.2/libraries/scheduler/
INCLUDES += -I../nrf51sdk_7.2/drivers_nrf/hal/
INCLUDES += -I../nrf51sdk_7.2/drivers_nrf/twi_master/
INCLUDES += -I../nrf51sdk_7.2/ble/common/
INCLUDES += -I../nrf51sdk_7.2/ble/ble_services/ble_cscs/
INCLUDES += -I../nrf51sdk_7.2/softdevice/s310/headers/
INCLUDES += -I../nrf51sdk_7.2/softdevice/common/softdevice_handler/

HEADERS = $(wildcard ./include/*.h)
HEADERS += $(wildcard ./cutest/*.h)
HEADERS += $(wildcard ../emotion/*.h)
HEADERS += $(wildcard ../emotion/libraries/*.h)
HEADERS += $(wildcard ../emotion/services/*.h)

SOURCES = $(wildcard ./*.c)
SOURCES += $(wildcard ./cutest/*.c)
SOURCES += $(wildcard ./libraries/*.c)
SOURCES += $(wildcard ./services/*.c)
SOURCES += ../emotion/libraries/speed_event_fifo.c
SOURCES += ../emotion/libraries/ctf_power.c
SOURCES += ../emotion/libraries/magnet.c
SOURCES += ../emotion/libraries/ctf_offset.c
SOURCES += ../emotion/libraries/simulation.c
SOURCES += ../emotion/libraries/fec_req_queue.c
SOURCES += ../emotion/libraries/power.c
SOURCES += ../emotion/libraries/erg_diag.c
SOURCES += ../emotion/libraries/raw_stream.c
SOURCES += ../emotion/libraries/resistance.c
SOURCES += ../emotion/libraries/boot_diag.c
SOURCES += ../emotion/libraries/battery.c
SOURCES += ../emotion/libraries/temperature.c
SOURCES += ../emotion/services/ble_ftms_codec.c
SOURCES += ../emotion/services/ble_ftms.c
SOURCES += ../emotion/services/ble_irt_admin_codec.c

POWER_SPEED_INCLUDES = $(INCLUDES) -I../nrf51sdk_7.2/libraries/gpiote/
POWER_SPEED_CFLAGS = $(CFLAGS) -DSVCALL_AS_NORMAL_FUNCTION
POWER_SPEED_SOURCES = ./cutest/CuTest.c
POWER_SPEED_SOURCES += ./power_speed/test_power_speed.c
POWER_SPEED_SOURCES += ../emotion/libraries/speed.c
POWER_SPEED_SOURCES += ../emotion/libraries/speed_event_fifo.c
POWER_SPEED_SOURCES += ../emotion/libraries/raw_stream.c
POWER_SPEED_SOURCES += ../emotion/libraries/power.c
POWER_SPEED_SOURCES += ../emotion/libraries/magnet.c

ANT_BP_CFLAGS = $(CFLAGS) -DSVCALL_AS_NORMAL_FUNCTION
ANT_BP_SOURCES = ./cutest/CuTest.c
ANT_BP_SOURCES += ./ant_bp/test_ant_bp.c
ANT_BP_SOURCES += ../emotion/services/ant_bike_power.c
ANT_BP_SOURCES += ../emotion/libraries/speed_event_fifo.c
ANT_BP_SOURCES += ../emotion/libraries/ctf_power.c
ANT_BP_SOURCES += ../emotion/libraries/ctf_offset.c

CALIBRATION_INCLUDES = $(INCLUDES) -I../nrf51sdk_7.2/libraries/gpiote/
CALIBRATION_CFLAGS = $(CFLAGS) -DSVCALL_AS_NORMAL_FUNCTION
CALIBRATION_SOURCES = ./cutest/CuTest.c
CALIBRATION_SOURCES += ./calibration/test_calibration.c
CALIBRATION_SOURCES += ../emotion/libraries/calibration.c
CALIBRATION_SOURCES += ../emotion/libraries/speed.c
CALIBRATION_SOURCES += ../emotion/libraries/speed_event_fifo.c
CALIBRATION_SOURCES += ../emotion/libraries/raw_stream.c
CALIBRATION_SOURCES += ../emotion/libraries/power.c
CALIBRATION_SOURCES += ../emotion/libraries/magnet.c

ANT_FEC_CFLAGS = $(CFLAGS) -DSVCALL_AS_NORMAL_FUNCTION
ANT_FEC_SOURCES = ./cutest/CuTest.c
ANT_FEC_SOURCES += ./ant_fec/test_ant_fec.c
ANT_FEC_SOURCES += ../emotion/services/ant_fec.c
ANT_FEC_SOURCES += ../emotion/libraries/fec_req_queue.c
ANT_FEC_SOURCES += ../emotion/libraries/magnet.c

CTF_OFFSET_SOURCES = ./cutest/CuTest.c
CTF_OFFSET_SOURCES += ./ctf_offset/test_ctf_offset.c
CTF_OFFSET_SOURCES += ../emotion/libraries/ctf_offset.c

PWM_INCLUDES = -I./pwm/include/ $(INCLUDES)
PWM_SOURCES = ./cutest/CuTest.c
PWM_SOURCES += ./pwm/test_pwm.c
PWM_SOURCES += ../emotion/libraries/nrf_pwm.c

ACCEL_SOURCES = ./cutest/CuTest.c
ACCEL_SOURCES += ./accelerometer/test_accelerometer.c
ACCEL_SOURCES += ../emotion/libraries/accelerometer.c
ACCEL_SOURCES += ../emotion/libraries/raw_stream.c

.PHONY: all clean

all: $(TARGET) $(POWER_SPEED_TARGET) $(ANT_BP_TARGET) $(CALIBRATION_TARGET) $(ANT_FEC_TARGET) $(CTF_OFFSET_TARGET) $(PWM_TARGET) $(ACCEL_TARGET)

$(TARGET): $(SOURCES) $(HEADERS) makefile
	$(CC) $(CFLAGS) -o $(TARGET) $(INCLUDES) $(SOURCES) $(LIB)

$(POWER_SPEED_TARGET): $(POWER_SPEED_SOURCES) $(HEADERS) makefile
	$(CC) $(POWER_SPEED_CFLAGS) -o $(POWER_SPEED_TARGET) $(POWER_SPEED_INCLUDES) $(POWER_SPEED_SOURCES) $(LIB)

$(ANT_BP_TARGET): $(ANT_BP_SOURCES) $(HEADERS) makefile
	$(CC) $(ANT_BP_CFLAGS) -o $(ANT_BP_TARGET) $(INCLUDES) $(ANT_BP_SOURCES) $(LIB)

$(CALIBRATION_TARGET): $(CALIBRATION_SOURCES) $(HEADERS) makefile
	$(CC) $(CALIBRATION_CFLAGS) -o $(CALIBRATION_TARGET) $(CALIBRATION_INCLUDES) $(CALIBRATION_SOURCES) $(LIB)

$(ANT_FEC_TARGET): $(ANT_FEC_SOURCES) $(HEADERS) makefile
	$(CC) $(ANT_FEC_CFLAGS) -o $(ANT_FEC_TARGET) $(INCLUDES) $(ANT_FEC_SOURCES) $(LIB)

$(CTF_OFFSET_TARGET): $(CTF_OFFSET_SOURCES) $(HEADERS) makefile
	$(CC) $(CFLAGS) -o $(CTF_OFFSET_TARGET) $(INCLUDES) $(CTF_OFFSET_SOURCES) $(LIB)

$(PWM_TARGET): $(PWM_SOURCES) $(HEADERS) $(wildcard ./pwm/include/*.h) makefile
	$(CC) $(CFLAGS) -o $(PWM_TARGET) $(PWM_INCLUDES) $(PWM_SOURCES) $(LIB)

$(ACCEL_TARGET): $(ACCEL_SOURCES) $(HEADERS) makefile
	$(CC) $(CFLAGS) -DBOARD_IRT_V2_REV_A1 -o $(ACCEL_TARGET) $(INCLUDES) $(ACCEL_SOURCES) $(LIB)

clean:
	$(RM) $(TARGET) $(POWER_SPEED_TARGET) $(ANT_BP_TARGET) $(CALIBRATION_TARGET) $(ANT_FEC_TARGET) $(CTF_OFFSET_TARGET) $(PWM_TARGET) $(ACCEL_TARGET)
