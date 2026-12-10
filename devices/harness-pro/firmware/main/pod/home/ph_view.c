// The entry point: ph_render paints the ground and dispatches on the mode, then on the top frame.
#include <string.h>

#include "pod/home/ph.h"
#include "pod/pod_view_shared.h"
#include "pro_canvas.h"

static bool talk_frame(pod_view_t v) { return v == POD_V_TALK || v == POD_V_AGENT || v == POD_V_RECAP; }

// The Recents row Talk's frame was opened from, for an agent the model does not hold (a Recents agent may be outside the ring): its
// name and engine, NULL when no row names it either.
static const pod_talked_t *talked_row(const pod_nav_t *nav, const pod_model_t *m)
{
    const char *id = nav->stack[nav->depth - 1].agent;
    for (int i = 0; i < m->talked_count; i++)
        if (!strcmp(m->talked[i].id, id)) return &m->talked[i];
    return NULL;
}
static uint32_t talk_started(const pod_nav_t *nav) { return nav->sending ? nav->send_started_ms : nav->talk_started_ms; }

void ph_needs_talk_frame(pod_out_frame_t *f, const pod_nav_t *nav, pod_model_t *m, uint32_t now_ms)
{
    const pod_view_t v = nav->stack[nav->depth - 1].view;
    if (v == POD_V_AGENT) ph_view_agent(f, nav, m, now_ms);
    else if (v == POD_V_RECAP) ph_view_recap(f, nav, m, now_ms);
    else {   // Pets' listening (sending) screen, as ph_view_talk draws it, its name clear of the ‹
        const pod_agent_t *a = pod_view_agent_of(nav, m);
        const pod_talked_t *r = a ? NULL : talked_row(nav, m);
        ph_talk_scene_w(f, a ? a->engine : r ? r->engine : NULL, a ? a->name : r ? r->name : NULL, PH_NEEDS_TITLE_W, nav->sending,
                        talk_started(nav), now_ms);
    }
}

uint32_t ph_needs_talk_frame_next_ms(const pod_nav_t *nav, const pod_model_t *m, uint32_t now_ms)
{
    const pod_view_t v = nav->stack[nav->depth - 1].view;
    if (v != POD_V_TALK) return ph_room_next_ms(nav, m, now_ms);
    if (pod_view_agent_of(nav, m)) return ph_talk_next_ms(nav, m, now_ms);
    const pod_talked_t *r = talked_row(nav, m);
    return ph_talk_scene_next_ms(r ? r->engine : NULL, r ? r->name : NULL, nav->sending, talk_started(nav), now_ms);
}

// The Needs mode (the Inbox mode): the Reply's sent check owns the glass, then the card's page; else the stack's screen, with the band
// over a Talk list or Pets' room, and the lists' ‹ over Talk's frame last, so its hit wins. The update screen is the glue's, drawn
// instead of this.
static void needs_render(pod_out_frame_t *f, const pod_nav_t *nav, pod_model_t *m, uint32_t now_ms)
{
    if (nav->card.sent_check) { ph_needs_sent(f); return; }
    if (nav->card.up) { ph_needs_page(f, nav, m, now_ms); return; }
    const pod_view_t top = nav->depth ? nav->stack[nav->depth - 1].view : POD_V_CALM;
    if (talk_frame(top)) ph_needs_talk_frame(f, nav, m, now_ms);
    else if (top == POD_V_TALK_LIST) ph_needs_talk_list(f, nav, m, now_ms);
    else if (top == POD_V_TABS_LIST) ph_needs_tabs_list(f, nav, m, now_ms);
    else if (top == POD_V_AGENTS_LIST) ph_needs_agents_list(f, nav, m, now_ms);
    else ph_needs_calm(f, nav, m, now_ms);   // the root
    ph_band(f, nav, m);   // over the list, its hit last so it wins where they overlap
    if (talk_frame(top)) ph_needs_back(f, ph_band_count(nav, m, NULL) > 0 ? PH_NAME_CY_BAND - PH_NAME_CY : 0);
}

void ph_render(pod_out_frame_t *f, const pod_nav_t *nav, pod_model_t *m, uint32_t now_ms)
{
    pod_model_clock(m, now_ms);
    f->hit_count = 0;
    f->scene->background = ht_rgb(PH_GROUND);   // the scene's own clear colour: no 720 x 720 ground rect to overdraw
    if (m->mode == POD_MODE_NEEDS) { needs_render(f, nav, m, now_ms); return; }
    if (nav->card.up) { ph_view_need(f, nav, m, now_ms); return; }   // over the stack, which stays as it was under it
    const pod_frame_t *top = nav->depth ? &nav->stack[nav->depth - 1] : NULL;
    if (!top || top->view == POD_V_TABS || top->view == POD_V_TAB) ph_view_home(f, nav, m, now_ms);   // a TAB frame is never reached in Pets: if one shows, it draws Home
    else if (top->view == POD_V_AGENT) ph_view_agent(f, nav, m, now_ms);
    else if (top->view == POD_V_RECAP) ph_view_recap(f, nav, m, now_ms);
    else if (top->view == POD_V_TALK) ph_view_talk(f, nav, m, now_ms);
    else if (top->view == POD_V_INBOX) ph_view_inbox(f, nav, m, now_ms);
    ph_band(f, nav, m);   // over the view, its hit last so it wins where they overlap; the glue's toast is drawn later and covers it
}
