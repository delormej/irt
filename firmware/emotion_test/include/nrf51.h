#ifndef NRF51_H__
#define NRF51_H__

#include <stdint.h>

// Host test stub
typedef struct {
    uint32_t DEVICEID[2];
} NRF_FICR_Type;

extern NRF_FICR_Type *NRF_FICR;

#endif // NRF51_H__
