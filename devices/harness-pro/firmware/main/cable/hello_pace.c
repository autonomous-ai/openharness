#include "hello_pace.h"

bool hello_pace_due(hello_pace_t *p, int64_t now_us, bool host, bool session)
{
    if (host && !p->host) {
        p->burst = true;
        p->arrived_us = now_us;
    }
    p->host = host;
    if (session || now_us - p->arrived_us > (int64_t)HELLO_BURST_FOR_MS * 1000) p->burst = false;
    // Chosen at the check, not when the last hello went out: a session that just ended greets 2 s after the last
    // hello, not 15 s.
    int64_t interval_ms = p->burst ? HELLO_BURST_MS : session ? HELLO_SESSION_MS : HELLO_ALONE_MS;
    if (p->sent && now_us - p->last_us < interval_ms * 1000) return false;
    p->sent = true;
    p->last_us = now_us;
    return true;
}
