#pragma once
// When the hello task greets the daemon. Over a cable the daemon cannot see the Pro until it speaks, and it has no
// port-open event to wait on, so it greets on a cadence of its own: often while alone, slowly as a keepalive once a
// session is up, which also re-introduces it to a daemon that restarted inside the silence window. A host arriving on
// the USB port is the moment a daemon may be listening again, so a burst greets at once and every wake for a short
// while, until a welcome starts the session; a replug is then live again in under 1 s instead of up to 2 s.
#include <stdbool.h>
#include <stdint.h>

#define HELLO_ALONE_MS     2000    // no session: the daemon cannot see the dial until it speaks
#define HELLO_SESSION_MS   15000   // session up: a keepalive, and a re-introduction to a restarted daemon
#define HELLO_BURST_MS     250     // after a host arrival, with no session: every wake of the hello task
#define HELLO_BURST_FOR_MS 3000    // ... for this long after the arrival (inclusive)

typedef struct { bool sent, host, burst; int64_t last_us, arrived_us; } hello_pace_t;   // zeroed = boot

// True when a hello is due now; records it as sent. `host` is the USB host presence as the caller reads it, `session`
// whether a welcome has started a session.
bool hello_pace_due(hello_pace_t *p, int64_t now_us, bool host, bool session);
