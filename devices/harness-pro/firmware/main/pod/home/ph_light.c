// Chief's light, and that of a line or a note on its agent's key. The render task owns both the scene request and the frame.
// Each spoke of the light moves independently. Polar coordinates and the base
// filaments stay cached, so the moving edge needs no per-pixel trigonometry.
#include <math.h>
#include <string.h>
#include "pod/home/ph.h"
#include "pod/pod_key.h"
#include "pod/pod_mem.h"
#include "pro_canvas.h"

#ifdef PH_LIGHT_OWN   // a board whose chip is too small for this painting has a file with its own, which takes in this one (harness-device, ui/light/round_light.c): the light itself is the same
#include PH_LIGHT_OWN
#else
enum { LARGE=400, KEY=288, NIGHT=0x03060B };   // KEY: the one on a key of Live, which shows it at half that
enum { THEMES = PH_OFF + 1, STATES = PH_LIGHT_SPEAK + 1 };
// A texture row runs from 0.5 to 1.5 radii. Each word of the polar map stores an angle in its high byte, of 256 in this half of
// the picture, and the distance in its low byte. Outside its row's two spans, left and right of the hole, the picture is dark.
static EXT_RAM_BSS_ATTR uint16_t full[LARGE*LARGE], small[KEY*KEY];
typedef struct { int16_t from, hole, on, to; } span_t;
static EXT_RAM_BSS_ATTR span_t full_spans[LARGE], small_spans[KEY];
// The whole light of this frame along its spokes: every layer, glint and glow. A pixel only looks it up. The odd spokes are the
// mean of their neighbours, so a thread that swings has no steps.
// Eight bits a color, 0xRRGGBB, until the last step: the glass has five or six, and the grain of `paint` stands for the rest.
static EXT_RAM_BSS_ATTR uint32_t spun[512*256];
static EXT_RAM_BSS_ATTR uint16_t frame[LARGE*LARGE];
static EXT_RAM_BSS_ATTR uint32_t strands[THEMES][256*256];
static void keep(int theme, int i, int j, uint32_t rgb) { strands[theme][i*256+j]=rgb; }
#endif
enum { GROUND=0x000408 };   // NIGHT as the glass shows it: with the grain on it, it stays even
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
    // As it is on the glass, always on its way: how much of each state there is, how far theirs is from its rest, how loud it is.
    bool drawn;
    uint32_t at;
    float state[STATES], wide, level;
    int from;                // the colour at rest before `theme`, which comes in its place by as much as `mixed`
    float mixed;
    // With nobody there it slows to a stop, and goes on from there: `lag` is how long it has stood.
    bool still;
    uint32_t held, lag;
} ring_t;
static ring_t the_ring;   // a scene has at most one, rasterized once outside the model lock

static void light(ht_scene_t *s, int x, int y, unsigned on_key, int theme, uint32_t now, ph_motion_t motion, int energy, int open)
{
    ring_t *ring=&the_ring;
    const int side=on_key ? KEY : LARGE;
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
#ifdef PH_LIGHT_OWN
    show(s,x,y,side,on_key,revision);
#else
    const ht_pro_bitmap_t image = { frame, NULL, side, side, revision, NULL };
    if (on_key) pod_key_light(s,x,y,&image,on_key);
    else ht_pro_image(s,x-side/2,y-side/2,&image);
#endif
}

void ph_light(ht_scene_t *s, uint32_t now, ph_motion_t motion, int energy, int open)
{
    light(s,POD_W/2,POD_W/2-4,0,PH_DIM,now,motion,energy,open);
}

void ph_line_light(ht_scene_t *s, int x, int y, unsigned on_key, uint32_t now, ph_motion_t motion, int energy)
{
    light(s,x,y,on_key,PH_DIM,now,motion,energy,100);   // it stands open until their second press
}

// What the person decided is on its way: the light turns green and leaves by the top.
void ph_sent_light(ht_scene_t *s, uint32_t now, uint32_t age)
{
    const float t=age<CHIEF_SENT_HOLD_MS ? 0 : (age-CHIEF_SENT_HOLD_MS)/(float)(CHIEF_SENT_MS-CHIEF_SENT_HOLD_MS);
    light(s,POD_W/2,POD_W/2-4-(int)(560*t*t),0,PH_GREEN,now,PH_LIGHT_IDLE,0,0);
}

// Then it is there again, out of the dark: in one picture it would jump out.
void ph_light_back(ht_scene_t *s, uint32_t since)
{
    if (since>=CHIEF_BACK_MS || !s->count) return;
    const float t=since/(float)CHIEF_BACK_MS;
    s->runs[s->count-1].radius=(uint8_t)(1+253*t*t*(3-2*t));   // as ht_pro_image_faded
}

// A touch on a light that is off is answered as a head says no: two small turns that die away, in px.
int ph_no(uint32_t age)
{
    const float t=age>=CHIEF_NO_MS ? 1 : age/(float)CHIEF_NO_MS;
    return (int)lrintf(24*(1-t)*sinf(2*TAU*t));
}

void ph_off_light(ht_scene_t *s, uint32_t now, uint32_t age)   // nobody is there: grey and still
{
    light(s,POD_W/2+ph_no(age),POD_W/2-4,0,PH_OFF,now,PH_LIGHT_IDLE,0,0);
}

// The rim's radius at a shift of 0. The large picture has room around it, for a ring that a voice drives out and its glow.
static float unit(int side) { return side*.334f; }
enum { LAST=255 };   // how far along its spokes a picture goes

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
            const bool in=distance>0 && distance<=LAST;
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

static unsigned channel(float x, unsigned most) { return x<=0 ? 0 : x>=most ? most : (unsigned)(x+.5f); }
// `a` of 256 of `over`, the rest `under`.
static inline uint32_t mix(uint32_t over, uint32_t under, unsigned a)
{
    const unsigned b=256-a;
    return ((((over&0xFF00FF)*a+(under&0xFF00FF)*b+0x800080)>>8)&0xFF00FF) | ((((over>>8&0xFF)*a+(under>>8&0xFF)*b+0x80)>>8)<<8);
}
static float glow(float d) { return 1.f/(1.f+d*d); }

static void bake(int theme)
{
    static bool ready[THEMES];
    if (ready[theme]) return;
    for (int i=0; i<256; i++) {
        const float a = i*(TAU/256.f), dx=cosf(a), dy=sinf(a);
        float row[256][3];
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
            const float light=mist+threads;
            const float white=106*edge+13*silk;
            const float shift=.5f+.31f*x-.27f*y+.28f*v*y;
            const float fade=j<28 ? j/28.f : j>183 ? (j>=216 ? 0.f : (216-j)/33.f) : 1.f;
            float r=8+91*shift, g=248-195*shift, b=264;
            if (theme==PH_DIM) { r*=.4f; g*=.4f; b*=.46f; }
            if (theme==PH_GREEN) { r=24+70*shift; g=304; b=126+108*shift; }
            if (theme==PH_OFF) { r=38; g=42; b=48; }
            const float shine=theme==PH_OFF ? .16f*white : theme==PH_DIM ? .3f*white : white;
            row[j][0]=fade*(light*r+shine);
            row[j][1]=fade*(light*g+shine);
            row[j][2]=fade*(light*b+shine);
        }
        // The finest threads are thinner than a pixel: as they are they would fall between two of them and look like beads.
        for (int j=0; j<256; j++) {
            float c[3];
            for (int k=0; k<3; k++) c[k]=.25f*row[j ? j-1 : 0][k]+.5f*row[j][k]+.25f*row[j<255 ? j+1 : 255][k];
            keep(theme,i,j,channel(c[0],248)<<16 | channel(4+c[1],252)<<8 | channel(8+c[2],248));
        }
    }
    ready[theme]=true;
}

// Each spoke of the ring: how far it stands from its place, and the glint that runs over it.
typedef struct { int shift, trace, opacity; } spoke_t;   // shift in sixteenths of a texel, trace in quarters: a thread glides, and does not step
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

static void shape(const ring_t *ring, const float *much)
{
    const float energy=ring->level;
    const float slow=phase(ring,7600), lap=phase(ring,1400), turn=phase(ring,3100);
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
            case PH_LIGHT_THINK: {
                // One tapered highlight follows the outer curve clockwise.
                const float trail=(1.f+cosf(a-lap))*.5f;
                const float head=trail*trail*trail*trail;
                to=-9+4*fold+head*11;
                at=139+to+4*cosf(2*a);
                glint=245*head;
                break;
            }
            case PH_LIGHT_LISTEN: case PH_LIGHT_SPEAK: {
                // One light for whoever talks: the whole ring goes out and in with the voice that is heard. Theirs sinks back to its
                // rest as their time runs out.
                const float wide=state==PH_LIGHT_LISTEN ? ring->wide : 1;
                to=-26+wide*(22+3*ripple)+energy*(27+13*sinf(4*a+lap)+7*fold);
                at=138+to+4*cosf(5*a-lap);
                glint=wide*(70+175*energy);
                break;
            }
            }
            shift+=much[state]*to;
            trace+=much[state]*glint*at;
            lit+=much[state]*glint;
        }
        p->shift=(int)lrintf(16*shift);
        p->trace=lit>0 ? (int)lrintf(4*trace/lit) : 0;
        p->opacity=(int)lit;
    }
}

#ifdef PH_LIGHT_OWN
static void paint(ring_t *);
#else
// A texture's row laid out from `shift` on, as far as the picture goes.
enum { STRANDS_END = 216 };
static inline int starts(int shift) { return shift<0 ? 1 : shift+1; }
static inline int stops(int shift) { return shift+STRANDS_END<LAST ? shift+STRANDS_END+1 : LAST+1; }

// The light of this frame, spoke by spoke.
static void spin(const ring_t *ring, const float *much)
{
    // Its colours: bright blue while one of the two talks, dim at rest and while he thinks. One, or two on the way from one to the other.
    const int theme[STATES]={[PH_LIGHT_IDLE]=ring->theme,[PH_LIGHT_LISTEN]=PH_BLUE,[PH_LIGHT_THINK]=PH_DIM,[PH_LIGHT_SPEAK]=PH_BLUE};
    const uint32_t *texture[STATES+2];
    unsigned over[STATES+2], textures=0;
    float under=0;
    for (int i=-1; i<=STATES; i++) {   // -1: the colour at rest that goes; the last: the one that theirs sinks to as their time runs out
        const float left=i==PH_LIGHT_LISTEN || i==STATES ? 1-ring->wide : 1-ease(ring->mixed);
        const float all=much[i<0 ? PH_LIGHT_IDLE : i==STATES ? PH_LIGHT_LISTEN : i];
        const float share=i<0 || i==STATES ? all*left : i==PH_LIGHT_IDLE || i==PH_LIGHT_LISTEN ? all*(1-left) : all;
        if (share<.004f) continue;
        const int colour=i<0 ? ring->from : i==STATES ? ring->theme : theme[i];
        bake(colour);
        under+=share;
        texture[textures]=strands[colour];
        over[textures++]=(unsigned)(256*share/under);
    }
    const uint32_t glint=ring->theme==PH_GREEN ? 0xC2FCE4 : 0xD4FAF8;
    uint8_t soft_by[256];   // how soft the glint is, by quarters of a texel. From talk to thought it widens on the way
    const float width=12+78*much[PH_LIGHT_THINK], rest=width/(width+63*63);
    for (int i=0; i<256; i++) soft_by[i]=(uint8_t)(i>252 ? 0 : 255*(width/(width+i*i/16.f)-rest)/(1-rest));
    uint16_t ends[44];   // towards the edge of the picture it ends in the dark
    for (int i=0; i<44; i++) ends[i]=(uint16_t)(256*ease(i/44.f));
    for (int i=0; i<256; i++) {
        const spoke_t *p=&spokes[i];
        uint32_t *row=spun+i*512;
        const int whole=p->shift>>4, from=starts(whole), to=stops(whole);
        const unsigned part=(unsigned)(p->shift&15)*16;
        for (int r=0; r<=LAST; r++) if (r<from || r>=to) row[r]=GROUND;
        for (unsigned k=0; k<textures; k++) {
            const uint32_t *t=texture[k]+i*256-whole;
            if (!k) for (int r=from; r<to; r++) row[r]=mix(t[r-1],t[r],part);
            else for (int r=from; r<to; r++) row[r]=mix(mix(t[r-1],t[r],part),row[r],over[k]);
        }
        for (int r=1; r<28; r++) row[r]=mix(row[r],GROUND,(unsigned)r*9);   // drawn in, its inner edge would be cut
        if (p->opacity) for (int r=p->trace>4*63 ? p->trace/4-63 : 1; r<=LAST && r<p->trace/4+64; r++) {
            const int off=4*r>p->trace ? 4*r-p->trace : p->trace-4*r;
            if (off<256) row[r]=mix(glint,row[r],(unsigned)p->opacity*soft_by[off]/255);
        }
        for (int r=LAST-43; r<=LAST; r++) row[r]=mix(row[r],GROUND,ends[LAST-r]);
        row[0]=GROUND;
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
    uint16_t *map=side==LARGE ? full : small;
    span_t *spans=side==LARGE ? full_spans : small_spans;
    map_ring(map,spans,side);
    if (side!=ring->painted_side) for (int i=0; i<side*side; i++) frame[i]=ht_rgb(NIGHT);   // what is outside the spans stays so
    moves(ring);
    ring->painted=ring->revision;
    ring->painted_side=side;
    float much[STATES], all=0;
    for (int i=0; i<STATES; i++) all+=much[i]=ease(ring->state[i]);
    for (int i=0; i<STATES; i++) much[i]/=all;
    shape(ring,much);
    spin(ring,much);
    for (int i=0; i<256; i++) {
        const uint32_t *a=spun+i*512, *b=spun+((i+1)&255)*512;
        uint32_t *mean=spun+i*512+256;
        for (int r=0; r<=LAST; r++) mean[r]=(a[r]&b[r])+(((a[r]^b[r])&0xFEFEFE)>>1);
    }
    // To the glass's 5, 6 and 5 bits, with a fine grain of 4 x 4 in place of the steps that the glow would show.
#define G(n) ((n)/2*0x10001+(n)/4*0x100)
    static const uint32_t GRAIN[4][4]={{G(0),G(8),G(2),G(10)},{G(12),G(4),G(14),G(6)},{G(3),G(11),G(1),G(9)},{G(15),G(7),G(13),G(5)}};
#undef G
    for (int y=0; y<side; y++) {
        const uint32_t *half=y<side/2 ? spun+256*256 : spun, *grain=GRAIN[y&3];
        const uint16_t *at=map+y*side;
        uint16_t *to=frame+y*side;
        const span_t span=spans[y];
        for (int part=0; part<2; part++) for (int x=part ? span.on : span.from, end=part ? span.to : span.hole; x<end; x++) {
            const uint32_t v=half[at[x]]+grain[x&3];
            to[x]=(uint16_t)((v>>8&0xF800)|(v>>5&0x7E0)|(v>>3&0x1F));
        }
    }
}

#endif

// Called outside the model lock.
void ph_light_paint(void)
{
    paint(&the_ring);
}
