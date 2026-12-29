#pragma once
#include <stdint.h>

typedef struct cJSON cJSON;
// The Pro reads eight welcome features: the player library (the daemon answers `player.library.get`), `resync`,
// `apps.switch`, `question.tier`, `needs`, `needsText`, `needsIgnore` and `ask`.
enum {
    CABLE_FEATURE_PLAYER_LIBRARY = 1u << 0,
    CABLE_FEATURE_RESYNC = 1u << 1,   // the daemon answers `resync` with a full snapshot (older ones do not know it)
    CABLE_FEATURE_APPS_SWITCH = 1u << 2,     // the daemon lists the window's apps and takes an `app.pick` (older ones ignore it)
    CABLE_FEATURE_QUESTION_TIER = 1u << 3,   // a re-told question comes as `tier: "list"`; without it every one is an alert
    CABLE_FEATURE_NEEDS = 1u << 4,           // the daemon sends the Needs you rows (`needs`) and takes `clarify`
    CABLE_FEATURE_NEEDS_TEXT = 1u << 5,      // the daemon answers `needs.text` with a card's whole text
    CABLE_FEATURE_NEEDS_IGNORE = 1u << 6,    // the daemon takes `needs.ignore` (the card's ✕ clears its row)
    CABLE_FEATURE_ASK = 1u << 7,             // the daemon takes `ask` (the pet's Status and Needs me, #5643)
};

// Optional welcome field. Older daemons omit it; unknown names are ignored. More than 16 entries, or an
// entry that is not a string, makes the whole result 0.
uint32_t cable_features_parse(const cJSON *welcome);
