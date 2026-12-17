// WTSINFOEX_LEVEL1_W.SessionFlags read as Microsoft documents it (#5553), so a
// reading the wrong way round fails here: a Harness Pro's glass would go dark
// at every unlock. The values are written out from the documentation, not
// taken from wtsapi32.h, whose names the reading itself uses.
// https://learn.microsoft.com/windows/win32/api/wtsapi32/ns-wtsapi32-wtsinfoex_level1_w
#include "session_lock_flags.h"

#include <cstdio>
#include <optional>

namespace {

constexpr LONG kDocumentedLock = 0x0;
constexpr LONG kDocumentedUnlock = 0x1;
constexpr LONG kDocumentedUnknown = static_cast<LONG>(0xFFFFFFFF);

// The SDK's names agree with the documentation.
static_assert(WTS_SESSIONSTATE_LOCK == kDocumentedLock);
static_assert(WTS_SESSIONSTATE_UNLOCK == kDocumentedUnlock);
static_assert(static_cast<LONG>(WTS_SESSIONSTATE_UNKNOWN) ==
              kDocumentedUnknown);

int failures = 0;

void Expect(LONG flags, std::optional<bool> expected, const char* what) {
  const bool ok = SessionLockedFromFlags(flags) == expected;
  std::printf("%s: %s\n", ok ? "ok" : "FAILED", what);
  if (!ok) {
    failures++;
  }
}

}  // namespace

int main() {
  Expect(kDocumentedLock, true, "WTS_SESSIONSTATE_LOCK (0x0) is locked");
  Expect(kDocumentedUnlock, false,
         "WTS_SESSIONSTATE_UNLOCK (0x1) is unlocked");
  Expect(kDocumentedUnknown, std::nullopt,
         "WTS_SESSIONSTATE_UNKNOWN (0xFFFFFFFF) is not known");
  Expect(2, std::nullopt, "any other value is not known");
  std::fflush(stdout);
  return failures == 0 ? 0 : 1;
}
