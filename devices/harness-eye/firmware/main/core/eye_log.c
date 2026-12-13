#include "core/eye_log.h"

#include <stdbool.h>

static bool cut(char c)
{
    return c == '\r' || c == '\n' || c == ' ';
}

size_t eye_log_line(char *out, size_t cap, const char *in, size_t len)
{
    if (cap == 0) return 0;
    size_t n = len;
    if (n > cap - 1) n = cap - 1;
    if (n > EYE_LOG_MAX) n = EYE_LOG_MAX;
    // Cut after the length cap, so a space the cap leaves at the end goes too.
    while (n > 0 && cut(in[n - 1])) n--;
    for (size_t i = 0; i < n; i++) {
        const unsigned char c = (unsigned char)in[i];
        out[i] = c >= 0x20 && c <= 0x7e ? (char)c : '?';
    }
    out[n] = 0;
    return n;
}
