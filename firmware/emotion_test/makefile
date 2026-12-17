CC = gcc
CFLAGS = -g -Wall -DANT_STACK_SUPPORT_REQD -DNRF51
TARGET = test.exe
POWER_SPEED_TARGET = test_power_speed.exe
LIB = -lm -std=gnu99

INCLUDES = -I./
INCLUDES += -I./include/
INCLUDES += -I../emotion/
INCLUDES += -I../emotion/services/
INCLUDES += -I../emotion/libraries/
INCLUDES += -I../emotion/libraries/math/
INCLUDES += -I../nrf51sdk_7.2/libraries/util/
INCLUDES += -I../nrf51sdk_7.2/libraries/timer/
INCLUDES += -I../nrf51sdk_7.2/libraries/scheduler/
INCLUDES += -I../nrf51sdk_7.2/drivers_nrf/hal/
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
SOURCES += $(wildcard ../emotion/libraries/math/*.c)
SOURCES += ../emotion/libraries/ctf_power.c
SOURCES += ../emotion/libraries/magnet.c
SOURCES += ../emotion/libraries/ctf_offset.c
SOURCES += ../emotion/libraries/simulation.c
SOURCES += ../emotion/libraries/fec_req_queue.c
SOURCES += ../emotion/libraries/power.c
SOURCES += ../emotion/libraries/resistance.c
SOURCES += ../emotion/libraries/boot_diag.c

POWER_SPEED_INCLUDES = $(INCLUDES) -I../nrf51sdk_7.2/libraries/gpiote/
POWER_SPEED_CFLAGS = $(CFLAGS) -DSVCALL_AS_NORMAL_FUNCTION
POWER_SPEED_SOURCES = ./cutest/CuTest.c
POWER_SPEED_SOURCES += ./power_speed/test_power_speed.c
POWER_SPEED_SOURCES += ../emotion/libraries/speed.c
POWER_SPEED_SOURCES += ../emotion/libraries/speed_event_fifo.c
POWER_SPEED_SOURCES += ../emotion/libraries/power.c
POWER_SPEED_SOURCES += ../emotion/libraries/magnet.c

.PHONY: all clean

all: $(TARGET) $(POWER_SPEED_TARGET)

$(TARGET): $(SOURCES) $(HEADERS) makefile
	$(CC) $(CFLAGS) -o $(TARGET) $(INCLUDES) $(SOURCES) $(LIB)

$(POWER_SPEED_TARGET): $(POWER_SPEED_SOURCES) $(HEADERS) makefile
	$(CC) $(POWER_SPEED_CFLAGS) -o $(POWER_SPEED_TARGET) $(POWER_SPEED_INCLUDES) $(POWER_SPEED_SOURCES) $(LIB)

clean:
	$(RM) $(TARGET) $(POWER_SPEED_TARGET)
