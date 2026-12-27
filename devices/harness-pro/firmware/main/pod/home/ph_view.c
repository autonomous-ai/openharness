// The Pets entry point: ph_render paints the ground and dispatches on the top frame.
#include "pod/home/ph.h"
#include "pro_canvas.h"

// A persistent landmark on every detail screen. On a recap the text begins below this control.
static void live_shortcut(pod_out_frame_t *f, bool chief)
{
    ht_scene_t *s = f->scene;
    ht_pro_rect_aa(s, 20, 15, 138, 60, 30, ht_rgb(0x18322A));
    if (chief) ph_text(s,54,45,100,&ph_sb_26,PH_PILL_WORK,"Chief");
    else {
        for (int i = 0; i < 4; i++) ht_pro_rect_aa(s, 40 + i % 2 * 15, 32 + i / 2 * 15, 11, 11, 3, ht_rgb(PH_PILL_WORK));
        ph_text(s, 80, 45, 68, &ph_sb_26, PH_PILL_WORK, "Live");
    }
    pod_hit_add(f, 0, 0, 174, 90, POD_A_TABS, 0);
}

void ph_render(pod_out_frame_t *f, const pod_nav_t *nav, pod_model_t *m, uint32_t now_ms)
{
    pod_model_clock(m, now_ms);
    f->hit_count = 0;
    f->filters_max = 0;
    f->scene->background = ht_rgb(PH_GROUND);   // the scene's own clear colour: no 720 x 720 ground rect to overdraw
    if (nav->card.up) { ph_view_need(f, nav, m, now_ms); return; }   // over the stack, which stays as it was under it
    const pod_frame_t *top = nav->depth ? &nav->stack[nav->depth - 1] : NULL;
    if (m->chief.enabled && m->chief.team && top && (top->view == POD_V_AGENT || top->view == POD_V_RECAP)) {
        ph_chief_agent(f,nav,m,now_ms);
        return;
    }
    if (!top || top->view == POD_V_TABS || top->view == POD_V_TAB) ph_view_home(f, nav, m, now_ms);   // a TAB frame is never reached in Pets: if one shows, it draws Home
    else if (top->view == POD_V_AGENT) ph_view_agent(f, nav, m, now_ms);
    else if (top->view == POD_V_RECAP) ph_view_recap(f, nav, m, now_ms);
    else if (top->view == POD_V_TALK) ph_view_talk(f, nav, m, now_ms);
    else if (top->view == POD_V_INBOX) ph_view_inbox(f, nav, m, now_ms);
    if (top && ((top->view == POD_V_TABS && top->scroll == POD_HOME_WORKING) ||
                (m->chief.enabled && top->view == POD_V_INBOX))) return;
    if (top && (top->view == POD_V_AGENT || top->view == POD_V_RECAP || top->view == POD_V_INBOX) &&
        f->asks < POD_ASKS_OPEN && m->linked) live_shortcut(f, m->chief.enabled && !m->chief.team);
    ph_band(f, nav, m);   // over the view, its hit last so it wins where they overlap; the glue's toast is drawn later and covers it
}
