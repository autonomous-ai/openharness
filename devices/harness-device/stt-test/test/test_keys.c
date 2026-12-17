// gen_keys.py's header, from test/run.sh's made-up keys file: every value arrives as written, quotes and
// backslashes included, an empty one is empty, and an unknown key is left out.
#include <stdio.h>
#include <string.h>

#include "stt_keys.h"

int main(void)
{
    int bad = 0;
    bad |= strcmp(STT_WIFI_SSID, "Cafe \"Ph\xe1\xbb\x9f\" 2.4") != 0;
    bad |= strcmp(STT_WIFI_PASSWORD, "p;a\\ss=wo#rd") != 0;
    bad |= strcmp(STT_DEEPGRAM_API_KEY, "dg-test") != 0;
    bad |= strcmp(STT_NVIDIA_API_KEY, "") != 0;
    bad |= strcmp(STT_OPENAI_API_KEY, "sk-test") != 0;
    if (bad) { printf("FAIL stt_keys.h does not hold the keys file's values\n"); return 1; }
    printf("stt keys header: all tests passed\n");
    return 0;
}
