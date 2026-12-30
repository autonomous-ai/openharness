// Where the person is on the glass: the light, the decisions left of it, Live right of it. Pure C11: no drawing, no I/O, no
// clock. Agents and apps are named by id, so a change of the model leaves nothing dangling.
#pragma once
#include <stdbool.h>
#include <stdint.h>

#include "pod/pod_model.h"

// As they lie side by side: a swipe goes to the next one. The Pro starts on the light.
typedef enum { POD_DECISIONS, POD_LIGHT, POD_LIVE } pod_screen_t;

typedef struct {
    pod_screen_t screen;
    // Live
    char agent[ID_MAX];           // a closer look at this agent, "" the grid
    char app[CABLE_APP_ID_MAX];   // the app whose agents the grid shows, "" everyone
    int live_y, app_y;            // how far everyone's grid is scrolled, and that of the app
    int apps_x;                   // and the line of the apps over it
} pod_nav_t;

// After every change of the model: what is gone is left. A closer look at an agent that went is the grid again, and an app
// that is no longer in the line is everyone.
void pod_nav_sync(pod_nav_t *, const pod_model_t *);

// The line over the grid, after All: the apps that have agents, as rows of the model's, our own first. With one alone there is
// nothing to choose, and the line is All. Who the grid shows, in its order.
int pod_line(const pod_model_t *, uint8_t rows[POD_APPS_MAX]);
int pod_members(const pod_nav_t *, const pod_model_t *, const pod_agent_t **out);

// Live's keys, three by three: where the first row begins, under the names, and how far it is from one to the next.
enum { POD_LIVE_TOP = 70, POD_LIVE_COLS = 3, POD_LIVE_STEP = 210 };
static inline int pod_live_max(int count)
{
    const int rows = (count + POD_LIVE_COLS - 1) / POD_LIVE_COLS;
    return rows > POD_LIVE_COLS ? (rows - POD_LIVE_COLS) * POD_LIVE_STEP : 0;
}
