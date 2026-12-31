// What Chief's speaker knows of this dial's port. The dial has no chip that reads its supply, so nobody can see the port weaken: he is never louder than
// SPEECH_MOST (chief_build.h), and a loss of power while he speaks is kept in the flash, which the next start reads (audio/speech_power.h).
#include "audio/speech_power.h"
#include "board/power.h"
#include "sys/config_store.h"

#ifdef ESP_PLATFORM
#include "nvs.h"
static uint64_t kept(void)
{
    uint64_t v = 0;
    nvs_handle_t h;
    if (nvs_open("chief", NVS_READONLY, &h) != ESP_OK) return 0;
    (void)nvs_get_u64(h, "speech", &v);
    nvs_close(h);
    return v;
}
static void keep(uint64_t v)
{
    nvs_handle_t h;
    if (nvs_open("chief", NVS_READWRITE, &h) != ESP_OK) return;
    if (nvs_set_u64(h, "speech", v) == ESP_OK) (void)nvs_commit(h);
    nvs_close(h);
}
#else
extern uint64_t chief_sound_flash;
uint64_t chief_sound_flash;
static uint64_t kept(void) { return chief_sound_flash; }
static void keep(uint64_t v) { chief_sound_flash = v; }
#endif

// As a good port at rest, whatever it is: the volume is then found from what was borne alone.
bool power_supply(unsigned *vbus_mv, unsigned *vsys_mv, bool *limited)
{
    *vbus_mv = *vsys_mv = SUPPLY_GOOD_MV;
    *limited = false;
    return true;
}

static uint64_t s_kept;   // the speaker's task alone
uint64_t config_load_speech(void)
{
    s_kept = kept();
    const unsigned most = (uint8_t)(s_kept >> 8);
    // The Pro is silent on a port that did not bear the least volume, until one gives more. Here none ever seems to, and a cable pulled as he speaks looks
    // the same: so each start may try the least again.
    if (s_kept >> 40 && most < SPEECH_LEAST) return (s_kept & ~0xFF00ULL) | (uint64_t)SPEECH_LEAST << 8;
    return s_kept;
}
void config_save_speech(uint64_t v)
{
    if (v == s_kept) return;
    keep(v);
    s_kept = v;
}
