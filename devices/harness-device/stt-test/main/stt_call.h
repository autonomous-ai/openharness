// The three speech-to-text calls, made from the dial (#5617, test only).
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef enum { STT_DEEPGRAM, STT_PARAKEET, STT_WHISPER, STT_SERVICES } stt_service_t;

#define STT_TEXT_MAX 2048

typedef struct {
    bool ok;                   // text holds words
    uint32_t ms;               // the call's time: connect, upload and answer; 0 when no call was made
    char words[48];            // when !ok: plain words for the failure ("Key refused", "No words", ...)
    char text[STT_TEXT_MAX];
} stt_result_t;

// The service's name and its options (Deepgram's and Parakeet's language, Whisper's model).
const char *stt_service_name(stt_service_t s);
int stt_option_count(stt_service_t s);
const char *stt_option_name(stt_service_t s, int option);
// Whether the build's keys file gave this service a key.
bool stt_has_key(stt_service_t s);

// One call, bounded at about 30 s. pcm is 16 kHz mono 16-bit. Never logs or shows a key or the text.
void stt_call(stt_service_t s, int option, const uint8_t *pcm, size_t pcm_len, stt_result_t *out);
