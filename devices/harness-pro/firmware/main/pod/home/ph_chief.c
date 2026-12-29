// One light on Home. The mic drives its movement, and attention warms it.
#include <stdio.h>
#include <string.h>
#include "pod/home/ph.h"
#include "pod/pod_view_shared.h"
#include "pro_canvas.h"

enum { NIGHT = 0x03060B, INK = 0xF2F7FF, SKY = 0x88E7FF, STEEL = 0x9EADBD,
       WARM = 0xFFBD7C, MINT = 0x84F5CF, VIOLET = 0xC4AFFE };

static void centered(ht_scene_t *s, int x, int cy, const ht_pro_font_t *font, unsigned color, const char *label)
{
    const int w = ht_pro_width(font, label);
    ph_text(s, x-w/2, cy, w+2, font, color, label);
}

static void action_button(pod_out_frame_t *f, int x, int width, pod_action_t action, int key, const char *label, unsigned fill)
{
    ht_pro_rect_aa(f->scene, x, 595, width, 98, 49, ht_rgb(fill ? fill : 0x17202B));
    const ht_pro_font_t *font = ht_pro_width(&ph_sb_34,label)+34 > width ? &ph_sb_32 : &ph_sb_34;
    centered(f->scene,x+width/2,641,font,fill ? 0x061425 : INK,label);
    pod_hit_add(f, x-5, 580, width+10, 140, action, key);
}

static void button(pod_out_frame_t *f, int x, int width, int key, const char *label, unsigned fill)
{
    action_button(f,x,width,POD_A_CHIEF,key,label,fill);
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

// The second message is conditional. Both recipients and both instructions must
// fit without scrolling before a single touch can authorize the plan.
static bool plan(pod_out_frame_t *f, const struct pod_chief *c)
{
    ht_scene_t *s=f->scene;
    ht_need_line_t lines[2][4];
    const char *names[] = {c->target,c->reviewer};
    const char *messages[] = {c->first,c->next};
    int n[2];
    for (int i=0; i<2; i++) {
        n[i]=ph_need_layout(messages[i],lines[i],4);
        if (n[i]<1 || n[i]>3 || strlen(names[i])>=HT_TEXT_BYTES ||
            ht_pro_width(&ph_sb_32,names[i])>327) {
            centered(s,360,320,&ph_sb_34,INK,"Ask for a shorter plan.");
            return false;
        }
    }
    for (int i=0; i<2; i++) {
        int y=103+238*i;
        unsigned color=i ? MINT : WARM;
        ht_pro_rect_aa(s,26,y,668,220,32,ht_rgb(i ? 0x0E2224 : 0x201C1C));
        ph_text(s,63,y+40,336,&ph_sb_32,color,names[i]);
        const char *stage=i ? "After tests pass" : "First";
        int w=ht_pro_width(&ph_sb_26,stage);
        ph_text(s,657-w,y+40,w+2,&ph_sb_26,STEEL,stage);
        rows(s,messages[i],lines[i],n[i],y+137,INK,false);
    }
    return true;
}

// Open the mic from the same light that replies. Hands-free turns need no controls.
static void conversation(pod_out_frame_t *f, bool recording)
{
    pod_hit_add(f,0,96,720,480,POD_A_CHIEF,recording ? CHIEF_SEND : CHIEF_TALK);
}

static void answer(pod_out_frame_t *f, const struct pod_chief *c)
{
    ht_scene_t *s = f->scene;
    const bool draft = c->proposal != 0;
    if (draft && c->reviewer[0]) {
        bool fits = plan(f,c);
        button(f,26,319,CHIEF_DISMISS,"Cancel",0);
        button(f,371,323,fits ? CHIEF_CONFIRM : CHIEF_TALK,fits ? "Send plan" : "Revise",WARM);
        return;
    }
    ht_need_line_t lines[10], targets[3];
    const int n = ph_need_layout(c->text,lines,10);
    const int names = draft ? ph_need_layout(c->target,targets,3) : 0;
    const bool fits = n > 0 && n <= 8 && !c->text[lines[n-1].at + lines[n-1].len] &&
        (!draft || (names > 0 && names <= 2 && n + names <= 9 && !c->target[targets[names-1].at + targets[names-1].len]));
    if (!draft) {
        if (!fits) centered(s,360,356,&ph_sb_34,INK,"Ask for a shorter version.");
        else rows(s,c->text,lines,n,356,INK,false);
        conversation(f,c->recording);
        return;
    }
    if (!fits) centered(s,360,320,&ph_sb_34,INK,"Ask for a shorter version.");
    else {
        if (n+names <= 7) centered(s,360,137,&ph_sb_26,STEEL,"Draft for");
        int label = n+names <= 7 ? 195 : 135;
        rows(s,c->target,targets,names,label+(names-1)*23,WARM,false);
        rows(s,c->text,lines,n,(label+46*names+563)/2,INK,false);
    }
    button(f,26,319,CHIEF_DISMISS,"Cancel",0);
    button(f,371,323,fits ? CHIEF_CONFIRM : CHIEF_TALK,fits ? "Send" : "Revise",fits ? WARM : SKY);
    pod_hit_add(f,0,96,720,480,POD_A_CHIEF,c->speaking ? CHIEF_STOP : CHIEF_TALK);
}

static void priority(pod_out_frame_t *f, const struct pod_priority *p)
{
    ht_scene_t *s = f->scene;
    const bool result = !strcmp(p->kind,"result");
    const char *label = result ? "Result ready" : !strcmp(p->kind,"ci") ? "Check failed" :
        !strcmp(p->kind,"failed") ? "Turn stopped" : !strcmp(p->kind,"disk") ? "Low storage" :
        !strcmp(p->kind,"budget") ? "Token target" : !strcmp(p->kind,"pace") ? "Check progress" :
        !strcmp(p->kind,"limit") ? "Usage limit" : "Needs you";
    char shared[56];
    if (p->group > 1) {
        snprintf(shared,sizeof shared,"Same failure  ·  %d agents",p->group);
        label = shared;
    }
    centered(s,360,193,&ph_sb_26,WARM,label);
    if (strlen(p->name) < HT_TEXT_BYTES && ht_pro_width(&ph_sb_48,p->name)<=650)
        centered(s,360,260,&ph_sb_48,INK,p->name);
    else ph_title(s,p->name,260);
    ht_need_line_t lines[4];
    int n = ph_need_layout(p->line,lines,4);
    rows(s,p->line,lines,n>3 ? 3 : n,402,0xD8E0EF,n>3);
    pod_hit_add(f,0,96,720,480,POD_A_CHIEF,p->draft ? CHIEF_REPLY : CHIEF_TALK);
}

// Show the actual requests. A touch keeps the row ID even if a newer question arrives.
static void decision(pod_out_frame_t *f, int index, const char *name, const char *text, uint32_t now)
{
    ht_scene_t *s=f->scene;
    const int y=108+index*POD_DECISION_STEP;
    if (index) ht_pro_rect(s,44,y,632,1,0,ht_rgb(0x1D2836));
    char line[HT_TEXT_BYTES];
    ph_fit(line,sizeof line,name,&ph_sb_26,556);
    ph_text(s,44,y+41,562,&ph_sb_26,STEEL,line);
    ht_need_line_t lines[3];
    const int n=ph_need_layout(text,lines,3);
    for (int i=0;i<n && i<2;i++) {
        const int len=lines[i].len;
        snprintf(line,sizeof line,"%.*s",len,text+lines[i].at);
        for (char *p=line;*p;p++) if (*p=='\n' || *p=='\r' || *p=='\t') *p=' ';
        if (i==1 && n>2) {
            size_t end=strlen(line);
            while (end && (end+4>sizeof line || ht_pro_width(&ph_rg_36,line)>535)) {
                while (--end && ((unsigned char)line[end]&0xc0)==0x80) {}
                line[end]=0;
            }
            memcpy(line+end,"…",4);
        }
        ph_text(s,43,y+97+i*43,576,&ph_rg_36,INK,line);
    }
    ph_decision_light(s,655,y+94,now);
}

static void decisions(pod_out_frame_t *f, const pod_model_t *m, uint32_t now)
{
    const struct pod_chief *c=&m->chief;
    ph_text(f->scene,42,59,605,&ph_sb_48,INK,"Decisions");
    const int waiting=ht_needs_waiting(&m->needs,NULL);
    if (waiting>POD_DECISIONS_VISIBLE) {
        char range[40];
        snprintf(range,sizeof range,"%d–%d of %d",c->decision_first+1,c->decision_first+POD_DECISIONS_VISIBLE,waiting);
        const int width=ht_pro_width(&ph_sb_32,range);
        ph_text(f->scene,676-width,61,width+2,&ph_sb_32,STEEL,range);
        const int track=POD_DECISION_STEP*POD_DECISIONS_VISIBLE;
        const int start=track*c->decision_first/waiting;
        const int end=track*(c->decision_first+POD_DECISIONS_VISIBLE)/waiting;
        ht_pro_rect(f->scene,708,108+start,5,end-start,2,ht_rgb(STEEL));
    }
    int shown=0,skip=c->decision_first;
    for (int i=0;i<m->needs.count && shown<POD_DECISIONS_VISIBLE;i++) {
        const ht_need_t *row=&m->needs.row[i];
        if (!ht_need_waiting(row)) continue;
        if (skip>0) { skip--; continue; }
        const pod_agent_t *a=pod_model_find(m,row->agent);
        const char *name=row->name[0] ? row->name : a ? a->name : row->where;
        decision(f,shown,*name ? name : "Agent",row->text,now);
        pod_hit_add_id(f,18,108+shown*POD_DECISION_STEP,684,POD_DECISION_STEP,POD_A_NEED,i,row->id);
        shown++;
    }
    if (!shown && c->focus.draft) {
        decision(f,0,c->focus.name,c->focus.line,now);
        pod_hit_add(f,18,108,684,POD_DECISION_STEP,POD_A_CHIEF,CHIEF_REVIEW);
    } else if (!shown) {
        centered(f->scene,360,357,&ph_rg_36,STEEL,"No decisions");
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
        const char *line=direct && c->sending ? "Sending" : direct && c->sent_until ? "Sent" :
            state==POD_OFFLINE ? "Offline" : state==POD_WORKING ? a->activity :
            state==POD_ASKING ? a->question : a->recap;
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

void ph_chief(pod_out_frame_t *f, const pod_model_t *m, uint32_t now)
{
    const struct pod_chief *c = &m->chief;
    const struct pod_priority *p = &c->focus;
    ht_scene_t *s = f->scene;
    s->background=ht_rgb(NIGHT);
    if (c->decisions) { decisions(f,m,now); return; }
    const bool recording = c->recording && !c->sending, busy = c->thinking || c->sending;
    if (c->reading && p->kind[0]) { priority(f,p); return; }
    const bool news = p->kind[0] || ht_needs_waiting(&m->needs,NULL)>0;
    // A spoken answer lives in the conversation. Show the words only when speech
    // is off or the clip never arrives. Multi-agent plans still need visual review.
    const bool loading = c->audio && !c->voiced && now-c->started<6000;
    const bool audible = !c->quiet && (c->voiced || loading);
    const bool review = c->proposal && !c->voice_reply;
    if (c->remaining && review) {
        char status[24];
        snprintf(status,sizeof status,"%u left", (unsigned)c->remaining);
        centered(s,360,53,&ph_sb_26,WARM,status);
    }
    if (c->text[0] && !recording && !busy && (review || !audible)) {
        answer(f,c);
        return;
    }
    const ph_motion_t mode = recording ? PH_LIGHT_LISTEN : c->speaking ? PH_LIGHT_SPEAK :
        busy || (loading && c->text[0]) ? PH_LIGHT_THINK : PH_LIGHT_IDLE;
    ph_light(s,now,false,c->quiet,news,mode,recording ? f->mic_level*25 : f->speech_level);
    if (!busy) conversation(f,recording);
}
