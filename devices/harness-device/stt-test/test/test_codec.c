// Host tests for stt_codec.c: the bytes the dial sends and the words it reads back.
// Built and run by test/run.sh with a plain cc and ESP-IDF's own cJSON source.
#include "stt_codec.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int failures;

#define CHECK(cond) do { if (!(cond)) { printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond); failures++; } } while (0)

static void check_bytes(const char *what, const uint8_t *got, size_t got_len, const uint8_t *want, size_t want_len)
{
    if (got_len == want_len && memcmp(got, want, want_len) == 0) return;
    printf("FAIL %s\n  got  (%zu):", what, got_len);
    for (size_t i = 0; i < got_len; i++) printf(" %02x", got[i]);
    printf("\n  want (%zu):", want_len);
    for (size_t i = 0; i < want_len; i++) printf(" %02x", want[i]);
    printf("\n");
    failures++;
}

static void check_text(const char *what, const char *got, const char *want)
{
    if (strcmp(got, want) == 0) return;
    printf("FAIL %s: got \"%s\", want \"%s\"\n", what, got, want);
    failures++;
}

static void test_wav_header(void)
{
    uint8_t h[STT_WAV_HEADER];
    stt_wav_header(h, 32000, 16000);
    static const uint8_t want[] = {
        'R','I','F','F', 0x24,0x7d,0x00,0x00, 'W','A','V','E',
        'f','m','t',' ', 0x10,0x00,0x00,0x00, 0x01,0x00, 0x01,0x00,
        0x80,0x3e,0x00,0x00, 0x00,0x7d,0x00,0x00, 0x02,0x00, 0x10,0x00,
        'd','a','t','a', 0x00,0x7d,0x00,0x00,
    };
    check_bytes("wav header", h, sizeof h, want, sizeof want);
}

static void test_riva_prefix_small(void)
{
    uint8_t out[64];
    size_t n = stt_riva_prefix(out, sizeof out, "vi-VN", 16000, 4);
    // gRPC frame: uncompressed, 26-byte message. RecognizeRequest: config(1) is 18 bytes of
    // encoding=LINEAR_PCM, rate=16000, "vi-VN", 1 alternative, 1 channel, punctuation; audio(2) has 4 bytes.
    static const uint8_t want[] = {
        0x00, 0x00,0x00,0x00,0x1a,
        0x0a,0x12,
          0x08,0x01,
          0x10,0x80,0x7d,
          0x1a,0x05,'v','i','-','V','N',
          0x20,0x01,
          0x38,0x01,
          0x58,0x01,
        0x12,0x04,
    };
    check_bytes("riva prefix (4 bytes of audio)", out, n, want, sizeof want);
}

static void test_riva_prefix_full_clip(void)
{
    uint8_t out[64];
    size_t n = stt_riva_prefix(out, sizeof out, "en-US", 16000, 960000);
    // 960000 is varint 80 cc 3a; the message is 2 + 18 + 1 + 3 + 960000 = 960024 = 0x0ea618.
    static const uint8_t frame[] = { 0x00, 0x00,0x0e,0xa6,0x18 };
    check_bytes("riva frame (30 s clip)", out, 5, frame, sizeof frame);
    static const uint8_t tail[] = { 0x12, 0x80,0xcc,0x3a };
    CHECK(n == 5 + 2 + 18 + 4);
    check_bytes("riva audio tag (30 s clip)", out + n - 4, 4, tail, sizeof tail);
    CHECK(stt_riva_prefix(out, 10, "en-US", 16000, 4) == 0);   // too small: nothing, never a partial prefix
}

static void test_grpc_message(void)
{
    const uint8_t *msg = NULL; size_t len = 99;
    static const uint8_t one[] = { 0x00, 0x00,0x00,0x00,0x03, 0xaa,0xbb,0xcc };
    CHECK(stt_grpc_message(one, sizeof one, &msg, &len) && len == 3 && msg == one + 5);
    static const uint8_t empty[] = { 0x00, 0x00,0x00,0x00,0x00 };
    CHECK(stt_grpc_message(empty, sizeof empty, &msg, &len) && len == 0);
    static const uint8_t compressed[] = { 0x01, 0x00,0x00,0x00,0x01, 0xaa };
    CHECK(!stt_grpc_message(compressed, sizeof compressed, &msg, &len));
    static const uint8_t short_body[] = { 0x00, 0x00,0x00,0x00,0x04, 0xaa };
    CHECK(!stt_grpc_message(short_body, sizeof short_body, &msg, &len));
    CHECK(!stt_grpc_message(one, 4, &msg, &len));
}

static void test_riva_transcript(void)
{
    char out[64];
    // Two results (a pause splits a clip), each with a float confidence and audio_processed, then id(100).
    static const uint8_t resp[] = {
        0x0a,0x17,                                   // results #1, 23 bytes
          0x0a,0x10,                                 //   alternatives, 16 bytes
            0x0a,0x09,'x','i','n',' ','c','h',0xc3,0xa0,'o',
            0x15,0x66,0x66,0x66,0x3f,                //   confidence (fixed32)
          0x1d,0x00,0x00,0x80,0x3f,                  //   audio_processed (fixed32)
        0x0a,0x0b,                                   // results #2, 11 bytes
          0x0a,0x09,
            0x0a,0x07,' ','b',0xe1,0xba,0xa1,'n',' ',
        0x0a,0x00,                                   // results #3, empty: no alternatives
        0xa2,0x06,0x03, 0x0a,0x01,'a',               // id(100) RequestId { value: "a" }
    };
    CHECK(stt_riva_transcript(resp, sizeof resp, out, sizeof out) == STT_PICK_TEXT);
    check_text("riva transcript", out, "xin ch\xc3\xa0o b\xe1\xba\xa1n");

    CHECK(stt_riva_transcript(resp, 0, out, sizeof out) == STT_PICK_EMPTY);
    static const uint8_t blank[] = { 0x0a,0x06, 0x0a,0x04, 0x0a,0x02,' ',' ' };
    CHECK(stt_riva_transcript(blank, sizeof blank, out, sizeof out) == STT_PICK_EMPTY);
    // A length past the end is a broken answer, not words.
    static const uint8_t broken[] = { 0x0a,0x20, 0x0a,0x02 };
    CHECK(stt_riva_transcript(broken, sizeof broken, out, sizeof out) == STT_PICK_BAD);

    // A small buffer is cut on a character boundary, never inside a UTF-8 sequence.
    char tiny[8];
    CHECK(stt_riva_transcript(resp, sizeof resp, tiny, sizeof tiny) == STT_PICK_TEXT);
    check_text("riva transcript, cut", tiny, "xin ch");
}

static void test_deepgram(void)
{
    char out[64];
    const char *ok = "{\"metadata\":{\"request_id\":\"x\"},\"results\":{\"channels\":[{\"alternatives\":"
                     "[{\"transcript\":\"xin ch\xc3\xa0o\",\"confidence\":0.9,\"words\":[]}]}]}}";
    CHECK(stt_deepgram_transcript(ok, out, sizeof out) == STT_PICK_TEXT);
    check_text("deepgram transcript", out, "xin ch\xc3\xa0o");
    const char *empty = "{\"results\":{\"channels\":[{\"alternatives\":[{\"transcript\":\"\"}]}]}}";
    CHECK(stt_deepgram_transcript(empty, out, sizeof out) == STT_PICK_EMPTY);
    CHECK(stt_deepgram_transcript("{\"err_code\":\"INVALID_AUTH\"}", out, sizeof out) == STT_PICK_BAD);
    CHECK(stt_deepgram_transcript("not json", out, sizeof out) == STT_PICK_BAD);
}

static void test_openai(void)
{
    char out[64];
    CHECK(stt_openai_text("{\"text\":\"Hello there.\",\"usage\":{\"type\":\"tokens\"}}", out, sizeof out) == STT_PICK_TEXT);
    check_text("openai text", out, "Hello there.");
    CHECK(stt_openai_text("{\"text\":\"  \"}", out, sizeof out) == STT_PICK_EMPTY);
    CHECK(stt_openai_text("{\"error\":{\"message\":\"no\"}}", out, sizeof out) == STT_PICK_BAD);
}

static void test_multipart(void)
{
    char head[256], tail[32];
    size_t h = stt_multipart_head(head, sizeof head, "b0und", "whisper-1");
    size_t t = stt_multipart_tail(tail, sizeof tail, "b0und");
    check_text("multipart head", head,
               "--b0und\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\nwhisper-1\r\n"
               "--b0und\r\nContent-Disposition: form-data; name=\"file\"; filename=\"clip.wav\"\r\n"
               "Content-Type: audio/wav\r\n\r\n");
    check_text("multipart tail", tail, "\r\n--b0und--\r\n");
    CHECK(h == strlen(head) && t == strlen(tail));
    CHECK(stt_multipart_head(head, 16, "b0und", "whisper-1") == 0);
}

static void test_failure_words(void)
{
    char out[48];
    stt_failure_words(401, -1, out, sizeof out); check_text("http 401", out, "Key refused");
    stt_failure_words(403, -1, out, sizeof out); check_text("http 403", out, "Key refused");
    stt_failure_words(500, -1, out, sizeof out); check_text("http 500", out, "Service error 500");
    stt_failure_words(200, 16, out, sizeof out); check_text("grpc 16", out, "Key refused");
    stt_failure_words(200, 7, out, sizeof out);  check_text("grpc 7", out, "Key refused");
    stt_failure_words(200, 4, out, sizeof out);  check_text("grpc 4", out, "Timed out");
    stt_failure_words(200, 5, out, sizeof out);  check_text("grpc 5", out, "Service error NOT_FOUND");
    stt_failure_words(200, 99, out, sizeof out); check_text("grpc 99", out, "Service error gRPC 99");
}

int main(void)
{
    test_wav_header();
    test_riva_prefix_small();
    test_riva_prefix_full_clip();
    test_grpc_message();
    test_riva_transcript();
    test_deepgram();
    test_openai();
    test_multipart();
    test_failure_words();
    if (failures) { printf("%d failure(s)\n", failures); return 1; }
    printf("stt codec: all tests passed\n");
    return 0;
}
