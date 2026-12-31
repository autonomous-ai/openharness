// What Chief's speaker knows of this dial's port. The dial has no chip that reads its supply, so nobody can see the port weaken: a loss of
// power while he speaks is kept in the flash, and the next start is quieter (audio/speech_power.h). At 60 and at 80 he was too quiet on it, and at 93, pushed 12 dB into
// the limiter, the speaker rattled (31 December).
// What full scale asks of the board, by its schematic and the datasheets, and 90 is 1.5 dB under it: the ES8311 gives 1 Vrms, and the NS4150B doubles it (300k / 150k). A tone as loud as that is 0.5 W in
// the speaker's 8 ohms, and both the speaker (1 W) and the amplifier (1.3 W at 1 %) take it. A clip's highest peak draws some 220 mA from the port, its mean 15.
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
    return s_kept = kept();
}
void config_save_speech(uint64_t v)
{
    if (v == s_kept) return;
    keep(v);
    s_kept = v;
}
