#pragma once
// The daemon's app list, read off the model alone: the Pro's Home and the Max's Apps page share it, so the Max reaches
// it without pod_view. Pure C11: no drawing, no I/O, no clock.
#include "pod/pod_model.h"

#define POD_APP_HARNESS "harness"   // the app id of Harness itself: its agents are the tabs
// The pill condition: a window, the daemon's apps.switch, and another app (an app row with agents that is not Harness). While it
// holds, Home has two levels: level 1 the app list (the Harness card, then the other apps' cards), level 2 Harness's tabs with
// the Tabs | Apps pill.
bool pod_home_switch(const pod_model_t *);
// The app cards: indices into m->apps in the daemon's order, the rows with agents, minus Harness while the pill condition holds
// (the Harness card stands for it). Returns how many (out may be NULL).
int pod_home_app_cards(const pod_model_t *, uint8_t *out, int cap);
// The agents of an app's ring, in the order of the latest agents.* list (the daemon's, as the round dial shows it; never
// sorted by state here): the agents on that list whose host is app_id, only while it is the app shown (the daemon sends
// `apps` before the ring, so until the new app's ring comes the list is still the old app's). Returns how many.
int pod_app_agents(const pod_model_t *, const char *app_id, const pod_agent_t *out[], int max);
// Every app that has agents, as cards to pick from: indices into m->apps, the harness row first when it has agents, then
// the other rows with agents in the daemon's order. Returns how many and writes at most cap (out may be NULL).
int pod_apps_cards(const pod_model_t *, uint8_t *out, int cap);
