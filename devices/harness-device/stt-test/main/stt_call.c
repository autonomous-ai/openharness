// Deepgram and Whisper over HTTPS (esp_http_client), Parakeet as unary gRPC over HTTP/2 (nghttp2 on esp-tls).
//
// Parakeet talks to nghttp2 directly rather than through sh2lib: sh2lib keeps the response headers to
// itself, and gRPC's answer is in them (grpc-status is a trailer). Its frame-send hook also prints every
// request header, the authorization one included, at debug level.
#include "stt_call.h"

#include <stdio.h>
#include <string.h>
#include <sys/select.h>

#include "audio_capture.h"
#include "esp_crt_bundle.h"
#include "esp_heap_caps.h"
#include "esp_http_client.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "esp_tls.h"
#include "mbedtls/platform_util.h"
#include "mbedtls/ssl.h"
#include "nghttp2/nghttp2.h"
#include "stt_codec.h"
#include "stt_keys.h"   // generated in the build folder from the keys file

static const char *TAG = "stt";

#define CALL_MS      30000        // one call, connect to answer
#define SOCKET_MS    10000        // one socket wait inside it
#define RESP_MAX     (64 * 1024)  // an answer past this is cut, and then fails to parse
#define AUTH_MAX     320

static const char *const DEEPGRAM_LANG[] = { "vi", "en", "multi" };
// backend/src/lib/parakeet.ts's PARAKEET_MODELS: the hosted model per language, its function id and code.
static const struct { const char *name, *code, *function_id; } PARAKEET[] = {
    { "vi", "vi-VN", "f3dff2bb-99f9-403d-a5f1-f574a757deb0" },   // parakeet-ctc-0.6b-vi
    { "en", "en-US", "2b940e91-a70e-4483-a958-d50408b96589" },   // parakeet-tdt-0.6b
};
static const char *const WHISPER_MODEL[] = { "gpt-4o-transcribe", "whisper-1" };

#define COUNT(a) ((int)(sizeof(a) / sizeof((a)[0])))

const char *stt_service_name(stt_service_t s)
{
    return s == STT_DEEPGRAM ? "Deepgram" : s == STT_PARAKEET ? "Parakeet" : "Whisper";
}

int stt_option_count(stt_service_t s)
{
    return s == STT_DEEPGRAM ? COUNT(DEEPGRAM_LANG) : s == STT_PARAKEET ? COUNT(PARAKEET) : COUNT(WHISPER_MODEL);
}

const char *stt_option_name(stt_service_t s, int o)
{
    if (o < 0 || o >= stt_option_count(s)) o = 0;
    return s == STT_DEEPGRAM ? DEEPGRAM_LANG[o] : s == STT_PARAKEET ? PARAKEET[o].name : WHISPER_MODEL[o];
}

bool stt_has_key(stt_service_t s)
{
    return (s == STT_DEEPGRAM ? STT_DEEPGRAM_API_KEY : s == STT_PARAKEET ? STT_NVIDIA_API_KEY : STT_OPENAI_API_KEY)[0] != 0;
}

static int64_t now_ms(void) { return esp_timer_get_time() / 1000; }

static char *s_resp;   // PSRAM, RESP_MAX: the answer's body
static size_t s_resp_len;

static void say(stt_result_t *out, const char *words)
{
    out->ok = false;
    snprintf(out->words, sizeof out->words, "%s", words);
}

static void say_late(stt_result_t *out, int64_t deadline, const char *words)
{
    say(out, now_ms() >= deadline ? "Timed out" : words);
}

// ── HTTPS ─────────────────────────────────────────────────────────────────────────────────────────────

typedef struct { const void *p; size_t n; } piece_t;

// Returns the HTTP status with the body in s_resp, or 0 with out->words said.
static int http_post(const char *url, const char *auth, const char *type, const piece_t *pieces, int count,
                     int64_t deadline, stt_result_t *out)
{
    size_t total = 0;
    for (int i = 0; i < count; i++) total += pieces[i].n;
    s_resp_len = 0;
    s_resp[0] = 0;
    esp_http_client_config_t cfg = {
        .url = url,
        .method = HTTP_METHOD_POST,
        .timeout_ms = SOCKET_MS,
        .crt_bundle_attach = esp_crt_bundle_attach,
        .buffer_size = 4096,
        .buffer_size_tx = 2048,
        .disable_auto_redirect = true,
    };
    esp_http_client_handle_t c = esp_http_client_init(&cfg);
    if (!c) { say(out, "Out of memory"); return 0; }
    esp_http_client_set_header(c, "Authorization", auth);
    esp_http_client_set_header(c, "Content-Type", type);
    int status = 0;
    if (esp_http_client_open(c, (int)total) != ESP_OK) { say_late(out, deadline, "Can't connect"); goto done; }
    for (int i = 0; i < count; i++) {
        const char *p = pieces[i].p;
        for (size_t off = 0; off < pieces[i].n;) {
            if (now_ms() >= deadline) { say(out, "Timed out"); goto done; }
            size_t n = pieces[i].n - off;
            int w = esp_http_client_write(c, p + off, (int)(n > 4096 ? 4096 : n));
            if (w <= 0) { say_late(out, deadline, "Upload failed"); goto done; }
            off += (size_t)w;
        }
    }
    int64_t length = esp_http_client_fetch_headers(c);
    if (length < 0) { say(out, length == -ESP_ERR_HTTP_EAGAIN ? "Timed out" : "No answer"); goto done; }
    int code = esp_http_client_get_status_code(c);
    for (;;) {
        if (now_ms() >= deadline) { say(out, "Timed out"); goto done; }
        int r = esp_http_client_read(c, s_resp + s_resp_len, (int)(RESP_MAX - 1 - s_resp_len));
        if (r == 0) break;
        if (r < 0) { say_late(out, deadline, r == -ESP_ERR_HTTP_EAGAIN ? "Timed out" : "Connection lost"); goto done; }
        s_resp_len += (size_t)r;
        if (s_resp_len >= RESP_MAX - 1) break;
    }
    s_resp[s_resp_len] = 0;
    status = code;
done:
    esp_http_client_close(c);
    esp_http_client_cleanup(c);
    return status;
}

static void finish_json(int status, stt_pick_t (*pick)(const char *, char *, size_t), stt_result_t *out)
{
    if (!status) return;
    if (status < 200 || status >= 300) {
        stt_failure_words(status, -1, out->words, sizeof out->words);
        return;
    }
    stt_pick_t p = pick(s_resp, out->text, sizeof out->text);
    if (p == STT_PICK_TEXT) out->ok = true;
    else say(out, p == STT_PICK_EMPTY ? "No words" : "Bad answer");
}

static bool make_auth(char auth[AUTH_MAX], const char *scheme, const char *key, stt_result_t *out)
{
    int n = snprintf(auth, AUTH_MAX, "%s %s", scheme, key);
    if (n > 0 && n < AUTH_MAX) return true;
    say(out, "Key too long");
    return false;
}

static void deepgram(int option, const uint8_t *pcm, size_t len, stt_result_t *out)
{
    char url[96], auth[AUTH_MAX];
    snprintf(url, sizeof url, "https://api.deepgram.com/v1/listen?model=nova-2&language=%s", DEEPGRAM_LANG[option]);
    if (!make_auth(auth, "Token", STT_DEEPGRAM_API_KEY, out)) return;
    uint8_t wav[STT_WAV_HEADER];
    stt_wav_header(wav, (uint32_t)len, AUDIO_SAMPLE_RATE);
    const piece_t body[] = { { wav, sizeof wav }, { pcm, len } };
    int64_t started = now_ms();
    int status = http_post(url, auth, "audio/wav", body, COUNT(body), started + CALL_MS, out);
    out->ms = (uint32_t)(now_ms() - started);
    mbedtls_platform_zeroize(auth, sizeof auth);
    ESP_LOGI(TAG, "deepgram %s: http %d, %lu ms, %u bytes back", DEEPGRAM_LANG[option], status,
             (unsigned long)out->ms, (unsigned)s_resp_len);
    finish_json(status, stt_deepgram_transcript, out);
}

static void whisper(int option, const uint8_t *pcm, size_t len, stt_result_t *out)
{
    static const char boundary[] = "harness-dial-stt-5617-a0c4e1";
    char auth[AUTH_MAX], head[320], tail[64];
    if (!make_auth(auth, "Bearer", STT_OPENAI_API_KEY, out)) return;
    size_t h = stt_multipart_head(head, sizeof head, boundary, WHISPER_MODEL[option]);
    size_t t = stt_multipart_tail(tail, sizeof tail, boundary);
    uint8_t wav[STT_WAV_HEADER];
    stt_wav_header(wav, (uint32_t)len, AUDIO_SAMPLE_RATE);
    const piece_t body[] = { { head, h }, { wav, sizeof wav }, { pcm, len }, { tail, t } };
    char type[80];
    snprintf(type, sizeof type, "multipart/form-data; boundary=%s", boundary);
    int64_t started = now_ms();
    int status = http_post("https://api.openai.com/v1/audio/transcriptions", auth, type, body, COUNT(body),
                           started + CALL_MS, out);
    out->ms = (uint32_t)(now_ms() - started);
    mbedtls_platform_zeroize(auth, sizeof auth);
    ESP_LOGI(TAG, "whisper %s: http %d, %lu ms, %u bytes back", WHISPER_MODEL[option], status,
             (unsigned long)out->ms, (unsigned)s_resp_len);
    finish_json(status, stt_openai_text, out);
}

// ── gRPC over HTTP/2 ──────────────────────────────────────────────────────────────────────────────────

typedef struct {
    esp_tls_t *tls;
    const uint8_t *prefix, *pcm;
    size_t prefix_len, pcm_len, sent;
    int32_t stream;
    int http_status, grpc_status;
    bool closed;
    uint32_t close_error;
} h2_call_t;

// The socket blocks (SOCKET_MS at most): a write either lands or fails. A non-blocking mbedTLS write that
// stops halfway must be retried with the very same arguments, which nghttp2 does not promise.
static nghttp2_ssize h2_send(nghttp2_session *s, const uint8_t *data, size_t len, int flags, void *user)
{
    (void)s; (void)flags;
    h2_call_t *c = user;
    ssize_t rv = esp_tls_conn_write(c->tls, data, len);
    return rv > 0 ? rv : NGHTTP2_ERR_CALLBACK_FAILURE;
}

// The request body: the prefix (gRPC frame header and RecognizeRequest's head), then the PCM in place.
static nghttp2_ssize h2_body(nghttp2_session *s, int32_t id, uint8_t *buf, size_t len, uint32_t *flags,
                             nghttp2_data_source *src, void *user)
{
    (void)s; (void)id; (void)src;
    h2_call_t *c = user;
    size_t total = c->prefix_len + c->pcm_len, n = 0;
    while (n < len && c->sent < total) {
        const uint8_t *from = c->sent < c->prefix_len ? c->prefix + c->sent : c->pcm + (c->sent - c->prefix_len);
        size_t avail = c->sent < c->prefix_len ? c->prefix_len - c->sent : total - c->sent;
        size_t k = avail < len - n ? avail : len - n;
        memcpy(buf + n, from, k);
        n += k;
        c->sent += k;
    }
    if (c->sent == total) *flags |= NGHTTP2_DATA_FLAG_EOF;
    return (nghttp2_ssize)n;
}

static int small_int(const uint8_t *v, size_t n)
{
    if (!n || n > 4) return 9999;
    int x = 0;
    for (size_t i = 0; i < n; i++) {
        if (v[i] < '0' || v[i] > '9') return 9999;
        x = x * 10 + (v[i] - '0');
    }
    return x;
}

static int h2_header(nghttp2_session *s, const nghttp2_frame *frame, const uint8_t *name, size_t namelen,
                     const uint8_t *value, size_t valuelen, uint8_t flags, void *user)
{
    (void)s; (void)flags;
    h2_call_t *c = user;
    if (frame->hd.stream_id != c->stream) return 0;
    if (namelen == 7 && !memcmp(name, ":status", 7)) c->http_status = small_int(value, valuelen);
    else if (namelen == 11 && !memcmp(name, "grpc-status", 11)) c->grpc_status = small_int(value, valuelen);
    // grpc-message is never read: an error's words can echo the request.
    return 0;
}

static int h2_data(nghttp2_session *s, uint8_t flags, int32_t id, const uint8_t *data, size_t len, void *user)
{
    (void)s; (void)flags;
    h2_call_t *c = user;
    if (id != c->stream) return 0;
    size_t room = RESP_MAX - 1 - s_resp_len;
    size_t k = len < room ? len : room;
    memcpy(s_resp + s_resp_len, data, k);
    s_resp_len += k;
    return 0;
}

static int h2_close(nghttp2_session *s, int32_t id, uint32_t error, void *user)
{
    (void)s;
    h2_call_t *c = user;
    if (id == c->stream) { c->closed = true; c->close_error = error; }
    return 0;
}

#define NV(n, v, f) { (uint8_t *)(n), (uint8_t *)(v), sizeof(n) - 1, strlen(v), (f) }

static void parakeet(int option, const uint8_t *pcm, size_t len, stt_result_t *out)
{
    uint8_t prefix[64];
    char auth[AUTH_MAX];
    size_t prefix_len = stt_riva_prefix(prefix, sizeof prefix, PARAKEET[option].code, AUDIO_SAMPLE_RATE, (uint32_t)len);
    if (!prefix_len) { say(out, "Clip too long"); return; }
    if (!make_auth(auth, "Bearer", STT_NVIDIA_API_KEY, out)) return;
    s_resp_len = 0;
    h2_call_t c = { .prefix = prefix, .prefix_len = prefix_len, .pcm = pcm, .pcm_len = len,
                    .stream = -1, .grpc_status = -1 };
    nghttp2_session *sess = NULL;
    int64_t started = now_ms(), deadline = started + CALL_MS;

    c.tls = esp_tls_init();
    if (!c.tls) { say(out, "Out of memory"); goto done; }
    const char *alpn[] = { "h2", NULL };
    esp_tls_cfg_t cfg = {
        .alpn_protos = alpn,
        .crt_bundle_attach = esp_crt_bundle_attach,
        .timeout_ms = SOCKET_MS,   // connect, and every socket read and write after it
    };
    if (esp_tls_conn_http_new_sync("https://grpc.nvcf.nvidia.com", &cfg, c.tls) != 1) {
        say_late(out, deadline, "Can't connect");
        goto done;
    }
    const char *proto = mbedtls_ssl_get_alpn_protocol((mbedtls_ssl_context *)esp_tls_get_ssl_context(c.tls));
    if (!proto || strcmp(proto, "h2") != 0) { say(out, "No HTTP/2"); goto done; }
    int fd = -1;
    esp_tls_get_conn_sockfd(c.tls, &fd);

    nghttp2_session_callbacks *cb;
    if (nghttp2_session_callbacks_new(&cb) != 0) { say(out, "Out of memory"); goto done; }
    nghttp2_session_callbacks_set_send_callback2(cb, h2_send);
    nghttp2_session_callbacks_set_on_header_callback(cb, h2_header);
    nghttp2_session_callbacks_set_on_data_chunk_recv_callback(cb, h2_data);
    nghttp2_session_callbacks_set_on_stream_close_callback(cb, h2_close);
    int rv = nghttp2_session_client_new(&sess, cb, &c);
    nghttp2_session_callbacks_del(cb);
    if (rv != 0) { sess = NULL; say(out, "Out of memory"); goto done; }
    nghttp2_submit_settings(sess, NGHTTP2_FLAG_NONE, NULL, 0);
    const nghttp2_nv nv[] = {
        NV(":method", "POST", NGHTTP2_NV_FLAG_NONE),
        NV(":scheme", "https", NGHTTP2_NV_FLAG_NONE),
        NV(":path", "/nvidia.riva.asr.RivaSpeechRecognition/Recognize", NGHTTP2_NV_FLAG_NONE),
        NV(":authority", "grpc.nvcf.nvidia.com", NGHTTP2_NV_FLAG_NONE),
        NV("content-type", "application/grpc", NGHTTP2_NV_FLAG_NONE),
        NV("te", "trailers", NGHTTP2_NV_FLAG_NONE),
        NV("function-id", PARAKEET[option].function_id, NGHTTP2_NV_FLAG_NONE),
        // Never into HPACK's table: the key is sent once and indexed nowhere.
        NV("authorization", auth, NGHTTP2_NV_FLAG_NO_INDEX),
    };
    nghttp2_data_provider2 body = { .read_callback = h2_body };
    c.stream = nghttp2_submit_request2(sess, NULL, nv, COUNT(nv), &body, NULL);
    if (c.stream < 0) { say(out, "Request failed"); goto done; }

    // Send what flow control lets through, then read only what has arrived: a read waits on select() for
    // 20 ms at most, so a window update or the answer is taken as it comes and the deadline is checked often.
    uint8_t rx[2048];
    while (!c.closed) {
        if (now_ms() >= deadline) { say(out, "Timed out"); goto done; }
        if (nghttp2_session_want_write(sess) && nghttp2_session_send(sess) != 0) {
            say_late(out, deadline, "Connection lost");
            goto done;
        }
        if (!nghttp2_session_want_read(sess) && !nghttp2_session_want_write(sess)) break;
        if (esp_tls_get_bytes_avail(c.tls) <= 0) {
            fd_set rd;
            FD_ZERO(&rd);
            FD_SET(fd, &rd);
            struct timeval tv = { .tv_sec = 0, .tv_usec = 20000 };
            if (select(fd + 1, &rd, NULL, NULL, &tv) <= 0) continue;
        }
        ssize_t n = esp_tls_conn_read(c.tls, rx, sizeof rx);
        if (n > 0) {
            if (nghttp2_session_mem_recv2(sess, rx, (size_t)n) < 0) { say(out, "Bad answer"); goto done; }
        } else if (n != ESP_TLS_ERR_SSL_WANT_READ && n != ESP_TLS_ERR_SSL_WANT_WRITE) {
            say_late(out, deadline, "Connection lost");   // 0: the server closed it
            goto done;
        }
    }

    if (c.http_status && c.http_status != 200) {
        stt_failure_words(c.http_status, -1, out->words, sizeof out->words);
    } else if (c.grpc_status > 0) {
        stt_failure_words(200, c.grpc_status, out->words, sizeof out->words);
    } else if (c.grpc_status < 0) {
        snprintf(out->words, sizeof out->words, "Service error h2 %lu", (unsigned long)c.close_error);
    } else {
        const uint8_t *msg;
        size_t msg_len;
        if (!stt_grpc_message((const uint8_t *)s_resp, s_resp_len, &msg, &msg_len)) { say(out, "Bad answer"); goto done; }
        stt_pick_t p = stt_riva_transcript(msg, msg_len, out->text, sizeof out->text);
        if (p == STT_PICK_TEXT) out->ok = true;
        else say(out, p == STT_PICK_EMPTY ? "No words" : "Bad answer");
    }
done:
    out->ms = (uint32_t)(now_ms() - started);
    mbedtls_platform_zeroize(auth, sizeof auth);
    if (sess) nghttp2_session_del(sess);
    if (c.tls) esp_tls_conn_destroy(c.tls);
    ESP_LOGI(TAG, "parakeet %s: http %d grpc %d, %lu ms, %u bytes back", PARAKEET[option].name, c.http_status,
             c.grpc_status, (unsigned long)out->ms, (unsigned)s_resp_len);
}

void stt_call(stt_service_t s, int option, const uint8_t *pcm, size_t len, stt_result_t *out)
{
    memset(out, 0, sizeof *out);
    if (option < 0 || option >= stt_option_count(s)) option = 0;
    if (!stt_has_key(s)) { say(out, "No key"); return; }
    if (!s_resp) s_resp = heap_caps_malloc(RESP_MAX, MALLOC_CAP_SPIRAM);
    if (!s_resp) { say(out, "Out of memory"); return; }
    if (s == STT_DEEPGRAM) deepgram(option, pcm, len, out);
    else if (s == STT_PARAKEET) parakeet(option, pcm, len, out);
    else whisper(option, pcm, len, out);
}
