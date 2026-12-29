// Where the person is on the glass: the light, the decisions left of it, Live right of it. Pure C11: no drawing, no I/O, no
// clock. Agents, tabs and apps are named by id, so a change of the model leaves nothing dangling.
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
    char team_id[SWARM_ID_MAX];   // the tab or app the grid is of, "" everyone
    bool team_app;                // team_id is an app's: apps and tabs are named apart
    int live_y, members_y;        // how far everyone's grid is scrolled, and that of the tab or app
    int filters_x;                // and the names over it
    uint8_t live_cols;            // tiles in a row, one size for every grid; 0, never set, is three
} pod_nav_t;

// The next size of the tiles. The first one shown stays in sight.
void pod_nav_size(pod_nav_t *);
// After every change of the model: what is gone is left. A closer look at an agent that went is the grid again, and a tab
// or an app with nobody in it is everyone.
void pod_nav_sync(pod_nav_t *, const pod_model_t *);

// The names over the grid: tab indices, then POD_TEAM_APP + an app's index. Who the grid shows, in its order.
enum { POD_TEAM_APP = 32 };
_Static_assert(POD_TEAM_APP >= POD_TABS_MAX, "an app is never taken for a tab");
int pod_teams(const pod_model_t *, int *rows);
int pod_members(const pod_nav_t *, const pod_model_t *, const pod_agent_t **out);

enum { POD_LIVE_TOP = 84, POD_LIVE_HEIGHT = 630 };
static inline int pod_live_cols(const pod_nav_t *nav) { return nav->live_cols ? nav->live_cols : 3; }
static inline int pod_live_step(int cols) { return POD_LIVE_HEIGHT / cols; }
static inline int pod_live_max(const pod_nav_t *nav, int count)
{
    const int cols = pod_live_cols(nav);
    const int rows = (count + cols - 1) / cols;
    return rows > cols ? (rows - cols) * pod_live_step(cols) : 0;
}
