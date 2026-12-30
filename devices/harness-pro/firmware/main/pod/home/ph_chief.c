// Chief's own screen, and all talk with him: a light, no words. Bright, it moves with the voice of whoever talks, his or theirs. At
// rest it is a dim blue, silver while he is to begin nothing; grey and still, nobody is there. His microphone is open here and nowhere
// else, so the two screens beside it have no sign of him.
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
    const pod_agent_t *a=pod_model_find(m,nav->agent);
    if (!a) return;
    const struct pod_chief *c=&m->chief;
    ph_title(s,a->name,75);
    const bool direct=!strcmp(c->direct,a->id);
    if (pod_on_line(m,a->id) || (direct && c->recording && !c->sending)) {
        ph_line_light(f,m,360,365,1,now);
        if (pod_told(m,a->id)) centered(s,360,365,&ph_sb_34,PH_LIGHT_INK,"Sent");
    } else {
        ph_room_pet(s,m,a,ph_room_scene(m,a),360,464,now,0);
        const pod_state_t state=pod_model_eff(m,a);
        const ht_need_t *request=pod_home_request(m,a);   // what its tile's "?" stands for
        char answer[POD_UNREAD_TEXT];
        pod_model_recap_joined(a,answer,sizeof answer);
        const char *line=direct && c->sending ? "Sending" : pod_told(m,a->id) ? "Sent" :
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

// What Chief does, as the light shows it. A pause that may be the end of their words has him think already: they know that they
// were heard. If they go on he listens on.
static ph_motion_t motion(const struct pod_chief *c)
{
    // From his last sound to the open microphone he is still the one: then it is theirs, in one picture.
    const bool still = c->listen_at && !c->led && !c->thinking;
    return c->recording && !c->direct[0] ? (c->hushed ? PH_LIGHT_THINK : PH_LIGHT_LISTEN) : (c->speaking && !c->gap) || still ? PH_LIGHT_SPEAK :
           c->speaking || c->thinking ? PH_LIGHT_THINK : PH_LIGHT_IDLE;
}

static ph_colour_t rest(const struct pod_chief *c) { return c->quiet ? PH_SILVER : PH_DIM; }
static int energy(const pod_out_frame_t *f, ph_motion_t mode) { return mode == PH_LIGHT_LISTEN ? f->mic_level : mode == PH_LIGHT_SPEAK ? f->speech_level : 0; }

// Their twenty seconds are the ring itself: it is bright until nine of them are left, then it sinks to a step above its rest, and takes that
// one as the microphone shuts: no light that looks at rest may hear them. While one of the two speaks it is bright.
static int open(const struct pod_chief *c, uint32_t now)
{
    enum { SINKS = 9000, STEP = 35 };
    const uint32_t gone = c->heard_at || c->speaking ? 0 : now - c->turn_at, left = gone < POD_LISTEN_MS ? POD_LISTEN_MS - gone : 0;
    const float x = left < SINKS ? left / (float)SINKS : 1;
    return STEP + (int)((100 - STEP) * x * x * (3 - 2 * x));
}

void ph_line_light(pod_out_frame_t *f, const pod_model_t *m, int x, int y, int cols, uint32_t now)
{
    const struct pod_chief *c = &m->chief;
    const bool note = c->recording && c->direct[0];   // it stands open until their second tap
    const ph_motion_t mode = note ? PH_LIGHT_LISTEN : motion(c);
    ph_tile_light(f->scene, x, y, cols, now, mode, energy(f, mode), note ? 100 : open(c, now));
}

void ph_chief(pod_out_frame_t *f, const pod_model_t *m, uint32_t now)
{
    const struct pod_chief *c = &m->chief;
    ht_scene_t *s = f->scene;
    if (!c->ready && !c->speaking) {
        ph_off_light(s, now, c->refused_at && !c->refused[0] ? now - c->refused_at : CHIEF_NO_MS);
        return;
    }
    // The whole middle is the light's: a finger in the dark still finds it.
    pod_hit_add(f, 0, 96, 720, 480, POD_A_CHIEF, 0);
    if (c->sent_at && now - c->sent_at < CHIEF_SENT_MS) {
        ph_sent_light(s, now, now - c->sent_at);
        return;
    }
    const ph_motion_t mode = c->talk && c->line[0] ? PH_LIGHT_IDLE : motion(c);   // a line's last words are on their way: his light rests
    ph_light(s, now, rest(c), mode, energy(f, mode), open(c, now));
}
