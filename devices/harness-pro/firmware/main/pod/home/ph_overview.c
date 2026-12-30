// Live. One grid for All and every filter.
#include <stdio.h>
#include <string.h>

#include "pod/home/ph.h"
#include "pod/pod_draw.h"
#include "pod/pod_pet.h"
#include "pod/pod_view_shared.h"
#include "pro_canvas.h"

#define C(rgb) ht_rgb(rgb)
pod_scene_t ph_card_scene(const pod_model_t *m, const pod_agent_t *a)
{
    pod_state_t st = pod_model_eff(m, a);
    return st == POD_WORKING ? ph_work_scene(a) : st == POD_ASKING ? POD_SCENE_ASK : POD_SCENE_REST;
}

void ph_engine_logo(ht_scene_t *s, int x, int y, int size, const char *engine, unsigned fill)
{
    if (engine && pod_logo_draw(s, x, y, size, engine)) return;
    ht_pro_rect_aa_stroke(s, x, y, size, size, size / 5, C(0x8A909A), C(fill));
    int w = ht_pro_width(&ph_mono_22, ">_");
    ph_text(s, x + (size - w) / 2, y + size / 2, w + 2, &ph_mono_22, PH_INK2, ">_");
}

// Keep the project prefix and a distinguishing suffix ("mobile-re…-ios") on narrow keys.
static void key_name(char *out, size_t cap, const char *name, int w, const ht_pro_font_t *face)
{
    if (ht_pro_width(face, name) <= w) {
        ph_fit(out, cap, name, face, w);
        return;
    }
    size_t end = strlen(name);
    const char *tail = name + end;
    for (int i = 0; i < 5 && tail > name; i++) {
        do tail--; while (tail > name && ((unsigned char)*tail & 0xc0) == 0x80);
    }
    const int left = w - ht_pro_width(face, tail);
    if (left < 62) { ph_fit(out, cap, name, face, w); return; }
    ph_fit(out, cap, name, face, left);
    const size_t n = strlen(out);
    snprintf(out + n, cap - n, "%s", tail);
}

// Use the second line for the distinguishing part of a long project name.
static bool live_name(ht_scene_t *s, const char *name, int cx, int y, int width)
{
    if (ht_pro_width(&ph_sb_22,name) <= width) return false;
    char part[CABLE_NAME_MAX+4];
    snprintf(part,sizeof part,"%s",name);
    char *split = strrchr(part,' ');
    while (split) {
        *split = 0;
        if (ht_pro_width(&ph_sb_22,part) <= width) break;
        split = strrchr(part,' ');
    }
    if (!split || split == part) return false;
    const int w = ht_pro_width(&ph_sb_22,part);
    ph_text(s,cx-w/2,y-14,w+2,&ph_sb_22,0xF2F7FF,part);
    key_name(part,sizeof part,name+(split-part)+1,width,&ph_sb_22);
    const int tail = ht_pro_width(&ph_sb_22,part);
    ph_text(s,cx-tail/2,y+11,tail+2,&ph_sb_22,0xF2F7FF,part);
    return true;
}

static void filter_label(ht_scene_t *s, const char *name, int x, int width, bool selected)
{
    const int w = ht_pro_width(&ph_sb_26,name);
    if (selected) ht_pro_rect_aa(s,x+4,12,width-8,60,30,C(0x19313F));
    ph_text(s,x+(width-w)/2,42,w+2,&ph_sb_26,selected ? 0x88E7FF : 0xA3B0C2,name);
}

static void filters(pod_out_frame_t *f, const pod_nav_t *nav, const pod_model_t *m, const int *rows, int n, int cols)
{
    ht_scene_t *s = f->scene;
    const int layout_width = 84, all_width = n ? 108 : 0;
    ht_pro_rect(s,0,0,POD_W,POD_LIVE_TOP,0,s->background);
    int widths[POD_TABS_MAX+POD_APPS_MAX], total=layout_width+all_width;
    for (int i=0; i<n; i++) {
        const int k = rows[i];
        const char *name = k < POD_TEAM_APP ? m->tabs[k].name : m->apps[k-POD_TEAM_APP].name;
        const int w = ht_pro_width(&ph_sb_26,name);
        widths[i] = w+44;
        total += widths[i];
    }
    f->filters_max = total > POD_W ? total-POD_W+10 : 0;
    const int offset = nav->filters_x > f->filters_max ? f->filters_max : nav->filters_x;
    int x = layout_width + all_width - offset;
    if (n && x > layout_width) {
        filter_label(s,"All",x-all_width+14,all_width-18,!nav->team_id[0]);
        const int left = x-all_width > layout_width ? x-all_width : layout_width;
        pod_hit_add(f,left,0,x-left,POD_LIVE_TOP,POD_A_OPEN_TAB,0);
    }
    for (int i=0; i<n && x<POD_W; x+=widths[i++]) {
        const int right = x + widths[i];
        if (right <= layout_width) continue;
        const bool app = rows[i] >= POD_TEAM_APP;
        const int k = app ? rows[i]-POD_TEAM_APP : rows[i];
        const char *id = app ? m->apps[k].id : m->tabs[k].id;
        // A name runs on to the edge of the glass, which cuts it: that there are more needs no dots.
        filter_label(s,app ? m->apps[k].name : m->tabs[k].name,x,widths[i],app == nav->team_app && !strcmp(id,nav->team_id));
        const int left = x < layout_width ? layout_width : x;
        const int hidden = right > POD_W ? right-POD_W : x < layout_width ? x-layout_width : 0;   // a tap on it brings it into sight
        pod_hit_add_id(f,left,0,(right>POD_W ? POD_W:right)-left,POD_LIVE_TOP,
                       app ? POD_A_PICK_APP : POD_A_OPEN_TAB,hidden,id);
    }
    // Only the names travel. Cover partial labels and reserve the full hit area for the grid's size.
    ht_pro_rect(s,0,0,layout_width,POD_LIVE_TOP,0,s->background);
    const int step = 36 / cols;
    for (int i = 0; i < cols*cols; i++)
        ht_pro_rect_aa(s,29+i%cols*step,26+i/cols*step,step-3,step-3,3,C(0xA3B0C2));
    if (cols == 1) ht_pro_rect_aa(s,33,30,25,25,2,s->background);
    pod_hit_add(f,0,0,layout_width,POD_LIVE_TOP,POD_A_LAYOUT,0);
}

// What is new outside the glass: a short green bar at the edge that they stroke it in from.
static void further(ht_scene_t *s, const pod_model_t *m, const pod_agent_t *const *list, int n, int first, int end)
{
    bool up = false, down = false;
    for (int i = 0; m->news_count && i < n; i++) {
        if ((i >= first && i < end) || !pod_has_news(m, list[i]->id)) continue;
        *(i < first ? &up : &down) = true;
    }
    enum { W = 96, H = 5 };
    if (up) ht_pro_rect_aa(s, (POD_W - W) / 2, POD_LIVE_TOP - 9, W, H, 2, C(PH_NEWS_RIM));
    if (down) ht_pro_rect_aa(s, (POD_W - W) / 2, POD_W - 12, W, H, 2, C(PH_NEWS_RIM));
}

// All and every filter keep the chosen tile size.
void ph_live(pod_out_frame_t *f, const pod_nav_t *nav, const pod_model_t *m, uint32_t now_ms)
{
    ht_scene_t *s = f->scene;
    const pod_agent_t *list[POD_AGENTS_MAX];
    const bool members = nav->team_id[0];
    const int n = pod_members(nav,m,list);
    const struct pod_chief *c = &m->chief;
    const int cols = pod_live_cols(nav);
    const int offset = members ? nav->members_y : nav->live_y;
    const int limit = pod_live_max(nav,n);
    const int scroll = offset > limit ? limit : offset;
    const int step = pod_live_step(cols);
    const int start = scroll / step * cols;
    const int partial = scroll % step;
    int groups[POD_TABS_MAX + POD_APPS_MAX];
    const int group_count = pod_teams(m,groups);
    const int dx = 684 / cols, dy = step, top = POD_LIVE_TOP - partial;
    char txt[CABLE_NAME_MAX + 4];
    const int visible = cols * (cols + (partial ? 1 : 0));
    for (int k = 0; k < visible && start + k < n; k++) {
        const pod_agent_t *a = list[start + k];
        const int x = 24 + dx * (k % cols), y = top + dy * (k / cols), w = dx - 12, h = dy - 12, cx = x + w / 2;
        const int side = cols == 1 ? 225 : cols == 2 ? 119 : 81;
        const int cy = y + (h - (cols == 1 ? 114 : cols == 2 ? 68 : 80)) / 2;
        const bool pet = pod_pet_for(a->engine) != NULL;
        const ht_need_t *request = pod_home_request(m, a);
        const pod_state_t state = pod_model_eff(m, a);
        const bool ask = request || state == POD_ASKING;
        const bool direct = c->recording && !strcmp(a->id,c->direct), sent = pod_told(m,a->id);
        const bool news = pod_has_news(m,a->id);
        if (pod_on_line(m,a->id) || (direct && !c->sending)) {
            // The whole key becomes the light of whoever speaks. Keep the recipient and hit area fixed.
            const int label = y + h - (cols==3 ? 31 : cols==2 ? 46 : 92);
            const ht_pro_font_t *face = cols==3 ? &ph_sb_22 : cols==2 ? &ph_sb_26 : &ph_sb_34;
            ht_pro_rect_aa(s,x,y,w,h,26,C(0x1D4D64));
            ht_pro_rect_aa(s,x+2,y+2,w-4,h-4,24,s->background);
            const int middle = y+(label-y-(cols==3 ? 4 : 22))/2;   // clear of the rim, all round
            ph_line_light(f,m,cx,middle,cols,now_ms);
            if (sent) {   // inside the ring, as the microphone may be open again
                const int width=ht_pro_width(face,"Sent");
                ph_text(s,cx-width/2,middle,width+2,face,PH_LIGHT_INK,"Sent");
            }
            if (cols!=3 || !live_name(s,a->name,cx,label-5,w-14)) {
                key_name(txt,sizeof txt,a->name,w-14,face);
                const int width=ht_pro_width(face,txt);
                ph_text(s,cx-width/2,label,width+2,face,0xF2F7FF,txt);
            }
            if (!partial) pod_hit_add_id(f,x,y,w,h,POD_A_FOLLOW,(int)(a-m->agents),a->id);
            continue;
        }
        unsigned tint, dark;
        ph_engine_tint(a->engine, &tint, &dark);
        // Green is news, and nothing else on Live is.
        const unsigned fill = direct ? 0x211D33 : news ? PH_NEWS : ask ? 0x362516 : ph_mix(tint, 0x0E1724, state == POD_WORKING ? 10 : 4);
        const int border = direct || news || ask ? 4 : 1;
        const unsigned rim = direct ? 0xC5A0FF : news ? PH_NEWS_RIM : ask ? PH_NOTICE1 : fill;
        ht_pro_rect_aa(s, x, y, w, h, 26, C(rim));
        ht_pro_rect_aa(s, x + border, y + border, w - 2 * border, h - 2 * border, 26 - border, C(fill));
        const bool badge = ask && !direct && !news && !sent;
        if (badge) {
            ht_pro_rect_aa(s, x + w - 46, y + 14, 32, 32, 16, C(PH_NOTICE1));
            ph_text(s, x + w - 30 - ht_pro_width(&ph_sb_26, "?") / 2, y + 30, 22, &ph_sb_26, PH_LETTER_INK, "?");
        }
        if (pet) {
            const int size = !strcmp(a->engine, "claude") ? side * 2 : side;
            pod_pet_draw_flat(s, cx - size / 2, cy - size / 2, size, a->engine, request ? POD_SCENE_ASK : ph_card_scene(m, a), now_ms, 0, fill, 8);
        } else {
            const int logo = side * 2 / 3;
            ph_engine_logo(s, cx - logo / 2, cy - logo / 2, logo, a->engine, fill);
        }
        const ht_pro_font_t *face = cols == 3 ? &ph_sb_22 : cols == 1 ? &ph_sb_34 : &ph_sb_26;
        int tw;
        const int label_y = y+h-(cols==1 ? 115 : cols==2 ? 78 : 59) + (badge ? (cols==1 ? 30 : 18) : 0);
        if (cols != 3 || !live_name(s,a->name,cx,label_y-2,w-14)) {
            key_name(txt, sizeof txt, a->name, w - 14, face);
            tw = ht_pro_width(face, txt);
            ph_text(s,cx-tw/2,label_y,tw+2,face,0xF2F7FF,txt);
        }
        if (!badge) {
            if (sent || direct || news) snprintf(txt, sizeof txt, "%s", sent ? "Sent" : direct ? "Sending" : "New");
            else if (state == POD_WORKING) pod_fmt_elapsed(txt, sizeof txt, pod_agent_secs(a, now_ms));
            else snprintf(txt, sizeof txt, "%s", state == POD_OFFLINE ? "Offline" :
                          pod_model_turn_failed(m, a) ? "Failed" : ph_has_recap(a) ? "Done" : "Ready");
            const ht_pro_font_t *clock = cols == 3 ? &ph_sb_22 : &ph_sb_26;
            tw = ht_pro_width(clock, txt);
            const int clock_y = y + h - (cols == 1 ? 54 : cols==2 ? 36 : 22);
            ph_text(s, cx - tw / 2, clock_y, tw + 2, clock,
                    sent ? PH_LIGHT_INK : direct ? 0xC5A0FF : news ? PH_NEWS_INK : state == POD_WORKING ? 0xD3DEEA : PH_MUTED, txt);
        }
        if (partial) continue;
        pod_hit_add_id(f, x, y, w, h, POD_A_FOLLOW, (int)(a - m->agents), a->id);
    }
    filters(f,nav,m,groups,group_count,cols);
    further(s,m,list,n,start,start+visible);
}
