// The chime's PCM path (main/audio/max_beep.c): the Pro's beep in blocks, the recorder's claim, a failed open or write.
// Built alone: cc ... -I main -I <pro>/main main/audio/max_beep.c <pro>/main/audio/beep_tone.c this.
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "audio/beep_tone.h"
#include "audio/max_beep.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); abort(); } checks++; } while (0)

#define MAX_SAMPLES 16000   // a second: more than the whole beep
#define MAX_CALLS 64

// A fake output: every call in order ('m' mic_wants, 'o' open, 'w' write, 'c' close) and every sample written.
typedef struct {
    char calls[MAX_CALLS];
    int n_calls;
    int16_t pcm[MAX_SAMPLES];
    size_t n_pcm;
    int writes;
    size_t max_write;
    bool open_ok;
    int write_fails_at;    // the write with this number (1-based) fails; 0: none
    int mic_after_writes;  // mic_wants turns true once this many writes are done; -1: never
} fake_t;

static void call(fake_t *f, char c)
{
    CHECK(f->n_calls < MAX_CALLS);
    f->calls[f->n_calls++] = c;
}

static bool fake_open(void *ctx)
{
    fake_t *f = ctx;
    call(f, 'o');
    return f->open_ok;
}

static bool fake_write(void *ctx, const int16_t *pcm, size_t n)
{
    fake_t *f = ctx;
    call(f, 'w');
    f->writes++;
    if (n > f->max_write) f->max_write = n;
    if (f->writes == f->write_fails_at) return false;
    CHECK(f->n_pcm + n <= MAX_SAMPLES);
    memcpy(f->pcm + f->n_pcm, pcm, n * sizeof *pcm);
    f->n_pcm += n;
    return true;
}

static void fake_close(void *ctx) { call(ctx, 'c'); }

static bool fake_mic_wants(void *ctx)
{
    fake_t *f = ctx;
    call(f, 'm');
    return f->mic_after_writes >= 0 && f->writes >= f->mic_after_writes;
}

static fake_t *fake_new(void)
{
    fake_t *f = calloc(1, sizeof *f);
    CHECK(f != NULL);
    f->open_ok = true;
    f->mic_after_writes = -1;
    return f;
}

static max_beep_io_t io_of(fake_t *f)
{
    return (max_beep_io_t){.ctx = f, .open = fake_open, .write = fake_write, .close = fake_close,
                           .mic_wants = fake_mic_wants};
}

static int count(const fake_t *f, char c)
{
    int n = 0;
    for (int i = 0; i < f->n_calls; i++) n += f->calls[i] == c;
    return n;
}

static int first(const fake_t *f, char c)
{
    for (int i = 0; i < f->n_calls; i++)
        if (f->calls[i] == c) return i;
    return -1;
}

static int last(const fake_t *f, char c)
{
    for (int i = f->n_calls - 1; i >= 0; i--)
        if (f->calls[i] == c) return i;
    return -1;
}

static int16_t block[MAX_BEEP_BLOCK];

static void plays_the_pro_beep(void)
{
    fake_t *f = fake_new();
    const max_beep_io_t io = io_of(f);
    const size_t total = beep_tone_samples();
    CHECK(total <= MAX_SAMPLES);
    CHECK(max_beep_play(&io, block) == total);

    static int16_t want[MAX_SAMPLES];
    beep_tone_render(want, 0, total);
    CHECK(f->n_pcm == total);
    CHECK(memcmp(f->pcm, want, total * sizeof want[0]) == 0);
    CHECK(f->max_write <= MAX_BEEP_BLOCK);

    CHECK(count(f, 'o') == 1);
    CHECK(count(f, 'c') == 1);
    CHECK(first(f, 'o') < first(f, 'w'));
    CHECK(last(f, 'c') > last(f, 'w'));
    CHECK(last(f, 'c') == f->n_calls - 1);
    // The recorder is asked before the open and before every block.
    CHECK(first(f, 'm') == 0);
    for (int i = 0; i < f->n_calls; i++)
        if (f->calls[i] == 'w') CHECK(i > 0 && f->calls[i - 1] == 'm');
    free(f);
}

static void mic_claim_stops_within_a_block(void)
{
    fake_t *f = fake_new();
    f->mic_after_writes = 3;
    const max_beep_io_t io = io_of(f);
    CHECK(max_beep_play(&io, block) == 3 * MAX_BEEP_BLOCK);
    CHECK(f->writes == 3);
    CHECK(count(f, 'c') == 1);
    CHECK(f->calls[f->n_calls - 1] == 'c');

    // What was written is the beep's start.
    static int16_t want[3 * MAX_BEEP_BLOCK];
    beep_tone_render(want, 0, 3 * MAX_BEEP_BLOCK);
    CHECK(memcmp(f->pcm, want, sizeof want) == 0);
    free(f);
}

static void mic_claimed_first(void)
{
    fake_t *f = fake_new();
    f->mic_after_writes = 0;
    const max_beep_io_t io = io_of(f);
    CHECK(max_beep_play(&io, block) == 0);
    CHECK(count(f, 'o') == 0);
    CHECK(count(f, 'w') == 0);
    CHECK(count(f, 'c') == 0);
    free(f);
}

static void failed_open_writes_nothing(void)
{
    fake_t *f = fake_new();
    f->open_ok = false;
    const max_beep_io_t io = io_of(f);
    CHECK(max_beep_play(&io, block) == 0);
    CHECK(count(f, 'o') == 1);
    CHECK(count(f, 'w') == 0);
    CHECK(count(f, 'c') == 0);
    free(f);
}

static void failed_write_stops_and_closes(void)
{
    fake_t *f = fake_new();
    f->write_fails_at = 1;
    const max_beep_io_t io = io_of(f);
    CHECK(max_beep_play(&io, block) == 0);
    CHECK(count(f, 'w') == 1);
    CHECK(count(f, 'c') == 1);
    CHECK(f->calls[f->n_calls - 1] == 'c');

    // A write failing later counts the blocks before it.
    fake_t *g = fake_new();
    g->write_fails_at = 4;
    const max_beep_io_t io2 = io_of(g);
    CHECK(max_beep_play(&io2, block) == 3 * MAX_BEEP_BLOCK);
    CHECK(count(g, 'w') == 4);
    CHECK(count(g, 'c') == 1);
    free(f);
    free(g);
}

int main(void)
{
    plays_the_pro_beep();
    mic_claim_stops_within_a_block();
    mic_claimed_first();
    failed_open_writes_nothing();
    failed_write_stops_and_closes();
    printf("test_max_beep: %d checks passed\n", checks);
    return 0;
}
