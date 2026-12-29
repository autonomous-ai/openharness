// Mono PCM capture and playback share the I2S clocks on the Pro.
#pragma once

#include <stdbool.h>
#include <stdint.h>

// 16 kHz mono, the rate the speech models are trained on. It travels with the audio (`voice.begin` carries it as
// `sr`), so the daemon writes the right WAV header.
#define AUDIO_SAMPLE_RATE 16000

// One-time init of I2S (TX and RX, which share BCLK/WS) and the ES7210. False: no microphone. Safe to repeat.
bool audio_capture_init(void);

// Open the mic stream (16k/mono/16-bit) before reading. Returns true on success.
bool audio_capture_start(void);

// Blocking read of exactly `len` PCM bytes. Returns `len`, or <= 0 on error.
int audio_capture_read(uint8_t *buf, int len);

// Close the mic stream.
void audio_capture_stop(void);

// DMA queue overflows since the current capture opened; a count above zero means lost samples.
uint32_t audio_capture_overruns(void);

// One-time init of the ES8311 speaker path (after audio_capture_init). On failure it logs once and audio_beep stays a no-op.
void audio_beep_init(void);

// The notification beep: three short ~2 kHz tones. Never blocks, safe from any task; silent while a recording is open.
void audio_beep(void);

// Caller retains this mono 16 kHz clip until audio_speaking() clears. A touch cuts it short.
bool audio_speak(const int16_t *samples, uint32_t count);
// How loud the next clips play, 0 to 100 (60 until told, and over 60 is taken as 60: audio_capture.c says why): the computer
// sets it, and the chime keeps its own.
void audio_speech_volume(unsigned percent);
bool audio_speaking(void);
// After audio_speaking() clears, true only if the last accepted clip finished. Chimes leave it alone.
bool audio_played(void);
unsigned audio_speech_level(void);   // 0..100, from the latest speaker block, no audio retained
void audio_silence(void);

// A beep is playing, from the speaker's open to its close: the Pro's supply read keeps off the I2C bus meanwhile (#5474).
bool audio_beep_active(void);
