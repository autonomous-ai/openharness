// Chief's one screen: a light, no words. Blue is ready, amber is waiting for the person, silver is quiet. Each decision
// after the first is a small amber light under it, and what the person decided leaves as a green one. Grey and still,
// nobody is there.
#include <string.h>
#include "pod/home/ph.h"
#include "pod/pod_view_shared.h"
#include "pro_canvas.h"

enum { NIGHT = 0x03060B, INK = 0xF2F7FF, STEEL = 0x9EADBD };

static void centered(ht_scene_t *s, int x, int cy, const ht_pro_font_t *font, unsigned color, const char *label)
{
    const int w = ht_pro_width(font, label);
    ph_text(s, x-w/2, cy, w+2, font, color, label);
}

static void rows(ht_scene_t *s, const char *text, ht_need_line_t *lines, int n,
                 int cy, unsigned color, bool more)
{
    // When two spoken sentences fit on separate lines, keep the second one together.
    if (n == 2 && !more && !text[lines[1].at + lines[1].len]) {
        for (int i=lines[0].at + lines[0].len - 1; i>lines[0].at; i--) {
            if (text[i] != ' ' || !strchr(".?!",text[i-1])) continue;
            const char *tail = text + i + 1;
            ht_need_line_t last;
            if (ph_need_layout(tail,&last,1) == 1 && !tail[last.at + last.len]) {
                lines[0].len = i - lines[0].at;
                lines[1] = (ht_need_line_t){i + 1 + last.at,last.len};
            }
            break;
        }
    }
    for (int i=0; i<n; i++) {
        char line[HT_TEXT_BYTES];
        size_t len = lines[i].len;
        memcpy(line,text+lines[i].at,len);
        if (more && i == n-1) {
            while (len > sizeof line-4) {
                do len--; while (len && ((unsigned char)line[len]&0xc0)==0x80);
            }
            memcpy(line+len, "...", 3);
            len+=3;
        }
        line[len]=0;
        centered(s,360,cy-(n-1)*23+i*46,&ph_rg_36,color,line);
    }
}

void ph_chief_agent(pod_out_frame_t *f, const pod_nav_t *nav, const pod_model_t *m, uint32_t now)
{
    ht_scene_t *s=f->scene;
    s->background=ht_rgb(NIGHT);
    const pod_agent_t *a=pod_view_agent_of(nav,m);
    if (!a) return;
    const struct pod_chief *c=&m->chief;
    ph_title(s,a->name,75);
    const bool direct=!strcmp(c->direct,a->id);
    if (direct && c->recording && !c->sending) {
        ph_note_light(s,360,365,1,now,f->mic_level*25);
    } else {
        ph_room_pet(s,m,a,ph_room_scene(m,a),360,464,now,0);
        const pod_state_t state=pod_model_eff(m,a);
        const ht_need_t *request=pod_home_request(m,a);   // what its tile's "?" stands for
        char answer[POD_UNREAD_TEXT];
        pod_model_recap_joined(a,answer,sizeof answer);
        const char *line=direct && c->sending ? "Sending" : direct && c->sent_until ? "Sent" :
            state==POD_OFFLINE ? "Offline" : request ? request->text : state==POD_WORKING ? a->activity :
            state==POD_ASKING ? a->question : answer;
        if (*line) {
            ht_need_line_t lines[4];
            const int n=ph_need_layout(line,lines,4);
            rows(s,line,lines,n>3 ? 3 : n,586,INK,n>3);
        }
    }
    pod_hit_add_id(f,0,0,720,720,POD_A_FOLLOW,(int)(a-m->agents),a->id);
}

void ph_chief_sleep(ht_scene_t *s)
{
    s->background = ht_rgb(NIGHT);
    centered(s,360,356,&ph_sb_26,STEEL,"Waiting for Mac");
}

// The decisions after the first, at most CHIEF_MORE_MAX of them: a touch on one asks for that one next.
static void more(pod_out_frame_t *f, int n)
{
    static const struct { int side; unsigned rgb; } glow[] = {{52, 0x14100D}, {36, 0x3A2817}, {22, 0xE59A55}, {10, 0xFFE3C2}};
    if (n > CHIEF_MORE_MAX) n = CHIEF_MORE_MAX;
    for (int i = 0; i < n; i++) {
        const int x = 360 - (n - 1) * 42 + i * 84;
        for (size_t k = 0; k < sizeof glow / sizeof *glow; k++)
            ht_pro_rect_aa(f->scene, x - glow[k].side / 2, 628 - glow[k].side / 2, glow[k].side, glow[k].side,
                           glow[k].side / 2, ht_rgb(glow[k].rgb));
        pod_hit_add(f, x - 42, 580, 84, 140, POD_A_CHIEF, CHIEF_MORE + i);
    }
}

void ph_chief(pod_out_frame_t *f, const pod_model_t *m, uint32_t now)
{
    const struct pod_chief *c = &m->chief;
    ht_scene_t *s = f->scene;
    s->background = ht_rgb(NIGHT);
    const bool recording = c->recording && !c->sending, busy = c->thinking || c->sending;
    if (!c->ready) {
        ph_off_light(s, c->refused_at ? now - c->refused_at : CHIEF_NO_MS);
        return;
    }
    // The whole middle is the light's: a finger in the dark still finds it. While it thinks only a hold means something.
    pod_hit_add(f, 0, 96, 720, 480, POD_A_CHIEF, busy ? CHIEF_QUIET : recording ? CHIEF_SEND : CHIEF_TALK);
    if (c->sent_at && now - c->sent_at < CHIEF_SENT_MS) {
        ph_sent_light(s, now, now - c->sent_at);
        return;
    }
    const ph_motion_t mode = recording ? PH_LIGHT_LISTEN : c->speaking ? PH_LIGHT_SPEAK : busy ? PH_LIGHT_THINK : PH_LIGHT_IDLE;
    ph_light(s, now, false, c->quiet, c->waiting > 0, mode, recording ? f->mic_level * 25 : f->speech_level);
    if (!busy && !recording && !c->speaking) more(f, c->waiting - 1);
}
