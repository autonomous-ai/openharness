// The list of decisions on the glass (main/pod/decisions.c) against the computer's, for thousands of random changes: nothing
// moves under a finger, no row is there twice, a tap is for the row that stood there, and at rest it is the computer's list.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "pod/decisions.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d (step %d): %s\n", __LINE__, step, #c); abort(); } checks++; } while (0)

static int step;
static uint32_t rnd_s = 7;
static int rnd(int n) { rnd_s = rnd_s * 1103515245u + 12345u; return (int)((rnd_s >> 8) % (unsigned)n); }

static decisions_t L;
static decision_t list[DEC_MAX];
static int count, made;

static void change(void)   // the computer's list: one comes, goes, is decided, or they change places
{
    const int what = rnd(10);
    if (what < 4 && count < DEC_MAX) {
        const int at = rnd(count + 1);
        memmove(&list[at + 1], &list[at], (size_t)(count - at) * sizeof *list);
        memset(&list[at], 0, sizeof *list);
        snprintf(list[at].id, sizeof list[at].id, "d%d", ++made);
        snprintf(list[at].topic, sizeof list[at].topic, "Topic %d", made);
        count++;
    } else if (what < 8 && count) {
        const int at = rnd(count);
        if (rnd(2)) decisions_green(&L, list[at].id, (uint32_t)step * 40 + 1000);
        memmove(&list[at], &list[at + 1], (size_t)(count - at - 1) * sizeof *list);
        count--;
    } else if (count > 1) {
        const int a = rnd(count), b = rnd(count);
        const decision_t d = list[a];
        list[a] = list[b];
        list[b] = d;
        list[a].urgent = !list[a].urgent;
    }
    decisions_set(&L, list, count);
}

int main(void)
{
    bool held = false, looked = true;
    uint32_t touched = 0;
    for (step = 0; step < 200000; step++) {
        const uint32_t now = (uint32_t)step * 40 + 1000;
        if (rnd(12) == 0) change();
        if (rnd(400) == 0) { looked = !looked; held = false; }
        if (rnd(30) == 0) { held = !held && looked; touched = now; }
        if (rnd(60) == 0 && count) decisions_light(&L, rnd(4) ? list[rnd(count)].id : "");
        if (rnd(40) == 0 && looked && !held && decisions_max(&L)) { decisions_scroll(&L, rnd(decisions_max(&L) / DEC_PITCH + 1) * DEC_PITCH, now); touched = now; }
        static int before[DEC_MAX + 8], then[DEC_MAX + 8];
        static char ids[DEC_MAX + 8][DEC_ID_MAX];
        const int rows = L.rows, offset = L.offset;
        for (int i = 0; i < rows; i++) {
            before[i] = decisions_y(&L, i, now);
            then[i] = decisions_y(&L, i, now - DEC_SEEN_MS);
            strcpy(ids[i], L.row[i].d.id);
        }
        const bool rested = now - touched >= DEC_REST_MS;
        (void)decisions_step(&L, (decisions_eye_t){.looked = looked, .held = held, .rested = rested}, now);
        CHECK(L.rows <= DEC_MAX + 8 && L.offset >= 0 && L.offset <= decisions_max(&L) && L.offset % DEC_PITCH == 0);
        for (int i = 0; i < L.rows; i++) for (int k = 0; k < i; k++) CHECK(strcmp(L.row[i].d.id, L.row[k].d.id));
        if (held) {
            CHECK(L.rows == rows && L.offset == offset);
            for (int i = 0; i < rows; i++) CHECK(!strcmp(ids[i], L.row[i].d.id) && decisions_y(&L, i, now) == before[i]);
        } else if (looked) {
            // Whatever has just moved starts where it was, and where it was is where a finger finds it a moment longer.
            for (int i = 0; i < L.rows; i++)
                for (int k = 0; k < rows; k++)
                    if (!strcmp(ids[k], L.row[i].d.id)) {
                        CHECK(decisions_y(&L, i, now) == before[k]);
                        if (L.row[i].slide_ms == now) CHECK(decisions_y(&L, i, now - DEC_SEEN_MS) == before[k]);
                        else CHECK(decisions_y(&L, i, now - DEC_SEEN_MS) == then[k]);
                    }
        } else {
            CHECK(!decisions_step(&L, (decisions_eye_t){0}, now) && L.rows == count && !L.offset);
        }
        if (rnd(3000) == 0) {   // left alone: the computer's list, in its order, and still
            held = false;
            for (int i = 0; i < 40; i++) (void)decisions_step(&L, (decisions_eye_t){.looked = looked}, now + (uint32_t)i * 40);
            decisions_light(&L, "");
            decisions_scroll(&L, 0, now + 1600);
            for (int i = 0; i < 40; i++) (void)decisions_step(&L, (decisions_eye_t){.looked = looked, .rested = true}, now + 1600 + (uint32_t)i * 40);
            CHECK(L.rows == count && !decisions_moving(&L, now + 4000));
            for (int i = 0; i < count; i++) CHECK(!strcmp(L.row[i].d.id, list[i].id) && decisions_y(&L, i, now + 4000) == i * DEC_PITCH);
            step += 200;
            touched = now + 4000;
        }
    }
    printf("test_pod_decisions: %d checks passed, %d decisions\n", checks, made);
    return 0;
}
