#pragma once
// The apps and who is in them, read off the model alone, for the Pro's Live and the Max's Apps page. Pure C11: no drawing, no I/O, no clock.
#include "pod/pod_model.h"

#define POD_APP_HARNESS "harness"   // the app id of our own
// The agent lives in that app. One that says no app is our own.
bool pod_in_app(const pod_agent_t *, const char *app_id);
// Every app that has agents, as cards to pick from: indices into m->apps, the harness row first when it has agents, then
// the other rows with agents in the daemon's order. Returns how many and writes at most cap (out may be NULL).
int pod_apps_cards(const pod_model_t *, uint8_t *out, int cap);
