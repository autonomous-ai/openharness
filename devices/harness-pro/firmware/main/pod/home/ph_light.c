// Chief's light: large in the middle of its own screen, small at the top of the two beside it. The render task owns both
// the scene request and the frames.
// Each spoke of the light moves independently. Polar coordinates and the base
// filaments stay cached, so the moving edge needs no per-pixel trigonometry.
#include <math.h>
#include "pod/home/ph.h"
#include "pod/pod_mem.h"
#include "pro_canvas.h"

enum { LARGE=366, SMALL=216, TILE=156, DOT=PH_DOT, NIGHT=0x03060B };
enum { THEMES = PH_OFF + 1 };
// A texture row runs from 0.5 to 1.5 radii. Each word of the polar map stores
// an angle in its high byte and distance in its low byte.
static EXT_RAM_BSS_ATTR uint16_t full[LARGE*LARGE], inset[SMALL*SMALL], tile[TILE*TILE], dot[DOT*DOT];
static EXT_RAM_BSS_ATTR uint16_t frame[LARGE*LARGE], dot_frame[DOT*DOT];
// `soft`: the same, each texel the mean of the nine around it on its spoke. A pixel of the small light is as wide as those.
static EXT_RAM_BSS_ATTR uint16_t strands[THEMES][256*256], soft[THEMES][256*256];
static const float TAU = 6.283185307f;
typedef struct {
    bool pending, muted, news;
    int side, theme;
    unsigned revision, painted;
    int painted_side;
    uint32_t now;
    ph_motion_t motion;
    int energy;
} ring_t;
static ring_t rings[2];   // the one in the middle or on a tile, and the small one

// A scene has at most one of each, rasterized once outside the model lock.
static void light(ht_scene_t *s, int x, int y, int side, int theme, bool news, uint32_t now, ph_motion_t motion, int energy)
{
    ring_t *ring=&rings[side==DOT];
    ring->pending=true;
    ring->side=side;
    ring->theme=theme;
    ring->muted=theme==PH_SILVER;
    ring->news=news;
    ring->now=now;
    ring->motion=motion;
    ring->energy=energy;
    const unsigned revision = (now&0x7ffff) | ((unsigned)motion<<19) |
        ((unsigned)theme<<21) | ((unsigned)news<<24) | ((unsigned)energy<<25);
    ring->revision=revision;
    const ht_pro_bitmap_t image = { side==DOT ? dot_frame : frame, NULL, side, side, revision, NULL };
    ht_pro_image(s,x-side/2,y-side/2,&image);
}

void ph_light(ht_scene_t *s, uint32_t now, bool muted, bool news, ph_motion_t motion, int energy)
{
    light(s,360,356,LARGE,muted ? PH_SILVER : news ? PH_AMBER : PH_BLUE,news,now,motion,energy);
}

void ph_small_light(ht_scene_t *s, int x, int y, uint32_t now, ph_colour_t colour, bool news, ph_motion_t motion, int energy)
{
    light(s,x,y,DOT,colour,news,colour==PH_OFF ? 0 : now,motion,energy);
}

void ph_note_light(ht_scene_t *s, int x, int y, int cols, uint32_t now, int energy)
{
    light(s,x,y,cols==3 ? TILE : cols==2 ? SMALL : LARGE,PH_GREEN,false,now,PH_LIGHT_LISTEN,energy);
}

// What the person decided is on its way: the light turns green and leaves by the top.
void ph_sent_light(ht_scene_t *s, uint32_t now, uint32_t age)
{
    const float t=age<CHIEF_SENT_HOLD_MS ? 0 : (age-CHIEF_SENT_HOLD_MS)/(float)(CHIEF_SENT_MS-CHIEF_SENT_HOLD_MS);
    light(s,360,356-(int)(560*t*t),LARGE,PH_GREEN,false,now,PH_LIGHT_IDLE,0);
}

// A touch on a light that is off is answered as a head says no: two small turns that die away, in px.
int ph_no(uint32_t age)
{
    const float t=age>=CHIEF_NO_MS ? 1 : age/(float)CHIEF_NO_MS;
    return (int)lrintf(24*(1-t)*sinf(2*TAU*t));
}

void ph_off_light(ht_scene_t *s, uint32_t age)   // nobody is there: grey and still
{
    light(s,360+ph_no(age),356,LARGE,PH_OFF,false,0,PH_LIGHT_IDLE,0);
}

static void map_ring(uint16_t *map, int side)
{
    // The rightmost point of the ring is always a populated map entry.
    if (map[side/2*side+side*7/8]) return;
    for (int y=0; y<side; y++) for (int x=0; x<side; x++) {
        const float dx=x-side*.5f, dy=y-side*.5f;
        const int distance = (int)(sqrtf(dx*dx+dy*dy) * (256.f/(side*.365f)) - 127.5f);
        if (distance<=0 || distance>=224) continue;
        const int angle = (int)(atan2f(dy,dx)*(256.f/TAU)+256.5f)&255;
        map[y*side+x]=(uint16_t)(angle*256+distance);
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
            const float light=mist+.12f*silk+.44f*edge+.21f*glow(c*42);
            const float white=106*edge+13*silk;
            const float shift=.5f+.31f*x-.27f*y+.28f*v*y;
            const float fade=j<28 ? j/28.f : j>183 ? (j>=216 ? 0.f : (216-j)/33.f) : 1.f;
            float *rgb=spoke[j];
            float r=8+91*shift, g=248-195*shift, b=264;
            if (theme==PH_AMBER) { r=295; g=201-98*shift; b=48+40*shift; }
            if (theme==PH_GREEN) { r=24+70*shift; g=304; b=126+108*shift; }
            if (theme==PH_SILVER) { r=116+32*shift; g=r+6; b=r+14; }
            if (theme==PH_OFF) { r=38; g=42; b=48; }
            const float shine=theme==PH_OFF ? .16f*white : white;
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

typedef struct { int shift, trace, opacity; } spoke_t;
static spoke_t spokes[256];

static float phase(const ring_t *ring, unsigned period) { return (ring->now%period)*(TAU/period); }

static void motion(const ring_t *ring)
{
    const float energy=ring->energy*.01f;
    const float drift=phase(ring,5200), breath=6.f*sinf(drift);
    const float lap=phase(ring,1400), turn=phase(ring,3100);
    for (int i=0; i<256; i++) {
        const float a=i*(TAU/256.f);
        const float ripple=sinf(3*a-turn), fold=cosf(2*a+turn);
        float shift=breath+1.9f*ripple, trace=0, opacity=0;
        switch (ring->motion) {
        case PH_LIGHT_IDLE:
            break;
        case PH_LIGHT_LISTEN: {
            // An inward wave draws in the next word. Sound opens the rim.
            const float inhale=(1.f-cosf(lap))*.5f;
            shift=4+6*fold+energy*(14+6*ripple+4*fold);
            trace=95-42*inhale+shift+4*ripple;
            opacity=130+50*inhale+45*energy;
            break;
        }
        case PH_LIGHT_THINK: {
            // One tapered highlight follows the outer curve clockwise.
            const float trail=(1.f+cosf(a-lap))*.5f;
            const float head=trail*trail*trail*trail;
            shift=-9+4*fold+head*11;
            trace=139+shift+4*cosf(2*a);
            opacity=245*head;
            break;
        }
        case PH_LIGHT_SPEAK:
            // The outgoing wave follows the envelope of the actual PCM.
            shift=3*ripple+energy*(11+10*sinf(4*a+lap)+6*fold);
            trace=140+shift+energy*(10+4*cosf(5*a-lap));
            opacity=40+160*energy;
            break;
        }
        if (ring->muted && ring->news) {
            const float spark=glow(9*(1-cosf(a+.74f)));
            if (spark>.08f) { trace=140+shift; opacity=225*spark; }
        }
        if (ring->side==DOT) {   // the same, larger: a pixel is as wide as nine texels
            if (ring->motion==PH_LIGHT_LISTEN) opacity=0;   // the core tells it
            if (ring->motion==PH_LIGHT_SPEAK) { shift=3*ripple+energy*(38+8*sinf(3*a+lap)); trace=132+shift; opacity=235*energy; }
            if (ring->motion==PH_LIGHT_THINK) trace=128+shift;
        }
        spokes[i]=(spoke_t){(int)lrintf(shift),(int)lrintf(trace),(int)opacity};
    }
}

// An arm's length away the small light must still tell what it does. So a light inside the ring is an open microphone, and
// it grows with the voice.
static void core(const ring_t *ring, uint16_t *out)
{
    static const unsigned colour[THEMES]={[PH_BLUE]=0x7DE9FF,[PH_AMBER]=0xFFC879,[PH_SILVER]=0xC9D3DE,[PH_GREEN]=0x7DFFBE,[PH_OFF]=0};
    const float energy=ring->energy*.01f, inhale=(1.f-cosf(phase(ring,1400)))*.5f;
    const float reach=8.5f+1.5f*inhale+7.f*energy;
    const uint16_t rgb=ht_rgb(colour[ring->theme]);
    for (int y=0; y<DOT; y++) for (int x=0; x<DOT; x++) {
        const float dx=x+.5f-DOT*.5f, dy=y+.5f-DOT*.5f;
        const float edge=reach+3.f-sqrtf(dx*dx+dy*dy);
        if (edge<=0) continue;
        const float solid=edge>=6.f ? 1.f : edge/6.f;
        out[y*DOT+x]=ht_pro_over(rgb,out[y*DOT+x],(unsigned)(solid*solid*(205+50*energy)));
    }
}

// Only pixels in the annulus read the texture.
static void paint(ring_t *ring)
{
    if (!ring->pending) return;
    ring->pending=false;
    const int theme=ring->theme, side=ring->side;
    if (side==ring->painted_side && ring->revision==ring->painted) return;   // a still light is painted once
    ring->painted=ring->revision;
    ring->painted_side=side;
    uint16_t *map=side==LARGE ? full : side==SMALL ? inset : side==TILE ? tile : dot, *out=side==DOT ? dot_frame : frame;
    map_ring(map,side);
    bake(theme);
    motion(ring);
    const uint16_t ground=ht_rgb(NIGHT);
    const uint16_t glint=ht_rgb(theme==PH_GREEN ? 0xC2FFE4 : ring->muted && ring->news ? 0xFFB462 : ring->news ? 0xFFF4CB : 0xD4FAFF);
    const uint16_t *texture=(side==DOT ? soft : strands)[theme];
    const int near=side==DOT ? 150 : 9, far=side==DOT ? 48 : 14;   // how wide the glint is
    for (int i=0; i<side*side; i++) {
        const unsigned word=map[i];
        if (!word) { out[i]=ground; continue; }
        const spoke_t p=spokes[word>>8];
        const int radius=word&255;
        const int from=radius-p.shift;
        uint16_t rgb=(unsigned)from<216u ? texture[(word&0xff00)+from] : ground;
        const int gap=radius-p.trace;
        if (p.opacity && gap>=-far && gap<=far)
            rgb=ht_pro_over(glint,rgb,(unsigned)(p.opacity*near/(near+gap*gap)));
        out[i]=rgb;
    }
    if (side==DOT && ring->motion==PH_LIGHT_LISTEN) core(ring,out);
}

// Called outside the model lock.
void ph_light_paint(void)
{
    paint(&rings[0]);
    paint(&rings[1]);
}
