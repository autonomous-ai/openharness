// Mono PCM capture and playback share the I2S clocks on the Pro.
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// 16 kHz mono, the rate the speech models are trained on. It travels with the audio (`voice.begin` carries it as
// `sr`), so the daemon writes the right WAV header.
#define AUDIO_SAMPLE_RATE 16000

// One-time init of I2S (TX and RX, which share BCLK/WS) and the ES7210. False: no microphone. Safe to repeat.
bool audio_capture_init(void);

// Listen from now on (16k/mono/16-bit), before reading. Returns true on success.
bool audio_capture_start(void);

// Blocking read of exactly `len` PCM bytes. Returns `len`, or <= 0 on error.
int audio_capture_read(uint8_t *buf, int len);

// Listen no more.
void audio_capture_stop(void);

// While nobody listens: one block of the room that is there already, without waiting. False where there is none, while a recording is open, a clip or a
// chime plays, or the microphone is not open: this never opens it. The capture task's alone. On the round dial always false.
bool audio_capture_room(int16_t *pcm, size_t samples);

// DMA queue overflows since the current capture opened; a count above zero means lost samples.
uint32_t audio_capture_overruns(void);

// One-time init of the ES8311 speaker path (after audio_capture_init), and both codecs opened, which run from then on. On failure it logs
// once and audio_beep stays a no-op.
void audio_beep_init(void);

#ifdef AUDIO_LENT
// On the round dial instead of both inits. The codecs are its own driver's, lent while Chief is there (chief_codecs.h). audio_prepare makes the speaker's
// task, which takes them after audio_take, once a recording of today's is over, and opens both then. Until they are here there is no microphone, and
// audio_speech_ready() is false. False: no memory for the task. They are let go only while nobody records and no clip is held; from any task.
bool audio_prepare(void);
void audio_take(void);
void audio_let_go(void);
#endif

// The notification beep: three short ~2 kHz tones. Never blocks, safe from any task; silent while a recording is open.
void audio_beep(void);

// Chief's words, mono at 16 kHz, in a buffer the caller keeps until audio_speaking() clears. They may still be coming as they
// play: `count` samples are there, and are they all? Each call of audio_speak_more says how many there are now. Run dry, the
// speaker waits in silence and goes on as more comes; after SPEECH_DRY_MS the clip is over, not played. A touch cuts it short.
#define SPEECH_DRY_MS 25000   // the computer keeps a clip open as long for its next piece
#define SPEECH_GAP_MS 400
bool audio_speak(const int16_t *samples, uint32_t count, bool whole);
void audio_speak_more(uint32_t count, bool whole);
// How loud the next clips play, 0 to 100 (60 until told, and over 60 is taken as 60: audio_capture.c says why): the computer
// sets it, and the chime keeps its own. On a weak port neither is louder than it bears (speech_power.h).
void audio_speech_volume(unsigned percent);
// Not in the first seconds after a start, until the supply stands still. A chime is not heard before that; a clip waits.
bool audio_speech_ready(void);
// The supply at rest in mV, the volume that is safe by it (60: all there is; 0: none), and whether a clip took the power before this start. False: not known yet.
bool audio_supply(unsigned *mv, unsigned *volume, bool *took_power);
bool audio_speaking(void);
// After audio_speaking() clears, true only if the last accepted clip finished. Chimes leave it alone.
bool audio_played(void);
// … true if not a sample of it left the speaker: no volume was safe, the speaker did not open, or it was silenced before.
bool audio_unheard(void);
// It has waited for more of them for SPEECH_GAP_MS: Chief thinks in the middle of what he says.
bool audio_speech_waits(void);
unsigned audio_speech_level(void);   // 0..100, from the latest speaker block, no audio retained
void audio_silence(void);

// The amplifier, both codecs and I2S off, whatever left them on: first thing at a start, and last before a restart on purpose, which resets the
// CPUs alone (sys/start_box.h). How the codecs were found, for the log.
const char *audio_quiet(void);

// A beep is playing, from the speaker's open to its close: the Pro's supply read keeps off the I2C bus meanwhile (#5474).
bool audio_beep_active(void);
