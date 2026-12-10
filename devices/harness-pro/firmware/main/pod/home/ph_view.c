// The entry point: ph_render paints the ground and dispatches on the mode, then on the top frame.
#include "pod/home/ph.h"
#include "pro_canvas.h"

// The Needs mode (the Inbox mode): its voice owns the glass, then the card's page; else the stack's screen, with the band over a
// Talk list. The update screen is the glue's, drawn instead of this.
static void needs_render(pod_out_frame_t *f, const pod_nav_t *nav, pod_model_t *m, uint32_t now_ms)
{
    const pod_listen_t *v = &nav->listen;
    if (v->on && v->checked) { ph_needs_sent(f); return; }
    if (v->on) { ph_talk_scene(f, v->engine, v->name, v->sending, v->started_ms, now_ms); return; }
    if (nav->card.up) { ph_needs_page(f, nav, m, now_ms); return; }
    const pod_view_t top = nav->depth ? nav->stack[nav->depth - 1].view : POD_V_CALM;
    if (top == POD_V_TALK_LIST) ph_needs_talk_list(f, nav, m, now_ms);
    else if (top == POD_V_TABS_LIST) ph_needs_tabs_list(f, nav, m, now_ms);
    else if (top == POD_V_AGENTS_LIST) ph_needs_agents_list(f, nav, m, now_ms);
    else ph_needs_calm(f, nav, m, now_ms);   // the root
    ph_band(f, nav, m);   // over the list, its hit last so it wins where they overlap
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
