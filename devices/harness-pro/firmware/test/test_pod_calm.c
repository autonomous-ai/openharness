// The Needs mode's calm screens as a seam (pod_calm.c, #5320): the Pro's Orbit and StandBy drawn anywhere on a glass, the
// Pro at (0, 0) and the Max at its own offset. A shift moves every pixel and changes none, and the next frame's wait is
// the Pro's.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "pod/pod_calm.h"
#include "pod/pod_pet.h"   // POD_PET_STEP_MS
#include "pro_canvas.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); abort(); } checks++; } while (0)

enum { W = 720, H = 720, DX = 40, DY = -30 };
static pod_model_t M;
static ht_scene_t S;
static uint16_t A[W * H], B[W * H];

// Four agents working (Claude, Codex, Muse, Claude), linked, the wall at 10:42 on Wed 9 Dec (UTC, 24-hour).
static void working_model(void)
{
    pod_model_reset(&M);
    pod_model_agents_begin(&M);
    static const char *const id[4] = {"w1", "w2", "w3", "w4"}, *const eng[4] = {"claude", "codex", "muse", "claude"};
    for (int i = 0; i < 4; i++) pod_model_agent(&M, id[i], id[i], eng[i], "Mac");
    pod_model_agents_end(&M);
    for (int i = 0; i < 4; i++) pod_model_turn(&M, id[i], "activity", "Working", 10, 1000);
    pod_model_link(&M, true);
    pod_model_wall(&M, 1796812920u, 0, true, 0);
}
static void idle_model(void)
{
    working_model();
    for (int i = 0; i < M.agent_count; i++) pod_model_turn(&M, M.agents[i].id, "done", NULL, 0, 2000);
}

static void shot(pod_calm_t which, uint32_t now, int dx, int dy, const char *hint, uint16_t *px)
{
    ht_scene_clear(&S, ht_rgb(0x000000));
    pod_calm_draw(&S, which, &M, now, dx, dy, hint);
    ht_raster(&S, (ht_rect_t){0, 0, W, H}, px);
}

// Every pixel of the shot at (DX, DY) is the one at (0, 0) moved by (DX, DY), where both lie on the glass.
static void shift_moves_every_pixel(pod_calm_t which, uint32_t now, const char *hint)
{
    shot(which, now, 0, 0, hint, A);
    shot(which, now, DX, DY, hint, B);
    int lit = 0, wrong = 0;
    for (int y = 0; y < H; y++)
        for (int x = 0; x < W; x++) {
            const int tx = x + DX, ty = y + DY;
            if (tx < 0 || tx >= W || ty < 0 || ty >= H) continue;
            lit += A[y * W + x] != 0;
            wrong += B[ty * W + tx] != A[y * W + x];
        }
    CHECK(lit > 500);   // the scene drew something
    CHECK(wrong == 0);
}

int main(void)
{
    working_model();
    shift_moves_every_pixel(POD_CALM_ORBIT, 5000, NULL);
    shift_moves_every_pixel(POD_CALM_STANDBY, 5000, NULL);
    idle_model();
    shift_moves_every_pixel(POD_CALM_ORBIT, 5000, NULL);   // Claude asleep, the z's drifting
    pod_model_link(&M, false);
    shift_moves_every_pixel(POD_CALM_STANDBY, 5000, "Check the USB cable.");   // the hint in "N working"'s place

    // The next frame's wait: still while unlinked Orbit, a 200 ms step asleep, the 33 ms frame while anything moves.
    CHECK(pod_calm_next_ms(POD_CALM_ORBIT, &M, 5000) == 60000);
    idle_model();
    CHECK(pod_calm_next_ms(POD_CALM_ORBIT, &M, 5050) == 150);
    working_model();
    CHECK(pod_calm_next_ms(POD_CALM_ORBIT, &M, 5000) == POD_PET_STEP_MS - 5000 % POD_PET_STEP_MS);
    CHECK(pod_calm_next_ms(POD_CALM_STANDBY, &M, 5000) == POD_PET_STEP_MS - 5000 % POD_PET_STEP_MS);
    printf("test_pod_calm: %d checks passed\n", checks);
    return 0;
}
