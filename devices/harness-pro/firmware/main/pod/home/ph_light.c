// Chief's light: large in the middle of its own screen, small at the top of the two beside it. The render task owns both
// the scene request and the frames.
// Each spoke of the light moves independently. Polar coordinates and the base
// filaments stay cached, so the moving edge needs no per-pixel trigonometry.
#include <math.h>
#include <string.h>
#include "pod/home/ph.h"
#include "pod/pod_mem.h"
#include "pro_canvas.h"

enum { LARGE=400, SMALL=216, TILE=156, DOT=PH_DOT, NIGHT=0x03060B };
enum { THREADS = PH_OFF + 1, THEMES, STATES = PH_LIGHT_SPEAK + 1 };   // THREADS: the green of three layers, with less haze between them
// A texture row runs from 0.5 to 1.5 radii. Each word of the polar map stores an angle in its high byte, of 256 in this half of
// the picture, and the distance in its low byte. Outside its row's two spans, left and right of the hole, the picture is dark.
static EXT_RAM_BSS_ATTR uint16_t full[LARGE*LARGE], inset[SMALL*SMALL], tile[TILE*TILE], dot[DOT*DOT];
typedef struct { int16_t from, hole, on, to; } span_t;
static EXT_RAM_BSS_ATTR span_t full_spans[LARGE], inset_spans[SMALL], tile_spans[TILE], dot_spans[DOT];
// The whole light of this frame along its spokes: every layer, glint and glow. A pixel only looks it up. The odd spokes are the
// mean of their neighbours, so a thread that swings has no steps.
static EXT_RAM_BSS_ATTR uint16_t spun[512*256];
static EXT_RAM_BSS_ATTR uint16_t frame[LARGE*LARGE], dot_frame[DOT*DOT];
// `soft`: the same, each texel the mean of the nine around it on its spoke. A pixel of the small light is as wide as those.
static EXT_RAM_BSS_ATTR uint16_t strands[THEMES][256*256], soft[THEMES][256*256];
static const float TAU = 6.283185307f;
enum { TO_REST_MS = 450, UNSEEN_MS = 500 };
typedef struct {
    bool pending;
    int side, theme;         // theme: its colour at rest
    unsigned revision, painted;
    int painted_side;
    uint32_t now;
    ph_motion_t motion;
    int energy, open;        // 0..100
    // As it is on the glass, always on its way: how much of each state there is, how wide it stands open, how loud it is.
    bool drawn;
    uint32_t at;
    float state[STATES], wide, level;
    int from;                // the colour at rest before `theme`, which comes in its place by as much as `mixed`
    float mixed;
    // With nobody there it slows to a stop, and goes on from there: `lag` is how long it has stood.
    bool still;
    uint32_t held, lag;
} ring_t;
static ring_t rings[2];   // the one in the middle or on a tile, and the small one

// A scene has at most one of each, rasterized once outside the model lock.
static void light(ht_scene_t *s, int x, int y, int side, int theme, uint32_t now, ph_motion_t motion, int energy, int open)
{
    ring_t *ring=&rings[side==DOT];
    ring->pending=true;
    ring->side=side;
    if (theme!=ring->theme) {
        ring->from=ring->theme;
        ring->mixed=ring->theme==PH_GREEN || theme==PH_GREEN ? 1 : 0;   // Sent: at once
    }
    ring->theme=theme;
    if (theme==PH_OFF) {
        const bool seen=ring->drawn && now-ring->lag-ring->at<=UNSEEN_MS;   // else it stands already
        if (!ring->still) ring->held=now-ring->lag-(seen ? 0 : TO_REST_MS);
        const uint32_t since=now-ring->lag-ring->held;
        if (since>TO_REST_MS) ring->lag+=since-TO_REST_MS;
    }
    ring->still=theme==PH_OFF;
    now-=ring->lag;
    ring->now=now;
    ring->motion=motion;
    ring->energy=energy;
    ring->open=open;
    const unsigned revision = (now&0x7ffff) | ((unsigned)motion<<19) | ((unsigned)theme<<21) | ((unsigned)energy<<24);
    ring->revision=revision;
    const ht_pro_bitmap_t image = { side==DOT ? dot_frame : frame, NULL, side, side, revision, NULL };
    ht_pro_image(s,x-side/2,y-side/2,&image);
}

void ph_light(ht_scene_t *s, uint32_t now, ph_colour_t rest, ph_motion_t motion, int energy, int open)
{
    light(s,360,356,LARGE,rest,now,motion,energy,open);
}

void ph_small_light(ht_scene_t *s, int x, int y, uint32_t now, ph_colour_t rest, ph_motion_t motion, int energy, int open)
{
    light(s,x,y,DOT,rest,now,motion,energy,open);
}

void ph_note_light(ht_scene_t *s, int x, int y, int cols, uint32_t now, int energy)
{
    light(s,x,y,cols==3 ? TILE : cols==2 ? SMALL : LARGE,PH_DIM,now,PH_LIGHT_LISTEN,energy,100);
}

// What the person decided is on its way: the light turns green and leaves by the top.
void ph_sent_light(ht_scene_t *s, uint32_t now, uint32_t age)
{
    const float t=age<CHIEF_SENT_HOLD_MS ? 0 : (age-CHIEF_SENT_HOLD_MS)/(float)(CHIEF_SENT_MS-CHIEF_SENT_HOLD_MS);
    light(s,360,356-(int)(560*t*t),LARGE,PH_GREEN,now,PH_LIGHT_IDLE,0,0);
}

// A touch on a light that is off is answered as a head says no: two small turns that die away, in px.
int ph_no(uint32_t age)
{
    const float t=age>=CHIEF_NO_MS ? 1 : age/(float)CHIEF_NO_MS;
    return (int)lrintf(24*(1-t)*sinf(2*TAU*t));
}

void ph_off_light(ht_scene_t *s, uint32_t now, uint32_t age)   // nobody is there: grey and still
{
    light(s,360+ph_no(age),356,LARGE,PH_OFF,now,PH_LIGHT_IDLE,0,0);
}

// The rim's radius at a shift of 0. The large picture has room around it, for a ring that stands open and its glow.
static float unit(int side) { return side==LARGE ? 133.6f : side*.365f; }

static void map_ring(uint16_t *map, span_t *spans, int side)
{
    if (spans[side/2].to) return;
    for (int y=0; y<side; y++) {
        span_t *span=&spans[y];
        *span=(span_t){(int16_t)side,(int16_t)side,(int16_t)side,(int16_t)side};
        bool lit=false;
        for (int x=0; x<side; x++) {
            const float dx=x+.5f-side*.5f, dy=y+.5f-side*.5f;
            const int distance = (int)(sqrtf(dx*dx+dy*dy) * (256.f/unit(side)) - 127.5f);
            const bool in=distance>0 && distance<=255;
            if (in) {   // of 512 spokes the lower half of the picture has the first 256, the upper half the others
                const int angle=(int)(atan2f(dy,dx)*(512.f/TAU)+.5f+(y<side/2 ? 256 : 0));
                map[y*side+x]=(uint16_t)((angle<0 ? 0 : angle>255 ? 255 : angle)*256+distance);
            }
            if (in && !lit) { if (span->from==side) span->from=(int16_t)x; else span->on=(int16_t)x; }
            if (!in && lit) { if (span->hole==side && x<side/2) span->hole=(int16_t)x; else span->to=(int16_t)x; }
            lit=in;
        }
        if (span->on==side) span->hole=span->to;   // above and below the hole there is one
    }
}

static unsigned channel(float x) { return x<=0 ? 0 : x>=255 ? 255 : (unsigned)x; }
static float glow(float d) { return 1.f/(1.f+d*d); }

static void bake(int theme)
{
    static bool ready[THEMES];
    static float spoke[256][3];   // the render task alone bakes
    if (ready[theme]) return;
    for (int i=0; i<256; i++) {
        const float a = i*(TAU/256.f), dx=cosf(a), dy=sinf(a);
        for (int j=0; j<256; j++) {
            const float rad = .5f+j/256.f, x=dx*rad, y=dy*rad, d=rad*rad;
            const float u=x*y, v=x*x-y*y;
            const float rim=1-d+.055f*v-.04f*x*(v-2*y*y);
            const float outer=rim-.28f-.31f*u-.17f*y+.12f*x*v;
            const float inner=rim-.25f+.26f*v+.15f*x-.11f*y;
            const float c=rim-.14f+.18f*u+.08f*y;
            const float edge=glow(101*rim)+.5f*glow(60*outer)+.46f*glow(64*inner);
            const float silk=glow((outer-.041f)*100)+glow((outer-.093f)*90)+glow((inner+.056f)*110)+glow((c+.032f)*95);
            const float mist=.26f*glow(rim*5)+.36f*glow(outer*6)+.34f*glow(inner*7)+.28f*glow(c*9);
            const float threads=.12f*silk+.44f*edge+.21f*glow(c*42);
            const float light=theme==THREADS ? .72f*mist+1.35f*threads : mist+threads;
            const float white=106*edge+13*silk;
            const float shift=.5f+.31f*x-.27f*y+.28f*v*y;
            const float fade=j<28 ? j/28.f : j>183 ? (j>=216 ? 0.f : (216-j)/33.f) : 1.f;
            float *rgb=spoke[j];
            float r=8+91*shift, g=248-195*shift, b=264;
            if (theme==PH_DIM) { r*=.4f; g*=.4f; b*=.46f; }
            if (theme==PH_GREEN || theme==THREADS) { r=24+70*shift; g=304; b=126+108*shift; }
            if (theme==PH_SILVER) { r=88+24*shift; g=r+5; b=r+12; }
            if (theme==PH_OFF) { r=38; g=42; b=48; }
            const float shine=theme==PH_OFF ? .16f*white : theme==PH_DIM ? .3f*white : theme==PH_SILVER ? .6f*white : white;
            rgb[0]=3+fade*(light*r+shine); rgb[1]=6+fade*(light*g+shine); rgb[2]=11+fade*(light*b+shine);
            strands[theme][i*256+j] = ht_rgb((channel(rgb[0])<<16) | (channel(rgb[1])<<8) | channel(rgb[2]));
        }
        for (int j=0; j<256; j++) {
            float sum[3]={0};
            int n=0;
            for (int k=j-4; k<=j+4; k++) {
                if (k<0 || k>255) continue;
                for (int c=0; c<3; c++) sum[c]+=channel(spoke[k][c]);
                n++;
            }
            soft[theme][i*256+j] = ht_rgb((channel(sum[0]/n)<<16) | (channel(sum[1]/n)<<8) | channel(sum[2]/n));
        }
    }
    ready[theme]=true;
}

// Each spoke of the ring: how far it stands from its place, and the glint that runs over it. Theirs is woven of three layers of the
// same strands, which their voice parts: `shift` swings out with it, `inner` in, and `third` lies between.
typedef struct { int shift, inner, third, trace, opacity; } spoke_t;
static spoke_t spokes[256];

static float phase(const ring_t *ring, unsigned period) { return (ring->now%period)*(TAU/period); }
static float ease(float x) { return x*x*(3-2*x); }

// The light is one body: from whatever it was doing it moves to what it does now. After a while unseen it is there at once.
static void moves(ring_t *ring)
{
    static const float MS[STATES]={[PH_LIGHT_IDLE]=TO_REST_MS,[PH_LIGHT_LISTEN]=280,[PH_LIGHT_THINK]=320,[PH_LIGHT_SPEAK]=160};
    const float gone=ring->now-ring->at, wide=ring->open*.01f, level=ring->energy*.01f;
    const bool cut=!ring->drawn || ring->side!=ring->painted_side || ring->now-ring->at>UNSEEN_MS;
    for (int i=0; i<STATES; i++) {
        const float to=i==(int)ring->motion, step=gone/(ring->motion==PH_LIGHT_IDLE && ring->theme==PH_GREEN ? 140 : MS[ring->motion]);   // Sent: at once
        if (cut || fabsf(to-ring->state[i])<=step) ring->state[i]=to;
        else ring->state[i]+=to>ring->state[i] ? step : -step;
    }
    ring->wide=cut ? wide : ring->wide+(wide-ring->wide)*(1-expf(-gone/90.f));
    ring->level=cut ? level : ring->level+(level-ring->level)*(1-expf(-gone/(level>ring->level ? 35.f : 130.f)));
    ring->mixed=cut || ring->mixed+gone/TO_REST_MS>1 ? 1 : ring->mixed+gone/TO_REST_MS;
    ring->at=ring->now;
    ring->drawn=true;
}

// Where the ring of theirs stands: wide for as long as they have time, and it breathes. On a tile it has no room to open.
static float stands(const ring_t *ring)
{
    const float wide=ring->side==LARGE || ring->side==DOT ? 25 : 2, breath=4.5f*sinf(phase(ring,4200));
    return -24+(wide+24)*ring->wide+breath*(.6f+.4f*ring->wide);
}

static void shape(const ring_t *ring, const float *much)
{
    const float energy=ring->level, base=stands(ring);
    const float slow=phase(ring,7600), lap=phase(ring,1400), turn=phase(ring,3100), drift=phase(ring,9000), quick=phase(ring,1100);
    for (int i=0; i<256; i++) {
        const float a=i*(TAU/256.f);
        const float ripple=sinf(3*a-turn), fold=cosf(2*a+turn);
        float shift=0, trace=0, lit=0;
        spoke_t *p=&spokes[i];
        for (int state=0; state<STATES; state++) {
            if (much[state]<=0) continue;
            float to=0, at=0, glint=0;
            switch ((ph_motion_t)state) {
            case PH_LIGHT_IDLE:   // small, so that a talk that begins is seen from the corner of the eye
                to=-26+6*sinf(slow)+1.9f*sinf(3*a-slow);
                break;
            case PH_LIGHT_LISTEN:
                to=base+2.5f*sinf(3*a-drift)+energy*(17+12*sinf(3*a-quick)+7*sinf(5*a+quick));
                p->inner=(int)lrintf(base-3+2.5f*sinf(2*a+drift)-energy*(26+13*sinf(4*a+quick)+7*sinf(3*a-2*quick)));
                p->third=(int)lrintf(base+energy*6*sinf(6*a-quick));
                break;
            case PH_LIGHT_THINK: {
                // One tapered highlight follows the outer curve clockwise.
                const float trail=(1.f+cosf(a-lap))*.5f;
                const float head=trail*trail*trail*trail;
                to=-9+4*fold+head*11;
                at=139+to+4*cosf(2*a);
                glint=245*head;
                break;
            }
            case PH_LIGHT_SPEAK:
                // The whole ring goes out and in with the voice that is heard.
                to=ring->side==DOT ? 3*ripple+energy*(38+8*sinf(3*a+lap)) : 3*ripple-4+energy*(27+13*sinf(4*a+lap)+7*fold);
                at=138+to+4*cosf(5*a-lap);
                glint=70+175*energy;
                break;
            }
            shift+=much[state]*to;
            trace+=much[state]*glint*at;
            lit+=much[state]*glint;
        }
        p->shift=(int)lrintf(shift);
        p->trace=lit>0 ? (int)lrintf(trace/lit) : 0;
        p->opacity=(int)lit;
    }
}

// Light on light, as of two lamps: 1-(1-a)(1-b), never more than all of it. As logarithms of what each leaves dark they only add
// up. Ten bits for each colour, 64 to the e, at most 250: the sum of four lamps fits.
typedef struct { uint32_t red[32], green[64], blue[32]; } lamp_t;
static uint16_t red_of[1024], green_of[1024], blue_of[1024];   // the light that a sum is
static uint32_t dark(float light) { return light>=.98f ? 250 : (uint32_t)(-64*logf(1-light)+.5f); }
static void lamp(lamp_t *l, float much)   // what each colour of a layer adds, with this much of it
{
    for (int i=0; i<32; i++) { l->red[i]=dark(much*i/31.f); l->blue[i]=l->red[i]<<20; }
    for (int i=0; i<64; i++) l->green[i]=dark(much*i/63.f)<<10;
    if (blue_of[1023]) return;
    for (int i=0; i<1024; i++) {
        const float light=1-expf(-i/64.f);
        red_of[i]=(uint16_t)((unsigned)(31*light+.5f)<<11);
        green_of[i]=(uint16_t)((unsigned)(63*light+.5f)<<5);
        blue_of[i]=(uint16_t)(31*light+.5f);
    }
}
static inline uint32_t adds(const lamp_t *l, uint16_t colour) { return l->red[colour>>11]+l->green[(colour>>5)&63]+l->blue[colour&31]; }
// A texture's row laid out from `shift` on, as far as the picture goes.
enum { STRANDS_END = 216 };
static inline int starts(int shift) { return shift<1 ? 1 : shift; }
static inline int stops(int shift, int last) { return shift+STRANDS_END<last+1 ? shift+STRANDS_END : last+1; }

static void lay(uint16_t *to, const uint16_t *row, int shift, int last)
{
    memset(to,0,256*sizeof *to);
    const int from=starts(shift), end=stops(shift,last);
    if (end>from) memcpy(to+from,row+from-shift,(size_t)(end-from)*sizeof *to);
}

// The light of this frame, spoke by spoke.
static void spin(const ring_t *ring, const float *much, int last)
{
    const int side=ring->side;
    // Its colours: green is theirs, blue is Chief's, dim while he thinks. One, or two on the way from one to the other.
    const int theme[STATES]={[PH_LIGHT_IDLE]=ring->theme,[PH_LIGHT_LISTEN]=THREADS,[PH_LIGHT_THINK]=PH_DIM,[PH_LIGHT_SPEAK]=PH_BLUE};
    const uint16_t *texture[STATES+1];
    unsigned over[STATES+1], textures=0;
    float under=0;
    for (int i=-1; i<STATES; i++) {   // -1: the colour at rest that goes
        const float left=1-ease(ring->mixed), share=i<0 ? much[PH_LIGHT_IDLE]*left : i==PH_LIGHT_IDLE ? much[i]*(1-left) : much[i];
        if (share<.004f) continue;
        const int colour=i<0 ? ring->from : theme[i];
        bake(colour);
        under+=share;
        texture[textures]=(side==DOT ? soft : strands)[colour];
        over[textures++]=(unsigned)(255*share/under);
    }
    const uint16_t ground=ht_rgb(NIGHT), glint=ht_rgb(ring->theme==PH_GREEN ? 0xC2FFE4 : 0xD4FAFF);
    uint8_t soft_by[64];   // how soft the glint is
    const float width=side==DOT ? 150 : much[PH_LIGHT_THINK]>.5f ? 90 : 12, rest=width/(width+63*63);
    for (int i=0; i<64; i++) soft_by[i]=(uint8_t)(255*(width/(width+i*i)-rest)/(1-rest));
    // Theirs: the two other layers, read on another part of the ring and turning slowly, and the light that runs inwards from the
    // rim with their voice.
    const float theirs=much[PH_LIGHT_LISTEN];
    const unsigned turned=(unsigned)(ring->now%9000*256/9000);
    static lamp_t one, two, three;
    static uint32_t pour[256];
    static uint16_t first[256], second[256], third[256];   // a spoke of each layer
    if (theirs>0) {
        lamp(&one,1);
        lamp(&two,theirs*(.42f+.34f*ring->level));
        lamp(&three,theirs*.34f);
        const float reach=128+stands(ring), waves=.62f*ease(ring->level*3>1 ? 1 : ring->level*3), run=ring->now%1047*(TAU*2/1047.f);
        for (int i=0; i<256; i++) {
            const float in=reach-i, fall=i/reach;
            float light=in<=0 ? 0 : theirs*(.05f+.8f*ring->level)*fall*fall*ease(in>46 ? 1 : in/46)*(1+waves*sinf(in*.145f-run));
            if (light>1) light=1;
            pour[i]=dark(light*36/255)+(dark(light*235/255)<<10)+(dark(light*150/255)<<20);
        }
        bake(THREADS);
    }
    // Towards the edge of the picture it ends in the dark; as their time runs out it dims.
    const float bright=1-.4f*theirs*(1-ring->wide);
    uint8_t ends[256];
    for (int i=0; i<256; i++) {
        const int left=last-i;
        ends[i]=(uint8_t)(bright*(left<=0 ? 0 : left>=44 ? 255 : 255*ease(left/44.f)));
    }
    const int dims=bright<.999f ? 1 : last-44;
    for (int i=0; i<256; i++) {
        const spoke_t *p=&spokes[i];
        uint16_t *row=spun+i*512, *base=theirs>0 ? first : row;
        for (int r=0; r<=last; r++) base[r]=ground;
        const int from=starts(p->shift), to=stops(p->shift,last);
        if (to>from) memcpy(base+from,texture[0]+i*256+from-p->shift,(size_t)(to-from)*sizeof *base);
        for (unsigned k=1; k<textures; k++) {
            const uint16_t *t=texture[k]+i*256-p->shift;
            for (int r=from; r<to; r++) base[r]=ht_pro_over(t[r],base[r],over[k]);
        }
        if (theirs>0) {
            const uint16_t *woven=(side==DOT ? soft : strands)[THREADS];
            lay(second,woven+((i+96+turned)&255)*256,p->inner,last);
            lay(third,woven+((i-70-2*turned)&255)*256,p->third,last);
            for (int r=1; r<=last; r++) {
                const uint32_t sum=adds(&one,first[r])+adds(&two,second[r])+adds(&three,third[r])+pour[r];
                row[r]=red_of[sum&1023]|green_of[(sum>>10)&1023]|blue_of[sum>>20];
            }
        }
        for (int r=1; r<28; r++) row[r]=ht_pro_over(row[r],ground,(unsigned)r*9);   // drawn in, its inner edge would be cut
        if (p->opacity) for (int r=p->trace>63 ? p->trace-63 : 1; r<=last && r<p->trace+64; r++)
            row[r]=ht_pro_over(glint,row[r],(unsigned)p->opacity*soft_by[r>p->trace ? r-p->trace : p->trace-r]/255);
        for (int r=dims; r<=last; r++) row[r]=ht_pro_over(row[r],ground,ends[r]);
        row[0]=ground;
    }
}

static void paint(ring_t *ring)
{
    if (!ring->pending) return;
    ring->pending=false;
    const int side=ring->side;
    if (side==ring->painted_side && ring->revision==ring->painted) return;   // a still light is painted once
    // A colour takes a while to bake. All are, one with each frame of the light at rest, before a talk needs them.
    static int ahead;
    if (ring->motion==PH_LIGHT_IDLE && ring->painted && ahead<THEMES) bake(ahead++);
    uint16_t *map=side==LARGE ? full : side==SMALL ? inset : side==TILE ? tile : dot, *out=side==DOT ? dot_frame : frame;
    span_t *spans=side==LARGE ? full_spans : side==SMALL ? inset_spans : side==TILE ? tile_spans : dot_spans;
    map_ring(map,spans,side);
    if (side!=ring->painted_side) for (int i=0; i<side*side; i++) out[i]=ht_rgb(NIGHT);   // what is outside the spans stays so
    moves(ring);
    ring->painted=ring->revision;
    ring->painted_side=side;
    float much[STATES], all=0;
    for (int i=0; i<STATES; i++) all+=much[i]=ease(ring->state[i]);
    for (int i=0; i<STATES; i++) much[i]/=all;
    shape(ring,much);
    const int last=side==LARGE ? 255 : 223;
    spin(ring,much,last);
    for (int i=0; i<256; i++) {
        const uint32_t *a=(const uint32_t *)(spun+i*512), *b=(const uint32_t *)(spun+((i+1)&255)*512);
        uint32_t *mean=(uint32_t *)(spun+i*512+256);
        for (int r=0; r<=last/2; r++) mean[r]=(a[r]&b[r])+(((a[r]^b[r])&0xF7DEF7DE)>>1);   // two texels at once
    }
    for (int y=0; y<side; y++) {
        const uint16_t *half=y<side/2 ? spun+256*256 : spun, *at=map+y*side;
        uint16_t *to=out+y*side;
        const span_t span=spans[y];
        for (int x=span.from; x<span.hole; x++) to[x]=half[at[x]];
        for (int x=span.on; x<span.to; x++) to[x]=half[at[x]];
    }
}

// Called outside the model lock.
void ph_light_paint(void)
{
    paint(&rings[0]);
    paint(&rings[1]);
}
