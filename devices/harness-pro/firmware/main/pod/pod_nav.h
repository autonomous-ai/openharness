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
    char app[CABLE_APP_ID_MAX];   // the app whose agents the grid shows, "" everyone
    int live_y, app_y;            // how far everyone's grid is scrolled, and that of the app
    int apps_x;                   // and the line of the apps over it
    uint32_t slides_at;           // when Live's keys last changed places by themselves, 0 never: they glide there for POD_SLIDE_MS
    int slides_by;                // and how far the grid itself went with that, up to where it is now
    // The round dial, which shows one app at a time: the other apps to pick from are on the glass, and how far they are scrolled; and the app in front on the
    // computer that it last followed.
    bool picking;
    bool held;                    // a key does something: the app in front is followed as that is over
    int pick_y;
    char front[CABLE_APP_ID_MAX];
    int away, apps_away;          // how far from there the grid and that line are drawn: they glide to their place, or are pulled past their end
} pod_nav_t;

// After every change of the model: an app that is no longer in the line is everyone.
void pod_nav_sync(pod_nav_t *, const pod_model_t *);

// The line over the grid, after All: the apps that have agents, as rows of the model's, our own first. With one alone there is
// nothing to choose, and the line is All. Who the grid shows, in its order.
int pod_line(const pod_model_t *, uint8_t rows[POD_APPS_MAX]);
int pod_members(const pod_nav_t *, const pod_model_t *, const pod_agent_t **out);

enum { POD_SLIDE_MS = 300 };   // Live's keys glide to other places, and no finger presses one for so long
// Live's keys, three by three: where the first row begins, under the names, and how far it is from one to the next.
// The round dial has pages: a row is a page's agents there, and one of them fills the glass.
#ifndef POD_LIVE_BY_APP   // Live is of one app, and there is no All
#define POD_LIVE_BY_APP 0
#endif
#ifndef POD_LIVE_TOP
#define POD_LIVE_TOP 78
#endif
#ifndef POD_LIVE_COLS
#define POD_LIVE_COLS 3
#endif
#ifndef POD_LIVE_ROWS   // on the glass at once
#define POD_LIVE_ROWS 3
#endif
#ifndef POD_LIVE_STEP
#define POD_LIVE_STEP 210
#endif
static inline int pod_live_max(int count)
{
    const int rows = (count + POD_LIVE_COLS - 1) / POD_LIVE_COLS;
    return rows > POD_LIVE_ROWS ? (rows - POD_LIVE_ROWS) * POD_LIVE_STEP : 0;
}

// ---- what goes on by itself -----------------------------------------------------------------------------------
// A finger leaves, and what it moved goes on: as fast as the finger was, slower and slower, until it rests at its place.
typedef struct {
    int from;         // how far it was from its place as this began. For 0 ms: there it stays, under a finger
    float speed;      // and how fast it went, px a ms
    uint32_t at, takes;
} pod_glide_t;
int pod_glide(const pod_glide_t *, uint32_t now_ms);   // how far from its place it is now
enum { POD_GIVE = 14, POD_GOES_ON = 250, POD_NEARLY = 12 };   // px past an end that it gives way, at the most; px a second from which a finger means the next row; px before its place where it is as good as there
int pod_give(int past);                                // how far it follows a finger that pulls it so far past its end
// It stands at `from` and is let go at `speed`, px a second. Where it comes to rest, between 0 and `limit`: on a whole `step`, or for a step of 0 anywhere.
int pod_glide_go(pod_glide_t *, int from, int speed, int limit, int step, uint32_t now_ms);
// It goes to `to`, `give` px past it at the most.
void pod_glide_to(pod_glide_t *, int from, int to, int speed, int give, uint32_t now_ms);
