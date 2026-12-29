#include "cpu_load.h"

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

// Read once a minute from the render task's heartbeat. The system state array is static: 40 entries of TaskStatus_t
// are about 1.6 KB, which that task's stack is not asked to hold.
void cpu_load_sample(cpu_snapshot_t *out)
{
    static TaskStatus_t status[CPU_LOAD_TASKS_MAX];
    uint32_t total = 0;
    const UBaseType_t n = uxTaskGetSystemState(status, CPU_LOAD_TASKS_MAX, &total);
    out->at = total;
    out->n = 0;
    // An array too small for every task returns 0 and leaves the total unwritten: n stays 0, and that minute has no line.
    if (!n) return;
    for (UBaseType_t i = 0; i < n; i++) {
        cpu_task_t *t = &out->task[out->n++];
        t->id = status[i].xTaskNumber;
        t->run = status[i].ulRunTimeCounter;
        strncpy(t->name, status[i].pcTaskName, sizeof t->name - 1);
        t->name[sizeof t->name - 1] = 0;
        // ESP-IDF names each core's idle task IDLE0 and IDLE1.
        t->core = !strcmp(t->name, "IDLE0") ? 0 : !strcmp(t->name, "IDLE1") ? 1 : -1;
    }
}
