// Host-test stand-in for esp_private/periph_ctrl.h.
#pragma once
#define PERIPH_RCC_ATOMIC() for (int once = 1; once; once = 0)
