#pragma once
#include <stdint.h>

typedef struct cJSON cJSON;
enum {
    CABLE_FEATURE_FORM = 1u << 0,
    CABLE_FEATURE_SELECTION = 1u << 1,
    CABLE_FEATURE_VISIT = 1u << 2,
    CABLE_FEATURE_DRAFT = 1u << 3,
    CABLE_FEATURE_QUESTIONS = 1u << 4,
    CABLE_FEATURE_AGENTS_REFRESH = 1u << 5,
    // The daemon will carry this device's preferences to the desktop app and send back changes. A
    // device that does not see it keeps its own settings screens; nothing here is load-bearing for a
    // session, so an older daemon simply never asks.
    CABLE_FEATURE_SETTINGS = 1u << 6,
    // The daemon lists the other apps on the window's tab and takes a pick there, so the TABS screen
    // can offer its TABS | APPS switch. An older daemon would ignore that pick, so without it there is
    // no switch.
    CABLE_FEATURE_APPS_SWITCH = 1u << 7,
    // The daemon sends a question the dial was already told back as a `tier: "list"` row. Without it
    // the dial treats such a frame as an alert, so an older daemon never mutes a ring.
    CABLE_FEATURE_QUESTION_TIER = 1u << 8,
    // The daemon sends the Needs you rows (`needs`) and takes an answer to one: `replyId`, `clarify`, `agent.open`'s `id`.
    // Without it the dial has today's screens, with no buttons.
    CABLE_FEATURE_NEEDS = 1u << 9,
    // The daemon answers `needs.text` with a card's whole text. Without it the page shows the row's line.
    CABLE_FEATURE_NEEDS_TEXT = 1u << 10,
    // The computer has Chief: his face takes the glass (ui/habitat/faces.h). Without it the dial has today's.
    CABLE_FEATURE_CHIEF = 1u << 11,
};

// Optional welcome field. Older daemons omit it and retain the core voice,
// pane, tab, scroll, machine and model controls. Unknown names are ignored.
uint32_t cable_features_parse(const cJSON *welcome);
