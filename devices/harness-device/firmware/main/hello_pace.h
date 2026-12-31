#pragma once

#include <stdbool.h>
#include <stdint.h>

// Over a cable there is no connection to lose: the daemon quitting looks exactly like the daemon having
// nothing to say. Both are silence. So the daemon pings on a fixed cadence for as long as it is alive,
// and the dial reads a gap as absence.
//
// The dial greets on a cadence of its own because it has no port-open event to wait on. The SLOW one is
// load-bearing rather than noise: if the daemon restarts inside the silence window, the dial never
// notices it left — the new instance's ping refreshes the same timer — so without a periodic greeting the
// dial would hold stale tiles forever, connected to a daemon that has never sent it a `welcome`.
//
// A host arriving is the one moment a daemon is likely to be listening, so the dial greets at once and
// keeps greeting fast for a while: a replug is live again in under a second, not at the next 2 s hello.
#define HELLO_ALONE_MS     2000    // no session: the daemon cannot see the dial until it speaks
#define HELLO_SESSION_MS   15000   // session up: a keepalive, and a re-introduction to a restarted daemon
#define HELLO_BURST_MS     250     // after a host arrival, with no session: every wake of the hello task
#define HELLO_BURST_FOR_MS 3000    // ... for this long after the arrival (inclusive)

typedef struct { bool sent, host, burst; unsigned says; int64_t last_us, arrived_us; } hello_pace_t;   // zeroed = boot

// Whether a hello is due now; when it is, the call counts it as sent. host is the USB host as read now,
// session whether a daemon has welcomed the dial. says is what the hello would say that can change while the cable stays
// (ui_chief_may_name, ui_custom_pets): a change is said at once, and once.
bool hello_pace_due(hello_pace_t *p, int64_t now_us, bool host, bool session, unsigned says);
