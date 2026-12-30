#include <stdio.h>
#include <stdint.h>
#include "cutest/CuTest.h"

CuSuite* cu_getsuite_ctf_power(void);
CuSuite* cu_getsuite_magnet(void);
CuSuite* cu_getsuite_simulation(void);
CuSuite* cu_getsuite_fec_req_queue(void);
CuSuite* cu_getsuite_speed_fifo(void);
CuSuite* cu_getsuite_erg_diag(void);
CuSuite* cu_getsuite_raw_stream(void);
CuSuite* cu_getsuite_resistance(void);
CuSuite* cu_getsuite_boot_diag(void);
CuSuite* cu_getsuite_temperature(void);
CuSuite* cu_getsuite_battery(void);
CuSuite* cu_getsuite_ble_ftms(void);
CuSuite* cu_getsuite_ble_irt_admin(void);
//CuSuite* cu_getsuite_ant_bg_scanner(void);
CuSuite* cu_getsuite_ant_fec(void);

static int RunAllTests(void)
{
    CuString *output = CuStringNew();
    CuSuite* suite = CuSuiteNew();

    CuSuiteAddSuite(suite, cu_getsuite_ctf_power());
    CuSuiteAddSuite(suite, cu_getsuite_magnet());
    CuSuiteAddSuite(suite, cu_getsuite_simulation());
    CuSuiteAddSuite(suite, cu_getsuite_fec_req_queue());
    CuSuiteAddSuite(suite, cu_getsuite_speed_fifo());
    CuSuiteAddSuite(suite, cu_getsuite_erg_diag());
    CuSuiteAddSuite(suite, cu_getsuite_raw_stream());
    CuSuiteAddSuite(suite, cu_getsuite_resistance());
    CuSuiteAddSuite(suite, cu_getsuite_boot_diag());
    CuSuiteAddSuite(suite, cu_getsuite_temperature());
    CuSuiteAddSuite(suite, cu_getsuite_battery());
    CuSuiteAddSuite(suite, cu_getsuite_ble_ftms());
    CuSuiteAddSuite(suite, cu_getsuite_ble_irt_admin());
    //CuSuiteAddSuite(suite, cu_getsuite_ant_bg_scanner());
    //CuSuiteAddSuite(suite, cu_getsuite_ant_fec());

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
