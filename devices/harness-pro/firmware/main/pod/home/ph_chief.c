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

void ph_voice_reply(pod_out_frame_t *f, const char *name, const char *question, bool sending, uint32_t now)
{
    ht_scene_t *s = f->scene;
    s->background = ht_rgb(NIGHT);
    ph_light(s,now,true,false,false,sending ? PH_LIGHT_THINK : PH_LIGHT_LISTEN,f->mic_level*25);
    centered(s,360,320,&ph_sb_26,VIOLET,sending ? "Sending" : "Listening");
    ph_title(s,name,question ? 376 : 420);
    if (question) {
        ht_need_line_t lines[4];
        int n = ph_need_layout(question,lines,4);
        rows(s,question,lines,n>3 ? 3 : n,482,INK,n>3);
    }
    if (!sending) {
        action_button(f,26,319,POD_A_BACK,0,"Cancel",0);
        action_button(f,371,323,POD_A_TALK,0,"Send",VIOLET);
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

// One brief, in reading order. A shared failure is one issue even when it affects many agents.
static bool day_lead(const pod_model_t *m, char *line, size_t size)
{
    const struct pod_chief *c=&m->chief;
    const struct pod_priority *p=&c->focus;
    const struct pod_live *r=&c->report;
    const bool claude=r->claude_pool.total>1 ? r->claude_pool.total==r->claude_pool.limited : !r->claude_left;
    const bool codex=r->codex_pool.total>1 ? r->codex_pool.total==r->codex_pool.limited : !r->codex_left;
    const int working=pod_home_working(m);
    if (!strcmp(p->kind,"disk")) snprintf(line,size,"Storage is running low");
    else if (p->group>1) snprintf(line,size,"%d agents failed one check",p->group);
    else if (!strcmp(p->kind,"question")) snprintf(line,size,"One decision waiting");
    else if (r->coverage[0] && (claude || codex)) {
        if (claude && codex) snprintf(line,size,"Both limits reached");
        else snprintf(line,size,"%s hit its limit",claude ? "Claude" : "Codex");
    } else if (r->coverage[0] && r->failing>0) {
        snprintf(line,size,"%d PR%s failing checks",r->failing,r->failing==1 ? " is" : "s are");
        return true;
    } else if (!strcmp(p->kind,"ci")) snprintf(line,size,"A check failed");
    else if (!strcmp(p->kind,"failed")) snprintf(line,size,"A turn stopped early");
    else if (!strcmp(p->kind,"result")) snprintf(line,size,"A result is ready");
    else if (working) snprintf(line,size,"%d agent%s working",working,working==1 ? "" : "s");
    else if (c->day.turns) snprintf(line,size,"%d turn%s finished",c->day.turns,c->day.turns==1 ? "" : "s");
    else snprintf(line,size,"No active agents");
    return false;
}

static void progress_count(char *line, size_t size, int n, const char *unit, const char *state)
{
    if (n<=0) return;
    const size_t at=strlen(line);
    snprintf(line+at,size-at,"%s%d%s%s%s%s%s",at ? " · " : "",n,*unit ? " " : "",unit,
             *unit && n!=1 ? "s" : "",*state ? " " : "",state);
}

static void day_progress(const struct pod_chief *c, bool led_with_ci, char *line, size_t size)
{
    const struct pod_live *r=&c->report;
    const struct pod_today *d=&c->day;
    line[0]=0;
    if (r->coverage[0]) {
        progress_count(line,size,r->merged,"PR","merged");
        if (!led_with_ci) progress_count(line,size,r->failing,line[0] ? "" : "PR","failing");
        progress_count(line,size,r->pending,line[0] ? "" : "PR","pending");
        if (line[0] && strstr(r->coverage,"partial")) snprintf(line+strlen(line),size-strlen(line)," · partial");
    }
    if (!line[0]) {
        progress_count(line,size,d->commits,"commit","");
        progress_count(line,size,d->passed,"test","passed");
        progress_count(line,size,d->failures,d->passed ? "" : "test","failed");
    }
}

// One row per provider. Counts refer to configured accounts on reporting machines.
// A percentage only describes a single account. Missing readings stay unknown.
static void allowance(ht_scene_t *s, int y, const char *name, const struct pod_pool *pool,
                      const char *window, const char *reset, int left)
{
    char value[64], detail[96]={0};
    const int unknown=pool->total-pool->ready-pool->limited;
    const bool several=pool->total>1;
    const bool warning=several ? pool->ready==0 && pool->limited>0 : left>=0 && left<=10;
    if (several) {
        snprintf(value,sizeof value,"%d of %d available",pool->ready,pool->total);
        if (pool->limited) snprintf(detail,sizeof detail,"%d at limit",pool->limited);
        if (pool->low) {
            const size_t n=strlen(detail);
            snprintf(detail+n,sizeof detail-n,"%s%d low",n ? " · " : "",pool->low);
        }
        if (unknown) {
            const size_t n=strlen(detail);
            snprintf(detail+n,sizeof detail-n,"%s%d unknown",n ? " · " : "",unknown);
        }
        if (pool->reset[0]) {
            const size_t n=strlen(detail);
            snprintf(detail+n,sizeof detail-n,"%sNext reset %s",n ? " · " : "",pool->reset);
        }
    } else if (left>=0) {
        snprintf(value,sizeof value,"%d%% left",left);
        if (reset[0]) snprintf(detail,sizeof detail,"Resets %s",reset);
        if (window[0]) ph_text(s,50,y+43,267,&ph_sb_22,STEEL,window);
    } else snprintf(value,sizeof value,"No reading");
    ph_text(s,50,y,230,&ph_sb_34,INK,name);
    const int w=ht_pro_width(&ph_sb_34,value);
    ph_text(s,670-w,y,w+2,&ph_sb_34,warning ? WARM : left<0 && !several ? STEEL : SKY,value);
    if (detail[0]) {
        const int width=ht_pro_width(&ph_sb_22,detail);
        ph_text(s,670-width,y+43,width+2,&ph_sb_22,STEEL,detail);
    }
}

static void today(pod_out_frame_t *f, const pod_model_t *m)
{
    ht_scene_t *s=f->scene;
    const struct pod_today *d=&m->chief.day;
    const struct pod_priority *p=&m->chief.focus;
    const struct pod_live *r=&m->chief.report;
    const bool claude=r->coverage[0] && (r->claude_pool.total || r->claude_left>=0);
    const bool codex=r->coverage[0] && (r->codex_pool.total || r->codex_left>=0);
    int first=-1;
    const int waiting=ht_needs_waiting(&m->needs,&first);
    const ht_need_t *question=first<0 ? NULL : &m->needs.row[first];
    char line[HT_TEXT_BYTES], copy[HT_TEXT_BYTES];
    ph_text(s,48,61,112,&ph_sb_26,SKY,"Today");
    if (d->goal[0]) {
        ph_fit(copy,sizeof copy,d->goal,&ph_sb_26,490);
        ph_text(s,169,61,495,&ph_sb_26,STEEL,copy);
    }
    const bool review=question || (p->id && p->kind[0]);
    bool led_with_ci=false;
    if (question) snprintf(line,sizeof line,"%d decision%s waiting",waiting,waiting==1 ? "" : "s");
    else led_with_ci=day_lead(m,line,sizeof line);
    const ht_pro_font_t *heading=ht_pro_width(&ph_sb_48,line)>478 ? &ph_sb_34 : &ph_sb_48;
    ph_text(s,48,157,486,heading,INK,line);
    centered(s,609,157,&ph_sb_26,review ? WARM : SKY,review ? "Review" : "Listen");
    if (question) {
        // A newly arriving decision cannot steal a tap on the visible preview.
        pod_hit_add_id(f,18,101,684,174,POD_A_NEED,first,question->id);
    } else pod_hit_add(f,18,101,684,174,POD_A_CHIEF,review ? CHIEF_REVIEW : CHIEF_BRIEF);
    const char *preview=question ? question->text : review ? p->line : "";
    if (*preview) {
        ph_fit(copy,sizeof copy,preview,&ph_sb_32,619);
        ph_text(s,50,223,622,&ph_sb_32,0xC8D5E2,copy);
    }
    day_progress(&m->chief,led_with_ci,line,sizeof line);
    if (line[0]) {
        ph_fit(copy,sizeof copy,line,&ph_sb_26,620);
        ph_text(s,50,*preview ? 297 : 223,625,&ph_sb_26,STEEL,copy);
    }
    const int y=d->armed ? 379 : 408;
    if (claude || codex) ht_pro_rect(s,50,y-50,620,1,0,ht_rgb(0x223141));
    if (claude) allowance(s,y,"Claude",&r->claude_pool,r->claude,r->claude_reset,r->claude_left);
    if (codex) allowance(s,y+(claude ? (d->armed ? 108 : 132) : 0),"Codex",&r->codex_pool,r->codex,r->codex_reset,r->codex_left);
    if (d->armed) {
        ph_fit(line,sizeof line,d->review,&ph_sb_26,448);
        ph_text(s,50,639,453,&ph_sb_26,STEEL,line);
        centered(s,600,639,&ph_sb_26,SKY,"Cancel");
        pod_hit_add(f,510,583,195,116,POD_A_CHIEF,CHIEF_CANCEL_REVIEW);
    }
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
    if (c->today) { today(f,m); return; }
    const bool recording = c->recording && !c->sending, busy = c->thinking || c->sending;
    if (c->reading && p->kind[0]) { priority(f,p); return; }
    const bool news = p->kind[0] || ht_needs_waiting(&m->needs,NULL)>0;
    // A spoken answer lives in the conversation. Show the words only when speech
    // is off or the clip never arrives, and always show a draft before sending.
    const bool loading = c->audio && !c->voiced && now-c->started<6000;
    const bool audible = !c->quiet && (c->voiced || loading);
    if (c->remaining && c->proposal) {
        char status[24];
        snprintf(status,sizeof status,"%u left", (unsigned)c->remaining);
        centered(s,360,53,&ph_sb_26,WARM,status);
    }
    if (c->text[0] && !recording && !busy && (c->proposal || !audible)) {
        answer(f,c);
        return;
    }
    const ph_motion_t mode = recording ? PH_LIGHT_LISTEN : c->speaking ? PH_LIGHT_SPEAK :
        busy || (loading && c->text[0]) ? PH_LIGHT_THINK : PH_LIGHT_IDLE;
    ph_light(s,now,false,c->quiet,news,mode,recording ? f->mic_level*25 : f->speech_level);
    if (!busy) conversation(f,recording);
}
