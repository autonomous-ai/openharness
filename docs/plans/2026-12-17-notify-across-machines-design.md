# Every dial of the account rings when an agent on any of its computers asks (#5597)

Status: approved by the leader and passed by the PO (2026-12-17), with the PO's three notes built in. The PM chose X2 for the transport (issue comment 7794537617): the core gains exactly three
`DEVICES_REQUESTS` entries and no logic. Everything else here adds no line to the daemon core.

## Intent

Ken's dial is plugged into one computer of the account (A). An agent on another computer of the same account (B), a
leader in a team tab, asked Ken to decide things several times on 2026-12-17, and nothing rang. On B,
`harness device notify` answers `no dial` (`cli/src/cable/notices.ts:282`), and B's agents never got the dial skill or
the Stop hook's second look, because those are set up only where a dial attached (`cli/src/cable/dialHomeSetup.ts:518-528`).

**Goal (Ken, 2026-12-17, the acceptance test):** a person who plugs in a dial, or already has one, gets the notices of
every agent on every computer of the account, with nothing done by hand on any other computer.

Ken's decisions (issue, 03:45Z and 03:55Z):
1. An agent on B runs `harness device notify`: every dial plugged into any computer of the same account rings, B's own
   included.
2. B's card goes out the way a Harness pane's question from B does today, and every dial host shows it as another
   machine's question (`cli/src/services/devices.ts:2364`, counted `remote`).
3. Answered on one dial, it closes on every other.
4. Same account only: a dial of another account never rings, even while that account shares a tab with this one.
5. No dial anywhere: `notify` answers `no dial` as today and stores nothing.
6. The card names its computer.
7. The dial skill, Claude Code's and Codex's `harness-device` plugin and the second look set themselves up on every
   computer of the account while any linked computer has a dial, existing installs included (this account's Mac Studio,
   `installed: false` today, fixes itself on its first pass after the update). A person's `disable` stays.

The PM's notes: one path (a remote notice goes through the same limits, tiers and `dial_*` counts as a local one, no
second queue); bounded, and a failure says so by name, never `shown`; nothing in the daemon core.

The leader's conditions (2026-12-17): the backend enforces the same user on every new delivery and on the dial flag;
frames bounded and rate-limited; B's text sealed end to end (the backend sees no content); everything from another
machine parsed and checked in the devices component; a bounded wait for a woken listener, with a named failure; the
devices process's memory on a dial-less computer measured before and after, in the PR; the backend ships first, and an
old backend leaves `notify` answering `no dial` at once.

## Non-goals and anti-goals

- No new setting. No change to Needs you's rule for ordinary turn ends (`devices.ts:2216-2233`).
- No Reply to an agent on a computer the dial host cannot reach: the card says so, it never pretends.
- Anti-goal: a computer whose account has no dial pays nothing new (no process, no socket, no timer).
- Anti-goal: a card that rings twice for one notice, on one dial or across dials (#5599's burst is the warning).
- Anti-goal: a backend that can read a notice, or route one to another account.

## Constraints

- **The core** (`cli/AGENTS.md`, "Protect the core", rule 7): no rule, list, record or mechanism for one component. The
  leader rejected a new `CoreApi` call and a new wake reason (A), and the devices always running (B).
- **The devices process runs on demand**, only once there is a device (`cli/src/core/devicesWake.ts`), ~72 MiB at idle.
- **The lane's crypto**: a frame B seals for machine M opens only at M's node (the gateway's `E2eeManager`); a dial
  host's devices lane holds the reverse session and cannot open it (`cli/src/device/deviceLink.ts:1004-1066`). This is
  why §4 needs the PM.
- **An open `harness-cli` device socket means "a dial is attached" today only by convention**: the daemon opens it only
  then (`cli/src/cable/cableHost.ts:547-551`). B opening one without a dial must say so.
- **Order**: #5598 (Builder09) touches the fleet's send path (`deviceFleet.ts`, `fleetRouter.ts`): it lands first.

## Approaches

- **A. A core door** (a `CoreApi` call to send the card on B's stream, a devices wake reason in the core): rejected,
  rule 7.
- **B. The devices always running on every computer:** rejected, +~72 MiB idle on every computer.
- **C. Zero core lines** (the leader's lead): the wake, the dial flag, the setup and the backend's part need no core
  line, and are specified below. The card's transport cannot be sealed end to end without one (above). Two exceptions
  went to the PM: X1 (a lane operation that seals with B's group key and sends up B's stream: a new member of the
  core's account API and a gateway operation) and X2 (three `DEVICES_REQUESTS` entries, the card sent to each linked
  machine as a fleet request sealed for that machine, as fleet requests are today). **The PM chose X2**: it is the way
  the core rules already give a component (rule 3), one way to send to the account, and no core logic.

## Design

### 1. The account's dial, as every computer of it knows it (backend first)

- **Hello.** The daemon's `device_hello` (`cli/src/device/deviceLink.ts:736-742`) gains `dials: <n>`, the number of
  greeted cable dials on this computer (`CableFleet`, `cableFleet.ts:183`), and sends a fresh `device_hello` when that
  number changes. A socket opened for the lane alone says `dials: 0`.
- **Backend.** `deviceWs` keeps `dials` per socket (parsed as an integer 0-16; anything else counts as absent). A
  `harness-cli` socket whose hello has no `dials` field (an older CLI) counts as one dial, as today's convention reads.
  A machine has a dial when a `harness-cli` device socket of its owner, on that machine's computer
  (`Machine.computerId`, normalized), says `dials > 0` now. Kept in a key of its own beside the presence key
  (`device:{deviceId}:dials`, the same 45 s TTL, refreshed on the same 15 s tick), never in the presence key's value,
  which the compare-and-delete reads as the connection's token (`bus.ts:749-780`). A user's sockets may sit on several
  replicas: the flag is read from the keys at each read. A socket that closes (or whose ping times out) deletes its key
  and pushes (below); a replica that dies leaves the flag stale until its key expires, at most 45 s, with no sweep
  (builder's call: a dial host lost with its replica is rare, and 45 s of a stale flag costs a post that is not
  taken).
- **A send-only lane** (builder's call, from the builder check): a dial-less computer's lane (§4) opens
  `/api/device-ws?...&lane=send`. Such a socket creates no `DeviceBinding` row and counts against no device ceiling,
  sets no presence and no `dials` key, counts no device day, restores no machine (`DeviceService.ts:94-125`,
  `deviceWs.ts:485-497, 744-770`). It attaches to a machine of its owner when it first sends it a frame, holding at
  most 16, as a commander that is **not** `commanderEligible` for broadcast up-frames (it gets only `*_result` frames
  that carry its `targetConnId`) and is **not** counted in the node's commander count, so no node runs its recap for it and no computer receives another's
  card stream (without this, K computers would hold K² streams). Its down frames route as a commander's do
  (`deviceWs.ts:1212-1223`). Same user only: `machineForUser` (`DeviceService.ts`).
  After the reviews: it sends only its hello, ping, `e2e_hello` and sealed `notice_post`/`notice_answer`/`notice_close`
  (anything else, voice included, is refused `SEND_ONLY_LANE`); it attaches to a machine of its owner only when it sends
  that machine a frame, holding at most 16 (the one used longest ago is let go). It never reads its owner's whole list:
  a machine it sends to is read alone, by its id, owner and environment, and its live list (`machines_status`) is the
  16 of its owner's machines seen last (`Machine.lastSeenAt`), as a dial host's daemon is up; a held machine that leaves
  that list is let go and read again by its next frame. One user holds at most the device
  limit of lanes in one backend process (429 past it); it cannot select a machine. A revoke of its computer (the device
  id built from the token's user and `computer=`) closes it and marks `device:{deviceId}:revoked` (kept 24 h at most,
  marked before the device row is deleted, so a pairing again that lands during the revoke clears it), which refuses
  that computer new lanes (403) until it pairs again, when the mark is deleted. A mark Redis cannot read is no answer:
  a new lane is refused as a dependency down (503) and an open one is closed, so its CLI dials again.
- **`GET /api/machines`** (`MachineService.toOwner`) gains `dial: boolean` on the owner's own rows only; shared
  machines (`sharedMachines`) never carry it. `machines_status` (the device socket's live list) carries the same flag.
- **No push** (the leader, Q1 and Q5): nothing new is sent to the account's computers when a dial comes or goes.
  The flag is read where it is needed: in the list the dial hosts' lanes already watch live (`machines_status`), and
  in `machines.json` at a devices process's start.
- **Same user.** Every count, flag and push is keyed by the authenticated socket's `userId`; no team or shared machine
  is counted.

### 2. Waking B's devices without the core

- **The dial host wakes B** (the leader, Q1 (c)). A's devices send each linked machine of the account a
  `notice_post` of kind `sync` (the first of the PM's three entries; no fourth) when a dial attaches on A, and when a
  linked machine comes online on A's live list (`machines_status`). A dial back on A is told at once, at most three syncs
  a minute a machine however sent; a coming online, at most one a minute. What is past either goes once a minute has
  passed since the last. The sync is A's own word that it has a dial, so B takes it with no list read, as it takes
  A's answer to a post that it has none. The sync names the card ids A holds from that machine (none at a fresh attach).
  B's core starts B's devices on demand to route it (`core/serviceLinks.ts:119`, up to 20 s), and B's handler answers
  **ok**: B's open cards that A does not hold, as a `restored` post (no ring), and the ids A holds that B no longer
  holds, which A closes with no ring. So the wake is a
  request B answers, never a refusal; a dial host restarted by an update, or a dial plugged in later, gets B's open cards
  the same way. A machine offline at the attach is synced when it comes online, and one whose cards closed as it was out
  of reach for a minute, when it is next heard from. A dial-less account sends and reads
  nothing new: no watch, no push, no read at start.
- **`notify` with no listener** reads `machines.json` (a regular file, at most 1 MiB, its owner rows only). When another
  machine shows `dial: true`, it sends the same devices request, then waits for the listener up to 5 s, and posts as
  today. Past 5 s it answers `no dial` and says on stderr `harness device notify: devices did not start in 5 s`. With
  no such machine it answers `no dial` at once, as today.
- **Once up**, the devices process stays up, as every on-demand process does once asked for (the master keeps it). Its
  memory on a dial-less computer is measured before and after (RSS and physical footprint, idle, 10 minutes) for the PR.

### 3. Setup on every computer of the account

- **"The account has a dial" means, everywhere in this design** (the wake, the setup, `connected()`, the second look):
  another machine of this computer's machine list shows `dial: true` **and** has a pinned key here (linked; Ken's
  "any linked computer"). A dial host this computer cannot seal for never counts: `notify` would only ever answer
  `no dial` to it.
- **The devices know the account's dial** from the machine list: at their start (`machines.json`, as their copy reads
  it today, `devices.ts:555`) and live from `machines_status` while their lane is online (§4).
- **The skill, the plugin and the second look** (`dialSetup.ts`, `dialHomeSetup.ts`, `dialPluginSetup.ts`,
  `dialCodexPluginSetup.ts`): their "wanted" reads true when a dial attached here once (`dial-setup.json` `dial: true`,
  as today) **or** another machine of the account showed a dial, recorded as `accountDial: true` in the same file, so a
  later pass with the list unreachable keeps it. Claude Code and Codex alike. A person's
  `harness device <engine> disable` (`dial-skill.json` `removed`) stays as today.
- **Built:** a Claude Code or Codex plugin pass asked while one runs runs once more after it, and its askers get that run's result, so a dial elsewhere seen during the start's pass is not lost.
- **Existing installs**: the dial host's sync wakes B's devices once B's updated daemon comes online, and the
  devices' setup runs its pass at start (`dialSetup.ts`), so this account's Mac Studio sets itself up with nothing done
  by hand. The PR names the pass and the time from the dial's hello on A to `installed: true, enabled: true` on B.
- **When no dial is left anywhere** (the leader, 2026-12-17): the setup stays, as a local dial's does today
  (nothing ever resets `dial: true`, `dialHomeSetup.ts:518-528`). `notify` then answers `no dial`, and the second look
  says no, so it rings nothing and costs nothing. Removing and reinstalling the plugin on every unplug would churn every
  computer's Claude Code and Codex homes, and a running Codex session fails every hook once its folder is replaced.
- **The second look** (`devices.ts:2786`, `askedYes`): "a dial attached" reads true while a local dial is attached or a
  dial host took one of this computer's cards' posts in the last minute or the machine list shows another machine's
  dial now; otherwise `no_dial` as today. The reminder's `attached` reads the same.

### 4. The card between computers (X2)

- **B is the card's home.** `harness device notify` on B goes to B's devices as today: B's `Notices` keeps the card, its
  id, its limits (`NOTICE_OPEN_MAX`, `NOTICES_PENDING_MAX`, `NoticeLimits`), its `--list`, `--done` and counts. B's
  `connected()` reads true while a local dial is attached or the machine list shows another machine's dial.
- **The core's part, all of it.** `DEVICES_REQUESTS` (`cli/src/core/api.ts:1474`) gains `'notice_post'`,
  `'notice_answer'`, `'notice_close'`, and `core/api.spec.ts` follows the list. Nothing else under `cli/src/core/`;
  no new file in `architecture.coreFiles.txt`. The gateway's encrypted down set (`lib/e2ee/applicationFrames.ts`, not a
  core file) gains the same three, so they never travel in clear. The PR carries a core review that checks exactly this,
  and `npm run test:core`. If that review reads the entries as a feature record in the core, the work stops and goes
  back to the PM (`docs/design/2026-11-12-core-audit.md` only shrinks).
- **Fail closed.** Each `notice_*` handler in the devices accepts a frame only from a remote asker of the same account
  (`asker.accountOwner === true`) whose machine (`asker.machine.machineId`) is in this computer's machine list and has
  a pinned key (`MachinePeerStore`). A local asker, a guest, another account, an unlisted or unpinned machine: refused
  (`NOT_ALLOWED`), logged once a kind (`[device] notice · refused · <kind>`). The sender's role `device` never counts as
  the owner.
- **Out.** While the account has a dial elsewhere, B's devices hold the send-only lane (§1) and start the sealed session
  with each linked dial host at once (`deviceLink.ts:331-365`, up to 15 s cold), so a notice does not pay the handshake.
  For each machine of the account with `dial: true` and a pinned key (linked), B
  sends `notice_post` (card id, kind, line, whole text, agent's name, engine, B's machine id, whether it may sound),
  sealed for that machine's node, one post a machine a card, at most 16 machines (the fleet's list bound), never
  retried. A machine with no pinned key is skipped, never sent to: it would get plain text (`deviceLink.ts:340`); a test
  covers the skip.
- **Built:** the lane's refusal of a request (`UNSUPPORTED`, `NOT_LINKED`, a timeout) is an answer, read by its code (`fleet.ts` `laneAsk`), never the fleet failing.
- **Result.** `notify` prints `shown <id>` when the local dial or at least one dial host took it within 3 s; `limited`
  when B's limits refused it; `no dial` when none took it, with stderr naming each machine that did not answer
  (`harness device notify: <machine name> did not answer`). Never `shown` for a card no dial took. A host that takes
  it after B answered `no dial` is sent `notice_close` at once (B stored nothing); a host that takes it late while
  another took it in time keeps it.
- **Posted again, never rung again** (builder's call): B posts its open cards once more, marked `restored` (no ring,
  deduped by id), to a machine that newly shows `dial: true` or whose sealed session with B started again (its daemon
  restarted). So a dial plugged in later, or a host restarted by an update, holds B's open cards. Bounded by B's 40
  cards, one post a card a machine a change. A host keeps remote cards in memory only.
- **On each dial host.** Its devices check the sender (the same account, a linked machine of the list, `asker.machine`),
  then parse and bound every field (the line 239 bytes, the whole text 956 bytes, the id `^[0-9a-f]{8}$`, the machine's
  name from its own list, never the frame), and show it as another machine's question, deduped by card id: one ring a
  card, a repeat or a replay only refreshes it. The card's name is `<agent> · <B's machine name>`.
- **Which agent it hangs on** (builder's call): a Harness pane agent of B is already a fleet agent on the host
  (`devices.ts:2364`), so its card hangs on that agent and follows the local rule: one question an agent on the dial,
  a notice waiting behind that agent's open pane question (`notices.ts:28-30`). An agent outside a pane on B gets a row
  of its own, keyed by B's machine id and its session, named as above. A tap on either shows `On <B's machine name>`
  and opens nothing (the host cannot open B's app). The card offers Reply and ✕; no Clarify (it needs the agent's own
  app, on B). At most 40 remote
  cards a sending machine, a burst of 5 posts, refilled 1 a second, a sending machine; past either, `limited`. Counted as today's remote wait
  (`dial_ring_wait_remote`), with no content.
- **Built:** the host asks its dials the card as the question `shown:<row>`, its row `r` and 8 hex, which they only show.
- **Built:** a tap toasts `On {name}` (`on_machine`), rather than showing it on the card.
- **Answer and close.** A Reply or a ✕ on a dial host goes back to B as `notice_answer` (card id, `reply` with its
  words or `close`), sealed for B. B delivers a Reply as a local one does (`ReplySends`) and answers its outcome (`sent`,
  `held` for a busy agent, `not sent`), which the host shows as a local Reply's; then B closes the card and sends
  `notice_close` to every machine it posted to. `--done`, the card's 24 h and B's other closes send the same close.
  A dial host that loses B (its lane to B down for 60 s) closes B's cards with no ring.
- **B's own dial** rings by the local path as today; B dedupes its own card by id against a host's echo.

### 5. Old and new together

- **Order**: backend first (§1), then the CLI.
- **Two PRs** (the leader, Q7): Part A, the backend, merges and deploys first, on Ken's word through the PM. Part B,
  the CLI, works against the old backend as `no dial`.
- **An old backend**: no `dial` flag, no `dials` read, no `lane=send`. A dial host's sync still wakes B over the
  commander it already holds, and is A's word that it has a dial, so B holds its lane and posts to A until B next reads
  its list, whose rows say no dial; then `notify` answers `no dial` at once. No hang, no retry loop.
- **An old CLI on a dial host**: it does not know `notice_post` (its core answers `UNSUPPORTED`). B counts that machine
  as not taken and names it; it never waits past 3 s.
- **An old CLI on B**: unchanged; its notices stay local.

## Measures

The existing `dial_notice_<result>` counts on B cover a remote notice (its result); each dial host counts it as a remote
wait (`dial_ring_wait_remote`, `_cleared_5s`). No new name, no content, no machine id.

## Evidence the PR carries

- Red then green at each layer: the backend's `dials` and `dial` flag and its same-user scope; the dial host's sync waking B and answered ok; the
  setup's `accountDial`; B's notify reaching a host's dial and its answer coming back; dedupe by card id.
- An e2e on Linux (Podman) with two daemons on one fake account and a fake dial on one: notify on the other rings it,
  Reply comes back, `--done` closes it, and the dial-less daemon's `harness device claude status` and the Codex one read
  `installed: true, enabled: true` with nothing done by hand.
- The memory of the devices process on a dial-less computer, before and after, and the backend's `/api/machines` reads
  per computer per hour, before and after, at idle and at a dial's plug and unplug (the PO: a dial-less account pays
  nothing).
- The close after 60 s: B's lane drops (B sleeps), the host closes B's cards with no ring, B comes back and posts them
  again `restored`, and they show with no second ring (the PO).
- On the real pair, linked the account's normal way: the PR names how B got its pin for the dial host. A pin that only a
  manual `harness link connect` gives is fixed in this item too (the PO).
- The core review of the three entries, and `npm run test:core`.
- One real check with Ken's round dial, from the Mac Studio, at his "ready".
- The local checks receipt.

## Left to the builder

The exact frame fields; the e2e's fake account wiring. The send path is planned on
today's `main` and rebased onto #5598 when it lands.

## The leader's answers to the plan's questions (2026-12-17)

- **Q1**: the wake is the dial host's `sync` (§2): a request B answers ok, on one of the three entries. If it needed a
  fourth entry, the work stops and goes back to the leader.
- **Q2**: restored posts skip the per-second rate. They are still bounded by the 40 cards and deduped by id.
- **Q3**: no dial took the card and a host answered `limited` (its 40 cards or its rate): `notify` prints `limited`, as
  a local limit does, and the card is withdrawn.
- **Changed after the final review (leader, 2026-12-18):** the rate is a burst of 5, refilled 1 a second, so two agents notifying in one second both ring.
- **Q4**: before the release, a throwaway backend with a test account, and a read-only look at the Mac Studio's trust.
  After both releases, the real check from the Mac Studio, at Ken's "ready".
- **Q5**: moot, as there is no push.
- **Q6**: a woken devices process skips the 5-minute `/api/machines` read while no dial is attached on its computer
  (the lane carries the list live), and reads `machines.json` at its start.
- **Q7**: two PRs, the backend first (§5).
- **Q8**: a card whose agent left closes on the hosts as it leaves B's dial, and is posted again `restored` when the
  agent is found.
  Built: found again under its agent's own id or a new one, alike.
