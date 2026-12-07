// Host-test stand-in for hal/rtc_io_ll.h: the test records which function an LP pad is given.
#pragma once
#define RTCIO_LL_FUNC_DIGITAL 1 // IDF's value on the ESP32-P4
void rtcio_ll_function_select(int gpio, int func);
