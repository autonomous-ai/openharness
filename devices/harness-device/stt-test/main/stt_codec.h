// The STT test's pure code: what goes on the wire and what comes back. No ESP-IDF here, so
// test/run.sh proves it on the host with a plain cc.
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// A canonical 44-byte WAV header for mono 16-bit PCM of pcm_bytes at rate Hz.
#define STT_WAV_HEADER 44
void stt_wav_header(uint8_t out[STT_WAV_HEADER], uint32_t pcm_bytes, uint32_t rate);

// Everything Parakeet's gRPC body holds before the PCM: the 5-byte gRPC frame header (uncompressed,
// big-endian length), then a RecognizeRequest (riva_asr.proto) up to and including audio(2)'s tag and
// length. The PCM follows as it is, so a 30 s clip is never copied. Returns the prefix's length, or 0
// when cap is too small (never a partial prefix).
//   RecognitionConfig: encoding(1)=LINEAR_PCM(1), sample_rate_hertz(2), language_code(3),
//   max_alternatives(4)=1, audio_channel_count(7)=1, enable_automatic_punctuation(11)=true
size_t stt_riva_prefix(uint8_t *out, size_t cap, const char *language_code, uint32_t rate,
                       uint32_t pcm_bytes);

// The first message of a gRPC body. False for a compressed or truncated frame.
bool stt_grpc_message(const uint8_t *body, size_t len, const uint8_t **msg, size_t *msg_len);

typedef enum {
    STT_PICK_TEXT,    // words, in out
    STT_PICK_EMPTY,   // a good answer with no words
    STT_PICK_BAD,     // not the answer's shape
} stt_pick_t;

// RecognizeResponse: every result's first alternative's transcript, trimmed and joined by one space
// (a clip with pauses comes back as several results). out is cut on a UTF-8 character boundary.
stt_pick_t stt_riva_transcript(const uint8_t *msg, size_t len, char *out, size_t cap);

// Deepgram: results.channels[0].alternatives[0].transcript.
stt_pick_t stt_deepgram_transcript(const char *json, char *out, size_t cap);

// OpenAI's /v1/audio/transcriptions: text.
stt_pick_t stt_openai_text(const char *json, char *out, size_t cap);

// The multipart body around the WAV for OpenAI: the model part and the file part's header, then the
// closing boundary. Each returns its length, or 0 when cap is too small.
size_t stt_multipart_head(char *out, size_t cap, const char *boundary, const char *model);
size_t stt_multipart_tail(char *out, size_t cap, const char *boundary);

// Plain words for a failed call, from the HTTP status (0: none) and the gRPC status (-1: none).
// Never the service's own message: an error's text can echo the request, the key included.
void stt_failure_words(int http_status, int grpc_status, char *out, size_t cap);
