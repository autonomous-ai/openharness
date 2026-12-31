// Today's driver, whole, on the codecs of test_chief_sound.c.
#include "esp_codec_dev_defaults.h"
const audio_codec_gpio_if_t *audio_codec_new_gpio(void);
int audio_codec_delete_gpio_if(const audio_codec_gpio_if_t *c);
#include "../main/audio_capture.c"
void today_task(void) { beep_task(NULL); }
void today_overrun(void) { (void)rx_overrun(NULL, NULL, NULL); }
