#include "pod/pod_nav.h"

#include <string.h>

#include "pod/pod_apps.h"

// The app in front on the computer, each time that is another one, until they pick one themselves; and where the app they were in has gone, that or the first.
static void one_app(pod_nav_t *n, const pod_model_t *m)
{
    uint8_t rows[POD_APPS_MAX];
    const int count = pod_line(m, rows), last = pod_live_max(count - 1);
    bool there = false, front = false;
    for (int i = 0; i < count; i++) {
        there |= !strcmp(n->app, m->apps[rows[i]].id);
        front |= !strcmp(m->app_shown, m->apps[rows[i]].id);
    }
    const bool goes = front && !n->picking && !n->held && strcmp(n->front, m->app_shown);   // while they choose, or a key does something, nothing moves
    if (goes) pod_copy_str(n->front, sizeof n->front, m->app_shown);
    if (count && (goes || !there)) {
        const char *to = front ? m->app_shown : m->apps[rows[0]].id;
        if (strcmp(n->app, to)) n->app_y = 0;
        pod_copy_str(n->app, sizeof n->app, to);
    }
    if (count < 2) n->picking = false;
    if (n->pick_y > last) n->pick_y = last;
}

void pod_nav_sync(pod_nav_t *n, const pod_model_t *m)
{
    if (POD_LIVE_BY_APP) one_app(n, m);
    if (POD_LIVE_BY_APP && !pod_line(m, NULL)) return;   // the cable is out: the keys stay as they were, and so does the app until it is told again
    const int most = pod_live_max(pod_home_keys(m));
    if (n->live_y > most) n->live_y = most;
    if (!n->app[0]) return;
    // The line comes before the agents of a new app: what is in it stays chosen, whoever of them is there yet.
    uint8_t rows[POD_APPS_MAX];
    bool listed = false;
    for (int i = pod_line(m, rows) - 1; i >= 0; i--) listed |= !strcmp(n->app, m->apps[rows[i]].id);
    if (!listed) n->app[0] = 0;
    const int last = pod_live_max(pod_members(n, m, NULL));
    if (n->app_y > last) n->app_y = last;
}

int pod_line(const pod_model_t *m, uint8_t rows[POD_APPS_MAX])
{
    const int n = pod_apps_cards(m, rows, POD_APPS_MAX);
    return n > 1 || POD_LIVE_BY_APP ? n : 0;
}

int pod_members(const pod_nav_t *nav, const pod_model_t *m, const pod_agent_t **out)
{
    int n = 0;
    for (int i = 0; i < m->agent_count; i++) {
        const pod_agent_t *a = &m->agents[i];
        if (!pod_home_key(m, a) || (nav->app[0] && !pod_in_app(a, nav->app))) continue;
        if (out) out[n] = a;
        n++;
    }
    // The personal order, also inside an app.
    if (out) for (int i = 1; i < n; i++) {
        const pod_agent_t *a = out[i];
        int j = i;
        while (j) {
            const pod_agent_t *b = out[j-1];
            if (a->live_question != b->live_question ? !a->live_question :
                !a->live_order || (b->live_order && b->live_order <= a->live_order)) break;
            out[j--] = b;
        }
        out[j] = a;
    }
    return n;
}

// ---- what goes on by itself -----------------------------------------------------------------------------------

// Where it is after `part` of its time, 0 .. 1: it leaves `from` as if it were to come `start` px far at its first speed, and is at rest at 0.
static float glides(float from, float start, float part)
{
    return from * (1 - part * part * (3 - 2 * part)) + start * part * (1 - part) * (1 - part);
}

int pod_glide(const pod_glide_t *g, uint32_t now)
{
    if (!g->takes) return g->from;
    if (now - g->at >= g->takes) return 0;
    const float at = glides((float)g->from, g->speed * (float)g->takes, (float)(now - g->at) / (float)g->takes);
    return (int)(at < 0 ? at - .5f : at + .5f);
}

int pod_give(int past) { return past * POD_GIVE / ((past < 0 ? -past : past) + 4 * POD_GIVE); }

void pod_glide_to(pod_glide_t *g, int from, int to, int speed, int give, uint32_t now)
{
    enum { LEAST = 200, ROW = 350, FAR = 900, FASTEST = 3000 };   // FASTEST: half a row from one picture to the next. Beyond that the rows seem to run back
    const float sign = speed < 0 ? -1 : 1, fast = sign * (float)speed > FASTEST ? FASTEST : sign * (float)speed;
    const float way = sign * (float)(to - from), far = way < 0 ? -way : way;
    // Slowed down evenly, as by friction, it takes twice as long as at its first speed. One that hardly moved takes the longer the farther it has to go.
    float takes = fast >= POD_GOES_ON ? 2000 * far / fast : LEAST + (ROW - LEAST) * far / (POD_LIVE_STEP / 2);
    const float most = far > POD_LIVE_STEP ? FAR : ROW;
    takes = takes < LEAST ? LEAST : takes > most ? most : takes;
    // With little way left it brakes harder, so that it does not come past its place, or not by more than it may give.
    float start = fast * takes / 1000;
    for (; start > 1; start *= .9f) {
        const float turns = start / (3 * start - 6 * way);
        if (start <= 3 * way || glides(-way, start, turns) <= (float)give) break;
    }
    *g = far || start > 1 ? (pod_glide_t){from - to, sign * start / takes, now, (uint32_t)takes} : (pod_glide_t){0};
}

int pod_glide_go(pod_glide_t *g, int from, int speed, int limit, int step, uint32_t now)
{
    enum { MOST = 6 * POD_LIVE_STEP };
    const int sign = speed < 0 ? -1 : 1, fast = sign * speed, on = fast * (fast / 10) / 1000;   // it loses 5,000 px a second in each: a stroke goes on by a row, a quick flick by several
    int to = from + sign * (on > MOST ? MOST : on);
    if (step) {
        to = to < 0 ? 0 : (to + step / 2) / step * step;
        if (fast >= POD_GOES_ON && sign * (to - from) <= 0) to += sign * step;   // never back against the finger
    }
    to = to < 0 ? 0 : to > limit ? limit : to;
    pod_glide_to(g, from, to, speed, to == 0 || to == limit ? POD_GIVE : 0, now);
    return to;
}
