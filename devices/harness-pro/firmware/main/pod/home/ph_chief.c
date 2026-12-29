// Chief's own screen: a light, no words. Green is theirs to speak, blue is Chief. At rest it is a dim blue, silver while he is to
// begin nothing; grey and still, nobody is there. The two screens beside it have the same light, small, at the top.
#include <string.h>
#include "pod/home/ph.h"
#include "pod/pod_view_shared.h"
#include "pro_canvas.h"

enum { NIGHT = 0x03060B, INK = 0xF2F7FF, STEEL = 0x9EADBD, DOT_X = 664 };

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
    const pod_agent_t *a=pod_model_find(m,nav->agent);
    if (!a) return;
    const struct pod_chief *c=&m->chief;
    ph_title(s,a->name,75);
    const bool direct=!strcmp(c->direct,a->id);
    if (direct && c->recording && !c->sending) {
        ph_note_light(s,360,365,1,now,f->mic_level);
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
    ph_chief_dot(f,m,now);
}

void ph_chief_sleep(ht_scene_t *s)
{
    s->background = ht_rgb(NIGHT);
    centered(s,360,356,&ph_sb_26,STEEL,"Waiting for Mac");
}

// What Chief does, as the light shows it. A pause that may be the end of their words has him think already: they know that they
// were heard. If they go on he listens on.
static ph_motion_t motion(const struct pod_chief *c)
{
    return c->recording && !c->direct[0] ? (c->hushed ? PH_LIGHT_THINK : PH_LIGHT_LISTEN) : c->speaking && !c->gap ? PH_LIGHT_SPEAK :
           c->speaking || c->thinking ? PH_LIGHT_THINK : PH_LIGHT_IDLE;
}

static ph_colour_t colour(const struct pod_chief *c, ph_motion_t mode)
{
    return mode == PH_LIGHT_LISTEN ? PH_GREEN : mode == PH_LIGHT_SPEAK ? PH_BLUE : mode == PH_LIGHT_IDLE && c->quiet ? PH_SILVER : PH_DIM;
}

void ph_chief(pod_out_frame_t *f, const pod_model_t *m, uint32_t now)
{
    const struct pod_chief *c = &m->chief;
    ht_scene_t *s = f->scene;
    if (!c->ready) {
        ph_off_light(s, c->refused_at ? now - c->refused_at : CHIEF_NO_MS);
        return;
    }
    // The whole middle is the light's: a finger in the dark still finds it.
    pod_hit_add(f, 0, 96, 720, 480, POD_A_CHIEF, 0);
    if (c->sent_at && now - c->sent_at < CHIEF_SENT_MS) {
        ph_sent_light(s, now, now - c->sent_at);
        return;
    }
    const ph_motion_t mode = motion(c);
    const uint32_t over = now - c->over_at;
    if (mode == PH_LIGHT_IDLE && c->over_at && over < CHIEF_FADE_MS) {   // their time ran out: the green goes, the light at rest comes
        const int half = CHIEF_FADE_MS / 2, at = (int)over;
        if (at < half) ph_light(s, now, PH_GREEN, PH_LIGHT_LISTEN, 0, 255 - 215 * at / half);
        else ph_light(s, now, colour(c, mode), mode, 0, 40 + 215 * (at - half) / half);
        return;
    }
    ph_light(s, now, colour(c, mode), mode, mode == PH_LIGHT_LISTEN ? f->mic_level : f->speech_level, 256);
    if (mode == PH_LIGHT_LISTEN) {   // for as long as this Pro still listens; while they speak it stands
        const uint32_t gone = c->worded ? 0 : now - c->turn_at;
        ph_time_left(s, gone < POD_LISTEN_MS ? (int)(360 * 16 - gone * (360 * 16) / POD_LISTEN_MS) : 0);
    }
}

void ph_chief_dot(pod_out_frame_t *f, const pod_model_t *m, uint32_t now)
{
    const struct pod_chief *c = &m->chief;
    const ph_motion_t mode = motion(c);
    const bool sent = c->sent_at && now - c->sent_at < CHIEF_SENT_MS;
    ph_small_light(f->scene, DOT_X + (c->ready ? 0 : ph_no(c->refused_at ? now - c->refused_at : CHIEF_NO_MS) / 3), 42, c->ready ? now : 0,
                   !c->ready ? PH_OFF : sent ? PH_GREEN : colour(c, mode), mode, mode == PH_LIGHT_LISTEN ? f->mic_level : f->speech_level);
    pod_hit_add(f, DOT_X - 48, 0, POD_W - DOT_X + 48, POD_LIVE_TOP, POD_A_CHIEF, 0);
}
