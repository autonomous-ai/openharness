#include <stdio.h>
#include <string.h>

#include "pod/home/ph.h"
#include "pod/pod_view_shared.h"
#include "pro_canvas.h"

bool ph_has_recap(const pod_agent_t *a)
{
    for (int i = 0; i < a->recap_lines; i++)
        if (a->recap[a->line_at[i]]) return true;
    return false;
}

pod_scene_t ph_work_scene(const pod_agent_t *a)
{
    const ht_pet_t *p = pod_pet_for(a->engine);
    return a->work_alt && p && p->working_alt ? POD_SCENE_WORK_ALT : POD_SCENE_WORK;
}
pod_scene_t ph_room_scene(const pod_model_t *m, const pod_agent_t *a)
{
    pod_state_t st = pod_model_eff(m, a);
    if (st == POD_WORKING) return ph_work_scene(a);
    if (st == POD_ASKING) return POD_SCENE_ASK;
    if (st == POD_OFFLINE) return POD_SCENE_REST;
    const pod_unread_t *u = pod_model_unread_find(m, a->id);
    if (pod_model_turn_failed(m, a)) return POD_SCENE_REST;
    return ph_has_recap(a) || (u && u->kind == POD_UNREAD_FINISHED) ? POD_SCENE_RELAX : POD_SCENE_REST;
}

enum { NAME_MAX_W = 520 };   // it ends before Chief's light, at the right

// A title in rgb centred on x = 360 and on y = cy (the room's name), cut with an ellipsis at NAME_MAX_W.
static void title(ht_scene_t *s, const char *t, int cy, unsigned rgb, int width)
{
    char buf[sizeof((pod_agent_t *)0)->name + 4];
    snprintf(buf, sizeof buf, "%s", t);
    for (char *c = buf; *c; c++) if (*c == '\n' || *c == '\r' || *c == '\t') *c = ' ';
    const ht_pro_font_t *f = &ph_sb_26;
    if (ht_pro_width(f, buf) > width) {
        size_t len = strlen(buf);
        do {
            do len--; while (len > 0 && ((unsigned char)buf[len] & 0xC0) == 0x80);
            snprintf(buf + len, sizeof buf - len, "\xe2\x80\xa6");
        } while (len > 0 && ht_pro_width(f, buf) > width);
    }
    int w = ht_pro_width(f, buf);
    ph_text(s, (POD_W - w) / 2, cy, w + 2, f, rgb, buf);
}
void ph_title(ht_scene_t *s, const char *t, int cy) { title(s, t, cy, PH_ROOM_INK, NAME_MAX_W); }
