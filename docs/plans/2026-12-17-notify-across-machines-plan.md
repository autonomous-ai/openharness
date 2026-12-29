# Every dial of the account rings when an agent on any of its computers asks (#5597) Implementation Plan

> **For agentic workers:** run this plan with docs/joining/phases.md phase 3. Steps use checkbox (`- [ ]`) syntax for
> tracking.

**Goal:** `harness device notify` on any computer of an account rings every dial plugged into any linked computer of
that account. An answer on one dial closes the card on all of them. The dial skill, both `harness-device` plugins and
the second look set themselves up on every computer of the account, with nothing done by hand.

**Architecture:**
- **Part A, the backend (its own PR, ships first).**
  - Each daemon's device hello says how many dials are attached. The backend keeps that count in Redis beside the
    device's presence.
  - The owner's rows of `GET /api/machines` and of `machines_status` gain `dial`. No push when a dial comes or goes.
  - The backend takes a send-only device socket (`lane=send`). It creates no device binding, sets no presence and
    starts no recap.
- **Part B, the CLI (second PR).**
  - A dial host's devices send each linked machine of the account a `notice_post` of kind `sync` when a dial attaches
    and when that machine comes online on the live list, at most once a minute a machine. The request wakes the other
    computer's on-demand devices through the core's existing routing. The answer carries that computer's open cards
    (restored, no ring) and the ids it no longer holds.
  - There, while the list shows a linked dial host, the devices hold the send-only lane and post each notice card,
    sealed for each dial host, as `notice_post`. This is one of the three new `DEVICES_REQUESTS` entries (the PM's
    X2).
  - Each host shows the card as another machine's question and sends a Reply or a ✕ back as `notice_answer`. Closes
    travel as `notice_close`.
  - Setup treats "the account has a dial" as it treats a local dial.

**Tech Stack:** TypeScript, vitest (fake timers), ws, Redis (ioredis) and Prisma/Mongo on the backend, the CLI e2e
harness (`FakeBackend`, `FakeDial`, `startFleet`).

**Spec:** `docs/plans/2026-12-17-notify-across-machines-design.md` (approved; the PM chose X2; the PO's three notes are
built in; the leader's answers to this plan's eight questions are its last section). The plan is written on `main` at
`be0efb215b`. Tasks 5, 6, 14 and 15 touch the fleet's lane or its users. They rebase onto #5598, which changes
`deviceFleet.ts` and `fleetRouter.ts` and lands first. No task edits those two files.

## The wake needs no core line (checked against the code)

The leader's Q1 answer asked for this check. A dial host A sends B a sealed `notice_post` of kind `sync`:
1. B's gateway opens it. A's lane seals under A's machine identity (`gateway/lane.ts`, `core.account.lane`), which B
   pinned from the account's key log as role `web`, kind `machine`. So B's core stamps the asker
   `{ local: false, owner: true, accountOwner: true, machine: { machineId: A } }` (`gateway.ts:216-224`,
   `backendSocket.ts:404-414`). A device's session (role `device`) gets `owner: false, accountOwner: false`
   (`backendSocket.devices.spec.ts:33-39`), and the handlers refuse it.
2. `backendSocket.ts:1122` hands it to `serviceRouter`, and the service links own `notice_post` for `devices`
   (`core/main.ts:1616`, `DEVICES_REQUESTS`).
3. `devices` is in `onDemand` (`core/main.ts:1722`, `DEVICES_ON_DEMAND`). A devices process never seen is asked for
   (`want`) and the request is held until it connects, up to `ON_DEMAND_START_MS` = 20 s (`serviceLinks.ts:211-227`).
   Once up, the master keeps it running.

So the wake is the three entries and nothing more. `backendSocket.devices.spec.ts` already proves the routing for
every `DEVICES_REQUESTS` type, sealed only, from afar. No fourth entry, no other core line.

## How B gets its pin for a dial host (the PO's note 1): automatic, no new task

Two computers signed in to the same account pin each other with nothing done by hand, through the account's device key
log:
1. Each signed-in computer registers its machine key in the log (`cli/src/lib/e2ee/deviceLogSyncer.ts:276`
   `register()`).
2. Every other computer reads and verifies the log. A log that was rewritten freezes and adds nothing. A new key is
   announced as "New device".
3. Each computer adopts the keys it read:
   - `gateway/start.ts:385` calls `adopt: (members) => syncer.adoptFromLog(members)`;
   - that leads to `GroupSyncer.adoptFromLog` (`lib/e2ee/groupSyncer.ts:185`), then `apply()`;
   - `apply()` calls `peers.pin(m.machineId, m.pub, m.label, m.at)` for each other machine (`groupSyncer.ts:402-406`);
   - it also calls `deps.trust(...)`, which writes `paired.json` with role `web` and kind `machine`. So the host's
     gateway opens B's sealed frames as `accountOwner: true` with `asker.machine.machineId = B`.
4. `docs/cli.md:418` says the same to people: "the others trust it with no password".

`group_sync` spreads the rosters. `harness link connect` is only the manual, older path.

No pin is made in these cases, and "linked" excludes each of them:
- a frozen log;
- a key suspended after a fork;
- a key the person blocked or unpaired here;
- a machine marked gone (`markGone` unpins it, `machinePeers.ts:105-113`);
- another account's shared machine, pinned `shared: true`.

The PR evidence (Verification, end to end, check 3) names this path for the real pair.

## Global Constraints

**The core and its files**
- The core gains exactly three `DEVICES_REQUESTS` entries: `'notice_post'`, `'notice_answer'` and `'notice_close'`
  (`cli/src/core/api.ts:1474-1476`). `core/api.spec.ts` gains one assertion that lists them. Nothing else changes
  under `cli/src/core/`, and `cli/src/architecture.coreFiles.txt` gains no line.
- No line changes in the other core files this plan meets: `backendSocket.ts`, `core/main.ts`,
  `core/serviceLinks.ts`, `harnessd/services.ts`, `hookServer.ts`.
- The PR carries a core review of the three entries and `npm run test:core`. If that review reads the entries as a
  feature record in the core, the work stops and goes back to the PM (spec §4).

**Security**
- Fail closed. A `notice_*` frame is accepted only from a remote asker of the same account
  (`asker.accountOwner === true`, not `local`, no `guest`) whose `asker.machine.machineId` is an owner row of the
  devices' machine list, is linked, and is not this computer. `owner` alone never counts (a verified share or a
  device). Every refusal answers `NOT_ALLOWED` and logs `[device] notice · refused · <kind>` once for each kind.
- An unpinned machine is skipped and never sent anything: it would get plain text (`deviceLink.ts:340`).
- The three types join `MACHINE_REQUESTS` in `cli/src/lib/e2ee/applicationFrames.ts`, so the requests and their
  `_result` answers are sealed and addressed to one connection. The backend sees the outer type only.
  `lib/e2ee/core.ts` (the pinned crypto core) is not edited.
- Everything from another machine, a request or an answer, is parsed and bounded in `cli/src/cable/noticeFrames.ts`
  before any other code reads it. A field past its bound refuses the frame; it is never cut.

**Bounds**
- One post for each host and card, at most 16 hosts, never retried. Restored posts skip the per-second rate; they are
  bounded by 40 cards and deduped by id (Q2).
- A sync at most once a minute for each machine, at most 16 machines.
- Named, bounded waits: the take window is 3 s, the woken listener gets 5 s, a post's late take is heard for 15 s (the
  lane's own bound), and a sync's answer is waited for 25 s (B's on-demand start of 20 s, plus margin).

**Backend**
- Every read and flag is keyed by the authenticated socket's `userId`. Team rows and shared rows never count.
- No push when a dial comes or goes (Q1, Q5).

**Cost of an account with no dial**
- It pays nothing: no process, no socket, no timer, no read.
- A woken devices process with no dial attached on its computer reads `/api/machines` neither at its start nor every
  5 minutes (Q6). It reads `machines.json` at its start, then the list comes live on its lane. It reads the list once,
  bounded to once in 45 s, only when the list is shown stale (a sync or a host's answer that contradicts it).

**Old and new together (Q7)**
- Part B against an old backend (no `dial` flag, no `dials`, no `lane=send`): `notify` answers `no dial` at once. No
  hang, no retry loop. B never opens `lane=send` there, because it never sees `dial: true`. Tests cover it (Tasks 15
  and 17).

**Logs, measures and copy**
- Log lines and errors carry names and kinds only: no card text, card id, agent, machine name or machine id.
- No new measure name.
- Copy follows the spec exactly:
  - `harness device notify: <machine name> did not answer`;
  - `harness device notify: devices did not start in 5 s`;
  - the tap toast `On {name}`.

**Code rules**
- 100% coverage under `cli/src/services` and `cli/src/core`.
- Tests never touch the real machine: temporary `HOME` and data folders, fake dependencies.
- `dial-setup.json` gains `accountDial` through `writeSetup` (secureState). Remote cards live in memory only.
- Windows: the devices run inside the core's process (`services/inline.ts`) and always start, so the wake there is a
  request answered by a process already up. The rest is the same TypeScript.
- Run `npx tsx scripts/gen-core-specs.ts` in `cli/` before the gate. A changed list is committed with the task that
  changed it.

**Commits and GitHub**
- Every commit carries its builder's `Harness-Agent:` trailer.
- GitHub text is in English.

## Terms the tasks share

**Machines**
- **Dial host:** a machine of this account whose owner row says `dial: true`.
- **Linked:** a machine pinned in `MachinePeerStore` whose pin is not `shared`.
- **Account dial hosts:** the dial hosts other than this computer that are linked, at most 16, in list order
  (Task 4's `accountDialHosts`).
- **Linked machines:** every owner row other than this computer that is linked, at most 16, in list order (Task 4's
  `linkedMachines`). A dial host syncs these.
- **The account has a dial:** the account dial hosts are not empty.

**Cards**
- **B:** the card's home, the computer where `notify` ran.
- **Host:** a dial host that holds B's card.
- **Taken:** a host's `notice_post` answer names the card in `taken`, opened under that host's sealed session with B,
  within 3 s. A host with no dial attached answers `dial: false` and takes nothing.
- **Restored post:** `notice_post` cards with `restored: true`. They show and never ring.
- **Sync:** `notice_post` of kind `sync` from a dial host to a linked machine, naming the ids the host holds from it.
  Its answer is a restored post of the machine's open cards the host lacks, and the held ids that machine no longer
  holds (`gone`).

## Review Focus

These are the five failure modes most likely to bite a person. Each is pinned by a test in the task named.

1. **A dial host's lane reconnects before its old socket closes.** Expected: the old socket's close leaves the new
   socket's dial count in place, and the flag stays true. Pinned in Task 1 ("clears dials only for the socket that
   wrote them").
2. **A card closed on B while A's sync answer is on its way.** B's `notice_close` reaches A before the answer that still
   lists the card. Expected: A does not show the closed card. Pinned in Task 8 ("never shows a restored card closed
   since").
3. **A host takes the card after B already answered `no dial` at 3 s.** Expected:
   - that host is sent `notice_close` at once;
   - B stored nothing;
   - the notice counts as `no dial`.

   Pinned in Task 9 and Task 15.
4. **A's dial is unplugged, and B's list still says `dial: true`** (no push). Expected: A answers `dial: false`, B's
   `notify` answers `no dial` within 3 s, never `shown`, and B reads the list once and lets its lane go. Pinned in
   Task 14 and Task 15.
5. **A linked machine flaps online and offline**, or a dial is plugged and unplugged again and again. Expected: at most
   one sync a minute for each machine, and no ring. Pinned in Task 10.

Accepted limits:
- A backend replica that dies leaves the flag on for up to 45 s (spec §1). It costs a post that is not taken.
- A host that has lost B for less than 60 s keeps B's cards.
- A dial host learns of B's cards only through B's posts and its own syncs: a B that restarts without ever showing
  offline on A's live list keeps its cards on A as they were.

---

## Part A: the backend (ships first)

Part A is its own pull request: it merges and deploys before Part B's CLI release (Q7). Tasks 1-3 share
`backend/src/lib/deviceWs.ts`, so they run in order. No local gate maps backend paths (`local-checks.py --list`
answers `{}`). Each task runs its tests and `npm run typecheck` in `backend/`, because no CI job runs the backend
typecheck.

Code facts the spec cites differently: the `DeviceBinding` row, presence and the device day are made at upgrade and at
relay start, not at hello:
- `resolveOrCreateForComputer` is called at `deviceWs.ts:352-357`;
- presence starts in `startPresence` at `deviceWs.ts:490-500`.

So `lane=send` is read at upgrade (`deviceWs.ts:330-335`).

### Task 1: The dials a device socket says, kept beside its presence

**Effort:** xhigh (Redis keys across replicas, a reconnect race). **Depends on:** none.

**Files:**
- Modify: `backend/src/lib/bus.ts`, `backend/src/lib/deviceWs.ts`, `backend/src/services/DeviceService.ts`
- Test: `backend/src/lib/bus.test.ts`, `backend/src/lib/deviceHello.test.ts`, `backend/src/lib/devicePing.test.ts`

**Interfaces:**
- Produces (`bus.ts`):
  - `setDeviceDials(deviceId: string, connToken: string, dials: number, ttlSec = 45): Promise<void>`. It writes the
    key `device:${deviceId}:dials` with the value `${dials}:${connToken}`.
  - `clearDeviceDials(deviceId: string, connToken: string): Promise<void>`. It deletes the key only while the value's
    token is this connection's, in one Lua eval, as `clearDevicePresence` does (`bus.ts:770-780`).
  - `readDeviceDials(deviceIds: readonly string[]): Promise<Map<string, number>>`. It makes one `MGET`. A value it
    cannot parse, or Redis being down, reads as no entry.
- Produces (`DeviceService.ts`): `computerDeviceId(userId: string, env: 'prod' | 'stag', computerId: string): string`.
  This is the `cmp-…` id computed on line 100, exported and used there too.
- Produces (`deviceWs.ts`): nothing exported; `helloDials` is internal to the file.
  - An integer from 0 to 16 counts as given.
  - Anything else, or no field, counts as 1: an older CLI's open socket is a dial (spec §1).
- Only a `harness-cli` hello writes the key; other chips write none. The key is:
  - written when the count changes, so a stream of hellos costs one write for each change;
  - refreshed on the presence tick (`deviceWs.ts:497-500`, every 15 s);
  - cleared in `closeBoth` (`deviceWs.ts:878-939`) beside the presence clear, and on a ping timeout.

- [ ] **Step 1: Write the failing tests.**
  - `bus.test.ts`:
    - `it('keeps a socket\'s dials beside its presence, never in it')`. After `setDeviceDials('d1', 't1', 2)`:
      - `device:d1:dials` is `'2:t1'` with a TTL of 45;
      - `device:d1:conn` is untouched;
      - `readDeviceDials(['d1', 'd2'])` is `Map { d1 → 2 }`, read in one `MGET`.
    - `it('clears dials only for the socket that wrote them')`. Written by `t1`, then by `t2` (a reconnect):
      - `clearDeviceDials('d1', 't1')` leaves `'2:t2'`;
      - `clearDeviceDials('d1', 't2')` deletes it.
  - `deviceHello.test.ts`:
    - `it.each` over `[[0, 0], [3, 3], [16, 16], [17, 1], [-1, 1], [1.5, 1], ['2', 1], [null, 1], [undefined, 1]]`. The
      hello `{ ...NEW_CLI_HELLO.payload, dials }` calls `setDeviceDials(deviceId, token, expected)`. A hello with
      `chip: 'esp32'` writes none.
    - `it('writes the dials again only when they change')`. Hellos with 1, 1 and 2 make two writes.
  - `devicePing.test.ts`: `it('refreshes the dials with the presence, and clears them on close and on a ping
    timeout')`.
- [ ] **Step 2: Run them to see them fail.** `cd backend && npx vitest run src/lib/bus.test.ts
  src/lib/deviceHello.test.ts src/lib/devicePing.test.ts`. They fail because there is no such export.
- [ ] **Step 3: Add the three bus functions, `computerDeviceId` and `helloDials`, and the writes in `deviceWs.ts`.**
- [ ] **Step 4: Run them again, then `npm run typecheck` in `backend/`.** All pass.
- [ ] **Step 5: Commit.**

### Task 2: `dial` on the owner's machines, in `GET /api/machines` and `machines_status`

**Effort:** high. **Depends on:** Task 1.

**Files:**
- Modify: `backend/src/services/MachineService.ts` (`toOwner`, `listForUser`), `backend/src/lib/deviceWs.ts`
  (`machineRow`, `watchMachines`)
- Create: `backend/src/lib/deviceDial.test.ts`, using the fake `Socket` and `handleDeviceUpgrade` the way
  `deviceHello.test.ts:49-79` does
- Test: `backend/src/services/MachineService.list.test.ts`

**Interfaces:**
- `OwnerMachine` gains `dial: boolean`. It is true when this reads above 0:
  `readDeviceDials([computerDeviceId(row.userId, row.autonomousEnv, normalizeComputerId(row.computerId))])`.
  - The whole list is read in one `MGET` (at most 200 rows).
  - Rows of `sharedMachines` never carry `dial`.
- The full `machines_status` list (from `watchMachines`) carries `dial: boolean` on every row, from the same read. A
  single `node_status` row carries no `dial` field.
- Same user: each id is built from the row's own `userId`.
- Nothing is published when a dial count changes (Q1).

- [ ] **Step 1: Write the failing tests.**
  - `MachineService.list.test.ts`:
    - `it('says which of the owner\'s machines has a dial now')`. Row A's computer has dials 1 and row B's has 0, so
      A's `dial` is true and B's is false. The `sharedMachines` rows have no `dial` key.
    - `it('never counts another user\'s dial on the same computer')`. The key is written under user 2's device id for
      the same `computerId`: `dial` is false.
    - `it('reads every row\'s dials in one round trip')`. 200 rows make one `MGET`.
    - `it('reads no dial while Redis is down')`. Every row is false, and the list still answers 200.
  - `deviceDial.test.ts`:
    - `it('sends dial on every row of a full machines_status')`.
    - `it('sends no dial on a single node_status row')`.
    - `it('publishes nothing when a socket starts or stops saying a dial')`. No `machines_changed` on the bus.
- [ ] **Step 2: Run them to see them fail.** `cd backend && npx vitest run src/services/MachineService.list.test.ts
  src/lib/deviceDial.test.ts`.
- [ ] **Step 3: Add the read to `listForUser`/`toOwner` and to `watchMachines`' full list.**
- [ ] **Step 4: Run them again, then `npm run typecheck`.** All pass.
- [ ] **Step 5: Measure the request path** (for the PR body). Time `listForUser` over 1,000 calls with 50 rows on
  local Redis and Mongo, median of 5 runs, before and after. The only cost added is one `MGET`.
- [ ] **Step 6: Commit.**

### Task 3: The send-only lane (`lane=send`)

**Effort:** xhigh (security: which machines a socket reaches, and what it costs). **Depends on:** Task 2 (it shares
`deviceWs.ts`).

**Files:**
- Modify: `backend/src/lib/deviceWs.ts`, `backend/src/lib/registry.ts`, `backend/src/lib/hub.ts`
- Create: `backend/src/lib/deviceSendLane.test.ts`
- Test: `backend/src/lib/registry.test.ts`, `backend/src/lib/hub.test.ts`

**Interfaces:**
- `/api/device-ws?computer=…&lane=send` is read at upgrade. The token check is the same as today's. After it, the
  socket gets none of these:
  - no `resolveOrCreateForComputer` call, so no `DeviceBinding` row and no device ceiling (409/429);
  - no `setDevicePresence`, no `touchDeviceOnlineDay` and no dials key (its hello's `dials` is ignored);
  - no app seeding and no machine restore (`deviceWs.ts:485-497, 744-770`).
- Only the exact value `send` changes anything. Any other value reads as the ordinary socket of today.
- `ClientConn.sendOnly?: true` (`registry.ts`):
  - `clientCounts` skips it, so no node runs a recap for it;
  - `hub.ts` drops every frame not addressed to it, as it does for `guest` and `relayIsolated` (`hub.ts:84-86`);
  - a `targetConnId` frame still reaches it.
- It is attached to every machine `machinesForUser(userId)` lists (same user, no team rows, `DeviceService.ts:161-175`)
  as a commander. Its down frames route as a commander's do (`deviceWs.ts:1216-1225`).
- It still gets `machines_status`: the full list at connect, on `machines_watch` and on `machines_changed`, `dial`
  included.

- [ ] **Step 1: Write the failing tests** in `deviceSendLane.test.ts`, unless another file is named:
  - `it('creates no device binding, presence, dials or device day')`. The spies on `resolveOrCreateForComputer`,
    `setDevicePresence`, `setDeviceDials` and `touchDeviceOnlineDay` are not called.
  - `it('counts against no device ceiling')`. A send-only socket opens while the ceiling is reached.
  - `it('is attached to every machine of its owner and no other')`:
    - u1 owns m1 and m2, and u2 owns m3;
    - the registry holds the connection for m1 and m2 only;
    - a down frame tagged `machineId: 'm3'` reaches nothing.
  - `it('is not a commander any node counts')`. `clientCounts('m1').commander` is unchanged.
  - `it('hears only what is addressed to it')`:
    - an untargeted up-frame for m1 (a turn card) does not reach it;
    - a `notice_post_result` with its `targetConnId` does.
  - `it('still hears the machine list, with its dial flag')`.
  - `it('reads any other lane value as the ordinary socket')`.
  - `registry.test.ts` and `hub.test.ts`: the `sendOnly` filters.
- [ ] **Step 2: Run them to see them fail.** `cd backend && npx vitest run src/lib/deviceSendLane.test.ts
  src/lib/registry.test.ts src/lib/hub.test.ts`.
- [ ] **Step 3: Read `lane` at upgrade, add the send-only relay path, and add `sendOnly` to the registry and the
  hub.**
- [ ] **Step 4: Run them again, with the whole `src/lib/device*.test.ts`, then `npm run typecheck`.** All pass.
- [ ] **Step 5: Commit.**

---

## Part B: the CLI

Part B is the second pull request, released after Part A is deployed. It works against the old backend as `no dial`.

**Parallel:** Tasks 4, 5, 7, 11 and 12 share no file and can start at once. After them:
- Task 6 runs once Tasks 4 and 5 are done.
- Tasks 8, 9 and 10 run side by side once Task 7 (and, for 9 and 10, Task 4) is done.
- Task 16 runs any time after Task 4.
- Tasks 13, 14 and 15 share `services/devices.ts`, so they run in order.

### Task 4: The machine list's `dial` and its online edge, and who the account's machines are

**Effort:** high. **Depends on:** none.

**Files:**
- Modify: `cli/src/device/machineList.ts`
- Create: `cli/src/lib/accountDial.ts`
- Test: `cli/src/device/machineList.spec.ts`, `cli/src/lib/accountDial.spec.ts`

**Interfaces:**
- `ListedMachine = FleetMachine & { local: boolean; dial?: true }`.
  - It is set from a REST row's `dial === true`. Only owner rows are read; shared rows never enter the list.
  - It is kept in `machines.json`.
- `applyLive(rows: Array<{ machineId?: unknown; online?: unknown; dial?: unknown }>)`:
  - a row with a boolean `dial` sets or clears it;
  - a row without one (a `node_status` row) leaves it as it was.

  `deviceFleet.ts:465` passes the rows as they come, with no change there.
- `MachineListCache.onDial(listener: () => void): () => void`: told once each time the set of rows with `dial` changes,
  by a read or by a live row.
- `MachineListCache.onOnline(listener: (machineId: string) => void): () => void`: told when a row goes from any state
  but `ready` to `ready` by a live row. A read never tells it.
- `lib/accountDial.ts`:
  - `export const ACCOUNT_MACHINES_MAX = 16`
  - `export interface AccountMachine { machineId: string; name: string }`
  - `linkedMachines(rows: readonly ListedMachine[], linked: (machineId: string) => boolean): AccountMachine[]`: rows
    that are not `local` and are linked, in list order, the first 16.
  - `accountDialHosts(rows, linked): AccountMachine[]`: the same, with `dial` only.
  - `linkedIn(peers: Pick<MachinePeerStore, 'get'>): (machineId: string) => boolean`: a pin that is not `shared`.
  - `readAccountDialHosts(dataDir: string, linked = linkedIn(new MachinePeerStore())): AccountMachine[]`:
    - reads `machines.json` only as a regular file of at most 1 MiB, with `lstat` first;
    - a link, a folder, a bigger file or one that does not parse reads as none.
  - No zod: `notify`'s process loads this file.

- [ ] **Step 1: Write the failing tests.**
  - `machineList.spec.ts`:
    - `it('keeps dial from the owner\'s rows and writes it to machines.json')`.
    - `it('takes dial from a full live list and leaves it on a row that says nothing of it')`.
    - `it('tells a change of the dial set once')`. The same live list twice tells it once.
    - `it('tells a machine that comes online on the live list, once')`. `offline → ready` tells it; `ready → ready`
      and a REST read do not.
    - `it('reads rows with no dial, from an old backend, as no dial')`.
  - `accountDial.spec.ts`, with `MachinePeerStore` under a temporary `HOME`:
    - `it('names the other linked machines, and those with a dial, sixteen at most')`.
    - `it('never names this computer')`.
    - `it('never names an unpinned, shared or gone machine')`. Cases: no pin; `pin(…, shared = true)`; `markGone`.
    - `it('reads machines.json only as a regular file of 1 MiB at most')`. A symlink, 1 MiB plus one byte, not JSON
      and missing each read as `[]`.
- [ ] **Step 2: Run them to see them fail.** `cd cli && npx vitest run src/device/machineList.spec.ts
  src/lib/accountDial.spec.ts`.
- [ ] **Step 3: Add the field, the live rule, `onDial`, `onOnline` and the new file.**
- [ ] **Step 4: Run them again, then `npm run typecheck` in `cli/`.** All pass.
- [ ] **Step 5: Commit.**

### Task 5: The lane, with `dials` in the hello and a send-only hold

**Effort:** xhigh (the sealed lane, reconnects). **Depends on:** none, because an old backend ignores the new field
(Step 4 proves it). **Rebases onto #5598.**

**Files:**
- Modify: `cli/src/device/deviceLink.ts`, `tests/fixtures/cli-device-hello.json` (the payload gains `"dials": 1`)
- Test: `cli/src/device/deviceLink.spec.ts`
- Run: `backend/src/lib/deviceHello.test.ts`, `backend/integration/oldDeviceHello.test.ts`

**Interfaces:**
- `DeviceLinkOpts.dials?: () => number`: the greeted dials on this computer. The hello's payload becomes
  `{ chip, cliVersion, caps, dials }`, with `dials` 0 when the option is absent.
- `dialsChanged(): void`: sends a fresh `device_hello` on an open full socket, and nothing otherwise.
- `holdForSend(hold: boolean): Promise<void>`:
  - with `true` and no full hold (`online()`), it keeps a socket at `&lane=send` whose hello says `dials: 0`, and
    reconnects as the lane does;
  - with `false`, it tears that socket down unless the lane is held full;
  - `online()` while the socket is send-only reconnects it without `lane=send`;
  - `release()` while a send hold remains reconnects send-only.
- `rpc(type, payload, machineId, options?: { sealedOnly?: true; timeoutMs?: number })`:
  - With `sealedOnly`, an answer counts only when it was opened under that machine's session (`route`'s
    `answered === machineId`, `deviceLink.ts:1208`). Any other answer is ignored, and the request waits to its
    timeout.
  - With `sealedOnly`, a request to a machine with no pin throws `NOT_LINKED` before anything is sent.
  - `timeoutMs` replaces `RPC_TIMEOUT_MS` (15 s) for that call.

- [ ] **Step 1: Write the failing tests** in `deviceLink.spec.ts`, with the fake server `lane()`:
  - `it('says hello with its version as cliVersion, never as firmware')`: with `dials: () => 1` it equals the fixture.
  - `it('says hello again when its dials change, on a full socket only')`.
  - `it('holds a send-only socket that says so, and says no dial')`. The URL has `lane=send` and the hello's `dials`
    is 0.
  - `it('makes a send-only socket full for a dial, and send-only again when it goes')`.
  - `it('lets go of a send-only socket no longer held')`. No socket remains, and `vi.getTimerCount()` is 0.
  - `it('takes no answer in the clear as a sealed-only request\'s')`. A plaintext `notice_post_result` with the
    request's id leaves it pending; the sealed answer resolves it.
  - `it('sends a sealed-only request to no unpinned machine')`. It throws `NOT_LINKED`, and the server got nothing.
  - `it('waits a sealed-only request\'s own time')`. With `timeoutMs: 25_000`, no answer at 15 s, a timeout at 25 s.
- [ ] **Step 2: Run them to see them fail.** `cd cli && npx vitest run src/device/deviceLink.spec.ts`.
- [ ] **Step 3: Add the option, the methods and the URL parameter; add `"dials": 1` to the fixture.**
- [ ] **Step 4: Run them again, and prove that an old backend takes the new hello.**
  - `cd backend && npx vitest run src/lib/deviceHello.test.ts`.
  - `npx vitest run --config vitest.integration.config.ts integration/oldDeviceHello.test.ts` (real Mongo).

  Both pass.
- [ ] **Step 5: Commit.**

### Task 6: The fleet's notice lane, and no idle list reads without a dial here

**Effort:** high. **Depends on:** Tasks 4 and 5. **Rebases onto #5598.**

**Files:**
- Modify: `cli/src/services/fleet.ts` (the `Fleet` members and `FLEET_FALLBACKS`, the list reads)
- Test: `cli/src/services/fleet.spec.ts`

**Interfaces:** `Fleet` gains these members, all on its one `DeviceLink`:

| Member | What it does |
| --- | --- |
| `laneForSend(hold: boolean): void` | `link.holdForSend(hold)`; a failure is logged by its kind. |
| `laneEstablish(machineId: string): void` | `link.establish`, fire and forget; a failure is logged by its kind. |
| `laneAsk(machineId: string, type: 'notice_post' \| 'notice_answer' \| 'notice_close', payload: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>>` | `link.rpc(type, payload, machineId, { sealedOnly: true, timeoutMs })` |
| `dialsChanged(): void` | `link.dialsChanged()`; when the greeted dials go from 0 to above 0, one list read (`maxAgeMs: 45_000`). |
| `readList(): void` | One list read, `maxAgeMs: 45_000` (`MACHINE_LIST_MAX_AGE_MS`). |
| `onLane(listener: (event: { kind: 'gone' \| 'alive'; machineId: string }) => void): () => void` | Hears `onGone` and `onAlive`. |

- `FleetDeps` gains `dials(): number`, passed to the link.
- **The list reads (Q6).** The start read and the 5-minute read (`fleet.ts:141-143`) run only while `dials() > 0`.
  With no dial here, the list is `machines.json` at the start (the cache already loads it,
  `machineList.ts:94`) and the live `machines_status` on the lane. A `machines_changed` still reads at once, as today.
- `FLEET_FALLBACKS`:
  - `laneForSend`, `laneEstablish`, `dialsChanged` and `readList` do nothing;
  - `laneAsk` rejects with `FLEET_UNAVAILABLE`;
  - `onLane` is `() => {}`.

- [ ] **Step 1: Write the failing tests** in `fleet.spec.ts`:
  - `it('holds the lane for sending and asks sealed only')`.
  - `it('tells a gone and an alive machine')`.
  - `it('reads the list at its start and every 5 minutes only with a dial here')`. With `dials()` 0: no
    `account.machines` call at the start or after 10 minutes. With 1: the start read and one at 5 minutes.
  - `it('reads the list once when a first dial is greeted')`.
  - `it('passes the greeted dials to the hello')`.
  - The fallbacks test covers the new members.
- [ ] **Step 2: Run it to see it fail.** `cd cli && npx vitest run src/services/fleet.spec.ts`.
- [ ] **Step 3: Add the members, the fallbacks and the read rule.**
- [ ] **Step 4: Run it again, then `npm run typecheck`.** All pass.
- [ ] **Step 5: Commit.**

### Task 7: The three frames and their answers, parsed and checked (`cable/noticeFrames.ts`)

**Effort:** xhigh (everything another machine sends). **Depends on:** none.

**Files:**
- Create: `cli/src/cable/noticeFrames.ts`
- Test: `cli/src/cable/noticeFrames.spec.ts`

**Interfaces:**
```ts
export const NOTICE_CARDS_MAX = 40          // a post's cards, a sync's ids, a close's ids
export const NOTICE_NAME_MAX = 64           // an agent's name, in characters
export const NOTICE_REPLY_MAX_BYTES = 16_384
export interface NoticePostCard {
  id: string; kind: NoticeKind; line: string; full?: string; sound: boolean
  agent: { id: string; name: string; engine?: 'claude' | 'codex'; pane: boolean }
}
export interface NoticePost { kind: 'post'; machineId: string; restored: boolean; cards: NoticePostCard[] }
export interface NoticeSync { kind: 'sync'; machineId: string; held: string[] }
export interface NoticePostAnswer { taken: string[]; limited: string[]; dial: boolean }
export interface NoticeSyncAnswer { post: NoticePost; gone: string[] }   // post.restored is true
export type NoticeAnswer = { id: string; reply: string } | { id: string; close: true }
export interface NoticeClose { machineId: string; ids: string[] }
export type NoticeRefusal = 'local' | 'guest' | 'not_owner' | 'no_machine' | 'unlisted' | 'unpinned' | 'self'
  | 'malformed' | 'mismatch'
export function noticeSender(asker: Asker, check: { self: string; listed(machineId: string): boolean;
  linked(machineId: string): boolean }): { machineId: string } | { refused: NoticeRefusal }
export function parseNoticePost(payload: Record<string, unknown>, sender: string): NoticePost | NoticeSync | { refused: 'malformed' | 'mismatch' }
export function parseNoticePostAnswer(payload: Record<string, unknown>): NoticePostAnswer | null
export function parseNoticeSyncAnswer(payload: Record<string, unknown>, from: string): NoticeSyncAnswer | null
export function parseNoticeAnswer(payload: Record<string, unknown>): NoticeAnswer | null
export function parseNoticeClose(payload: Record<string, unknown>, sender: string): NoticeClose | { refused: 'malformed' | 'mismatch' }
```
- **The sender** is the Global Constraints' fail-closed rule, in this order: `local`, `guest`, `not_owner`
  (`accountOwner !== true`), `no_machine`, `self`, `unlisted`, `unpinned`.
- **A card id** matches `^[0-9a-f]{8}$`; the ids of one frame are unique.
- **A post** (`kind: 'post'`):
  - `kind` of each card is a `NoticeKind`;
  - `line` is at most 239 bytes and `full` at most 956, both after `roundDrawable`, the cleaning `Notices` gives a
    local line;
  - the agent's name is at most 64 characters, cleaned the same way;
  - `engine` is `claude`, `codex` or absent;
  - a post holds 1 to 40 cards;
  - `machineId` is the sender's, else `mismatch`.
- **A sync** (`kind: 'sync'`): `held` is 0 to 40 ids; `machineId` is the sender's.
- Any other `kind`, or none: `malformed`. Extra fields are ignored.
- **A post's answer:** `taken` and `limited` are arrays of ids (at most 40 each), `dial` a boolean. Anything else is
  `null`, never a take.
- **A sync's answer:** `post` parses as a post from `from` with `restored: true` (0 to 40 cards), `gone` is 0 to 40 ids.
  Anything else is `null`.
- **An answer:** an `id`, and either `reply` of 1 to 16,384 bytes or `close: true`.
- **A close:** 1 to 40 ids.

- [ ] **Step 1: Write the failing tests.** One `it.each` table for each function:
  - the sender: each refusal, and the one acceptance (a role `device` asker, `owner: false, accountOwner: false`, is
    `not_owner`);
  - the post and the sync: each bound at its limit and one past it, wrong types, an unknown or missing `kind`, extra
    fields;
  - the two answers: an `error` answer, a `taken` that is not an array, a sync answer whose post is not restored or
    names another machine, each `null`;
  - the answer and the close.
- [ ] **Step 2: Run them to see them fail.** `cd cli && npx vitest run src/cable/noticeFrames.spec.ts`.
- [ ] **Step 3: Write the functions.**
- [ ] **Step 4: Run them again, then `npm run typecheck`.** All pass.
- [ ] **Step 5: Commit.**

### Task 8: A dial host's cards from other machines (`cable/remoteNotices.ts`)

**Effort:** xhigh (dedupe, limits, a loss timer, a close racing a sync). **Depends on:** Task 7. It runs beside Tasks
9 and 10.

**Files:**
- Create: `cli/src/cable/remoteNotices.ts`
- Test: `cli/src/cable/remoteNotices.spec.ts`

**Interfaces:**
```ts
export const REMOTE_CARDS_MAX = 40       // for each sending machine
export const REMOTE_POST_BURST = 5      // a burst of 5 posts for each sending machine (leader, 2026-12-18)
export const REMOTE_POST_MS = 1_000      // refilled one a second, restored posts aside
export const REMOTE_LOSS_MS = 60_000
export const REMOTE_ROW_ID = /^r[0-9a-f]{8}$/
export interface RemoteCard {
  row: string; machineId: string; id: string; kind: NoticeKind; line: string; full?: string
  agentId: string; agent: NoticePostCard['agent']; sound: boolean; at: number
}
export interface RemoteChange { rang: RemoteCard[]; shown: RemoteCard[]; closed: RemoteCard[] }
export interface RemoteNoticesDeps {
  now(): number; clock(): number; hex8(): string
  setTimer(ms: number, run: () => void): { cancel(): void }
  changed(change: RemoteChange): void
}
export class RemoteNotices {
  post(machineId: string, post: NoticePost): { taken: string[]; limited: string[] }
  close(machineId: string, ids: readonly string[]): number
  held(machineId: string): string[]
  done(row: string): RemoteCard | undefined
  lost(machineId: string): void
  back(machineId: string): void
  card(row: string): RemoteCard | undefined
  cards(): RemoteCard[]
  stop(): void
}
```
- Cards are keyed by `(machineId, id)`.
  - A new card is `rang` when `sound` is true and the post is not `restored`, and `shown` otherwise.
  - A card already held is refreshed in place and `shown`, never `rang`.
- `row` is `r` and 8 hex, unique among its rows.
- `agentId`:
  - for a pane agent (`agent.pane`), the agent's own id (B's Harness agent, a fleet agent here);
  - otherwise `n` and 8 hex, minted for each `(machine, agent id)` and kept while that pair has cards.
- Limits:
  - a sending machine's 41st card is `limited`;
  - a second post that is not `restored` from the same sender within 1 s has every card `limited`. A restored post is
    not counted and never limited by the rate (Q2); the 40 cards still bound it.
- `held(m)`: the ids of m's cards, at most 40.
- **A close that comes before the card** (Review Focus 2): a close for an id this host does not hold is remembered for
  that machine, at most 40 ids, for 60 s. A restored card with a remembered id is not shown. A post that is not
  restored is shown as usual.
- `lost(m)` starts 60 s. If no `back(m)` comes, every card of m is `closed`, with no ring. A post from m counts as
  `back(m)`.
- A card is `closed` only by its own sender. Cards live in memory only.

- [ ] **Step 1: Write the failing tests** (fake timers):
  - `it('rings a new card once, and a repeat or a replay never')`.
  - `it('shows a restored card with no ring')`.
  - `it('refuses past forty cards, or a second post in a second, as limited')`.
  - `it('takes a restored post within the second, bounded by forty cards')`.
  - `it('never shows a restored card closed since')`. A close for `x` before a restored post with `x`: not shown. After
    60 s, it would be.
  - `it('closes only the sender\'s own cards')`. m2 closing m1's id closes 0.
  - `it('names the ids it holds from a machine')`.
  - `it('closes a lost machine\'s cards after 60 s with no ring, unless it is back')`.
  - `it('keeps two machines\' same card id apart')`.
  - `it('hangs a pane agent\'s card on that agent, and an outside agent\'s on an id of its own')`.
  - `it('keeps no timer once stopped')`.
- [ ] **Step 2: Run them to see them fail.** `cd cli && npx vitest run src/cable/remoteNotices.spec.ts`.
- [ ] **Step 3: Write the class.**
- [ ] **Step 4: Run them again, then `npm run typecheck`.** All pass.
- [ ] **Step 5: Commit.**

### Task 9: The card's home posts, answers a sync, and closes (`cable/noticePosts.ts`)

**Effort:** xhigh (concurrent answers, late takes). **Depends on:** Tasks 4 and 7. It runs beside Tasks 8 and 10.

**Files:**
- Create: `cli/src/cable/noticePosts.ts`
- Test: `cli/src/cable/noticePosts.spec.ts`

**Interfaces:**
```ts
export const NOTICE_TAKE_MS = 3_000
export const NOTICE_POST_WAIT_MS = 15_000   // the lane's own bound: a late take is still heard
export interface NoticePostsDeps {
  hosts(): readonly AccountMachine[]
  ask(machineId: string, type: 'notice_post' | 'notice_close', payload: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>>
  open(): NoticePostCard[]
  self(): string
  now(): number
  setTimer(ms: number, run: () => void): { cancel(): void }
  log(line: string): void
}
export interface PostResult { taken: boolean; limited: boolean; missed: string[]; stale: boolean }
export class NoticePosts {
  post(card: NoticePostCard): Promise<PostResult>
  repost(card: NoticePostCard): void
  withdrawn(id: string): void
  closed(id: string): void
  synced(sync: NoticeSync): NoticeSyncAnswer
  lastTakenAt(): number | undefined
}
```
- **`post(card)`:**
  - sends one `notice_post` to each host: `{ kind: 'post', machineId: self, restored: false, cards: [card] }`, with up
    to 16 hosts, never this computer, never retried;
  - reads each answer with `parseNoticePostAnswer`;
  - resolves at the first take, or at 3 s;
  - `taken` is true when a host took the card;
  - `limited` is true when no host took it and one answered its id in `limited` (Q3);
  - `missed` holds the names of the hosts that neither took nor limited it: no answer, an error, `dial: false`, or
    `UNSUPPORTED` from an older CLI;
  - `stale` is true when a host answered `dial: false`: its row still said `dial` (Review Focus 4).
- **A take after 3 s:**
  - a host that takes the card after `withdrawn(id)` is sent `notice_close { machineId: self, ids: [id] }` at once;
  - a host that takes it late while another took it in time keeps it, and is closed with the rest.
- **`repost(card)`:** one `notice_post` with `restored: true` to each host, answers read for takes only (Q8: a card
  whose agent is found again).
- **`closed(id)`:** one `notice_close` to every current host and every host that took it, once. A card's home may
  have restarted since it posted, so it does not rely on its takes alone; a host that never held it answers
  `{ closed: 0 }`.
- **`synced(sync)`:** the answer to a host's sync: `post` is `{ kind: 'post', machineId: self, restored: true, cards }`
  with `open()`'s cards whose ids are not in `sync.held`, at most 40; `gone` is the ids of `sync.held` not among
  `open()`'s. It sends nothing.
- **Logs:** `notice · post · <kind>` once for each kind of failed ask. No id, text or name.

- [ ] **Step 1: Write the failing tests** (fake timers, fake `ask`):
  - `it('answers taken at the first host that takes it')`.
  - `it('answers not taken at 3 s and names each host that did not answer')`.
  - `it('answers limited when a host limited it and none took it')`.
  - `it('says the list is stale when a host answers it has no dial')`. `missed` names it, `stale` is true.
  - `it('closes a card at a host that takes it after a no dial')`.
  - `it('keeps a late take when another took it in time, and closes it later')`.
  - `it('never posts to this computer, or past sixteen hosts')`.
  - `it('answers a sync with the open cards the host lacks and the ids it holds that are gone')`.
  - `it('posts a found card again restored')`.
  - `it('closes once, at every host and every host that took it')`.
  - `it('counts a take only from an answer that names the card')`. These are not takes: `taken` naming another id,
    `taken` not an array, or an `error`.
- [ ] **Step 2: Run them to see them fail.** `cd cli && npx vitest run src/cable/noticePosts.spec.ts`.
- [ ] **Step 3: Write the class.**
- [ ] **Step 4: Run them again, then `npm run typecheck`.** All pass.
- [ ] **Step 5: Commit.**

### Task 10: A dial host syncs the account's machines (`cable/noticeSyncs.ts`)

**Effort:** xhigh (a rate for each machine, answers that race new posts and closes). **Depends on:** Tasks 4 and 7.
It runs beside Tasks 8 and 9.

**Files:**
- Create: `cli/src/cable/noticeSyncs.ts`
- Test: `cli/src/cable/noticeSyncs.spec.ts`

**Interfaces:**
```ts
export const NOTICE_SYNC_MS = 60_000          // at most one sync a minute for each machine
export const NOTICE_SYNC_WAIT_MS = 25_000     // the other computer's on-demand start (20 s) plus margin
export interface NoticeSyncsDeps {
  machines(): readonly AccountMachine[]       // linkedMachines(list, linked)
  dialHere(): boolean                         // a dial is attached on this computer
  held(machineId: string): string[]           // RemoteNotices.held
  ask(machineId: string, payload: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>>
  apply(machineId: string, answer: NoticeSyncAnswer): void   // RemoteNotices.post(restored), then close(gone)
  now(): number
  log(line: string): void
}
export class NoticeSyncs {
  attached(): void
  online(machineId: string): void
}
```
- `attached()`: one sync to each of `machines()`, at most 16, each within its own minute.
- `online(m)`: one sync to m when m is in `machines()`, within m's minute.
- Only while `dialHere()`: with no dial attached here, nothing is sent.
- The payload is `{ kind: 'sync', machineId: <this computer>, held: held(m) }`, asked with `NOTICE_SYNC_WAIT_MS`.
- The answer is read with `parseNoticeSyncAnswer(answer, m)`; a valid one goes to `apply`. `null`, an error or
  `UNSUPPORTED` (an older CLI) is logged once for each kind (`notice · sync · <kind>`) and nothing else happens: no
  retry until the next attach or online edge past the minute.
- The minute counts from each send, whatever its answer, so a flapping machine is synced at most once a minute. It
  holds no timer: it compares `now()`.

- [ ] **Step 1: Write the failing tests** (fake clock and dependencies):
  - `it('syncs each linked machine when a dial attaches, naming the ids it holds')`. With none held, `held` is `[]`.
  - `it('syncs a machine that comes online')`.
  - `it('syncs a machine at most once a minute, however often it flaps')`. Online five times in 50 s: one sync; at
    61 s: one more.
  - `it('sends nothing with no dial here, or to an unlinked machine')`.
  - `it('applies a valid answer: the restored cards shown, the gone ids closed')`.
  - `it('ignores an answer it cannot read, and an older CLI\'s, logging the kind once')`.
  - `it('waits 25 s for an answer from a computer whose devices start')`.
  - `it('keeps no timer')`. `vi.getTimerCount()` is 0 after every case.
- [ ] **Step 2: Run them to see them fail.** `cd cli && npx vitest run src/cable/noticeSyncs.spec.ts`.
- [ ] **Step 3: Write the class.**
- [ ] **Step 4: Run them again, then `npm run typecheck`.** All pass.
- [ ] **Step 5: Commit.**

### Task 11: A notice offered to dials elsewhere (`Notices.offer`)

**Effort:** high. **Depends on:** none.

**Files:**
- Modify: `cli/src/cable/notices.ts`, `cli/src/lib/dialNotice.ts` (`NoticeLimits.untake`)
- Test: `cli/src/cable/notices.spec.ts`, `cli/src/lib/dialNotice.spec.ts`

**Interfaces:**
- `NoticeLimits.untake(agent: string, line: string): void`: forgets the newest sound counted for that agent and line.
- `Notices.offer(ask: NoticeAsk): NoticeOffer`
  ```ts
  export interface NoticeOffer { outcome: NoticeOutcome; pending: boolean
    take(): NoticeOutcome; withdraw(result: 'no dial' | 'limited'): NoticeOutcome }
  ```
  - It does everything `notify` does except the count, and skips the `connected()` check: its caller has checked the
    account's dials.
  - For a new card (`pending`), `take()` counts its outcome as `notify` would.
  - `withdraw()` removes the card as if it had never been made: no close reason counted, nothing stored, its sound
    untaken. It counts `result`.
  - Any other outcome (`limited`, `not needed`, or the open card's id for the same need) is counted at once and is not
    pending.
- `Notices.open(): NeedCard[]`: every card on the dials or held behind a question, not one that waits for its agent.
- `NoticesDeps.away(ids: readonly string[]): void`: told once by `ended(agentId)` with the ids of the cards that leave
  the dial to wait for their agent (Q8). The existing `moved` tells when one is found.

- [ ] **Step 1: Write the failing tests.**
  - `notices.spec.ts`:
    - `it('counts an offered card only when a dial elsewhere took it')`.
    - `it('withdraws a card no dial took: nothing stored, counted as said, its minute free')`. After the withdraw:
      `stored()` lacks the card, `closes()` is unchanged, and the agent's next notice sounds.
    - `it('answers the same need with its open card at once, offering nothing')`.
    - `it('lists the open cards, held ones too, not those waiting for their agent')`.
    - `it('says which cards leave the dial to wait for their agent')`. A proceeding card goes by `closed`, as today,
      and is not in `away`.
  - `dialNotice.spec.ts`: `it('forgets one sound taken, so the next may sound')`.
- [ ] **Step 2: Run them to see them fail.** `cd cli && npx vitest run src/cable/notices.spec.ts
  src/lib/dialNotice.spec.ts`.
- [ ] **Step 3: Add `untake`, `offer`, `open` and `away`.**
- [ ] **Step 4: Run them again, then `npm run typecheck`.** All pass.
- [ ] **Step 5: Commit.**

### Task 12: Setup when the account has a dial

**Effort:** high. **Depends on:** none.

**Files:**
- Modify: `cli/src/cable/dialHomeSetup.ts`, `cli/src/cable/dialSetup.ts`, `cli/src/devices/dialSkillFiles.ts`
- Test: `cli/src/cable/dialHomeSetup.spec.ts`, `cli/src/cable/dialSetup.spec.ts`,
  `cli/src/devices/dialSkillFiles.spec.ts`

**Interfaces:**
- `DialSetupRecord` (`dialSkillFiles.ts:57`) gains `accountDial?: true`, and `setupOf` keeps it.
- The dependencies gain `accountDial(): boolean` (the account has a dial now). `createDialSetup` passes it and returns
  `accountDialSeen()`.
- `started()` runs the start pass when `record.dial` or `record.accountDial` is set, or when `accountDial()` is true. In
  that last case it saves `accountDial: true` first.
- `accountDialSeen()` works as `attached()` does, but saves `accountDial: true` and never `dial`. Then it runs the
  pass.
- `scanned()` and `wanted(engine)` read `record.dial || record.accountDial`. A person's `removed` still wins.
- The editor extensions and the app plugins stay on `record.dial` alone (`dialHomeSetup.ts:605-623`).
- Nothing clears `accountDial` (spec §3).

- [ ] **Step 1: Write the failing tests.**
  - `it('sets Claude Code and Codex up on a computer whose account has a dial')`.
  - `it('keeps them set up when the list cannot be read later')`.
  - `it('keeps a person\'s disable')`.
  - `it('leaves the editor extensions and the app plugins to a dial attached here')`.
  - `it('sets nothing up with no dial here or on the account')`.
  - `it('keeps accountDial when the record is written again')`.
- [ ] **Step 2: Run them to see them fail.** `cd cli && npx vitest run src/cable/dialHomeSetup.spec.ts
  src/cable/dialSetup.spec.ts src/devices/dialSkillFiles.spec.ts`.
- [ ] **Step 3: Add the field, the dependency, `accountDialSeen` and the three gates.**
- [ ] **Step 4: Run them again, then `npm run typecheck`.** All pass.
- [ ] **Step 5: Commit.**

### Task 13: The core's three entries, sealed, and the devices' handlers

**Effort:** xhigh (the core, security). **Depends on:** Tasks 6, 7, 8, 9 and 10.

**Files:**
- Modify:
  - `cli/src/core/api.ts`: the three entries;
  - `cli/src/core/api.spec.ts`: one assertion;
  - `cli/src/lib/e2ee/applicationFrames.ts`: the three join `MACHINE_REQUESTS`, with a comment line;
  - `cli/src/services/devices.ts`: spreads the handlers; makes the host's `RemoteNotices`, B's `NoticePosts` and the
    host's `NoticeSyncs`.
- Create: `cli/src/services/devicesNotices.ts`
- Test: `cli/src/core/api.spec.ts`, `cli/src/lib/e2ee/applicationFrames.spec.ts`,
  `cli/src/services/devicesNotices.spec.ts`, `cli/src/services/devices.spec.ts`
- Run as they are: `cli/src/backendSocket.devices.spec.ts` (its `it.each` takes the new types and expects them sealed
  from afar, role `device` never the owner) and `devices.spec.ts`'s loop over every `DEVICES_REQUESTS` type (about line
  30775).

**Interfaces:**
- `deviceNoticeRequests(deps: DeviceNoticesDeps): Record<'notice_post' | 'notice_answer' | 'notice_close', ServiceRequest>`
  ```ts
  interface DeviceNoticesDeps {
    self(): string
    listed(machineId: string): boolean      // an owner row of the devices' machine list
    linked(machineId: string): boolean      // Task 4's linkedIn
    posted(from: string, post: NoticePost): NoticePostAnswer       // the host: RemoteNotices.post, dial attached or not
    synced(from: string, sync: NoticeSync): NoticeSyncAnswer       // the card's home: NoticePosts.synced
    closed(from: string, ids: string[]): number                    // RemoteNotices.close
    answered(from: string, answer: NoticeAnswer): Promise<{ outcome: 'sent' | 'held' | 'not sent' | 'closed'; message?: string }>
    log(line: string): void
  }
  ```
- Every handler calls `noticeSender` first:
  - a refusal answers `{ error: 'NOT_ALLOWED' }` and logs `[device] notice · refused · <kind>` once for each kind;
  - a frame that does not parse answers `{ error: 'BAD_REQUEST' }`.
- The answers to each frame:
  - `notice_post` of kind `post` answers `{ taken, limited, dial }`;
  - `notice_post` of kind `sync` answers `{ ok: true, post, gone }`;
  - `notice_close` answers `{ closed }`;
  - `notice_answer` answers its outcome.
- B's `answered`, in `devices.ts`:
  - It answers for a card B holds open (`notices.open()`), from any sender `noticeSender` accepts: a card's home that
    restarted keeps no record of where it posted. Otherwise the outcome is `not sent` with `Answered elsewhere.`
  - `close` calls `notices.ignored(id)` and answers `closed`.
  - `reply` pins the card (`notices.pin(id, card.agentId)`) and sends the words with `replySends.voice(pin, words)`:
    - `{ ok: true }` answers `sent`;
    - `{ ok: true, queued: true }` answers `held`;
    - `{ ok: false, message }` answers `not sent` with that message.
- The host's `RemoteNotices` `changed` is a no-op until Task 14 wires the display. `NoticePosts` and `NoticeSyncs` ask
  through `fleet.laneAsk`.

- [ ] **Step 1: Write the failing tests.**
  - `core/api.spec.ts`: `it('declares the cards between computers as the devices\' requests')`. `DEVICES_REQUESTS`
    equals today's list plus `'notice_post'`, `'notice_answer'` and `'notice_close'`.
  - `applicationFrames.spec.ts`: `it('seals the cards between computers both ways')`:
    - `encryptDownFrame` seals each of the three;
    - `encryptRpcResult` seals each of their `_result` types.
  - `devicesNotices.spec.ts`:
    - `it.each` over every refusal kind: `NOT_ALLOWED` and one log line for each kind.
    - `it('takes a post from a linked machine of the account')`.
    - `it('answers a sync from a linked machine of the account')`.
    - `it('answers BAD_REQUEST to a frame past its bounds')`.
  - `devices.spec.ts`:
    - `it('refuses notice frames from this computer, a guest, a device, another account and an unlinked machine')`.
    - `it('answers not sent to an answer for a card it no longer holds')`.
- [ ] **Step 2: Run them to see them fail.** `cd cli && npx vitest run src/core/api.spec.ts
  src/lib/e2ee/applicationFrames.spec.ts src/services/devicesNotices.spec.ts src/services/devices.spec.ts
  src/backendSocket.devices.spec.ts`.
- [ ] **Step 3: Add the entries, the sealed types, the handlers and the `devices.ts` wiring.**
- [ ] **Step 4: Run them again, then `npm run typecheck`, then `npm run test:core` in `cli/`.** All pass.
  `git diff --stat main -- cli/src/core/` shows `api.ts` and `api.spec.ts` only.
- [ ] **Step 5: Commit.** The PR asks for the core review of this commit.

### Task 14: A dial host shows another machine's card, sends its answer back, and syncs

**Effort:** xhigh. **Depends on:** Task 13 (it shares `devices.ts`) and Task 6. **Rebases onto #5598.**

**Files:**
- Modify:
  - `cli/src/services/devices.ts`;
  - `cli/src/cable/needs.ts`: remote rows;
  - `cli/src/cable/toastLine.ts` and `devices/harness-pro/firmware/test/toast_lines.txt`: the toast
    `on_machine: 'On {name}'`.
- Test: `cli/src/services/devices.spec.ts`, `cli/src/cable/needs.spec.ts`, `cli/src/cable/toastLine.spec.ts`

**Interfaces and behavior:**
- **The sync (Q1).**
  - The cable's attach (`CableFleet`, `cableFleet.ts:365-394`) calls `syncs.attached()`.
  - `machines.onOnline(m)` calls `syncs.online(m)`, and `remote.back(m)`.
  - `apply` is `remote.post(m, answer.post)`, then `remote.close(m, answer.gone)`.
- **A post with no dial here** (Review Focus 4): `posted` answers `{ taken: [], limited: [], dial: false }` while no
  dial is attached on this computer, and holds nothing.
- **What `RemoteNotices.changed` drives,** on the remote-question path (`devices.ts:2364`):
  - `rang`: `rung(waitRang(<row>, agentId, 'remote', …))`, `tally('alert', 'rule:question', 'question', 0)`, and
    `cable.question(agentId, row, [{ key: '', q: line, options: [] }])` in the agent's order (`inOrder`);
  - `shown`: `cable.hold(...)`;
  - `closed`: `cable.questionClose(agentId, row)` and `questionCloseRung`.
- **A pane agent's card** waits behind that agent's open remote question, from the fleet's `question` to its
  `questionClosed`, as `notices.ts:28-30` holds a local card.
- **Needs rows:** `NeedsDeps.remote(): RemoteCard[]`.
  - The row is kind `card`, with act `v` (Reply), or `''` for a `proceeding` card. No Clarify: it needs the agent's own
    app, on B.
  - `where` is `<agent> · <machine name>`, the machine's name taken from the host's own list.
  - `REMOTE_ROW_ID` rows are told apart as `QUOTA_ROW_ID` rows are.
- **Reply:**
  - `replyPin` pins the remote card of an `r…` row;
  - `sendReply` sends `notice_answer { id, reply }` by `fleet.laneAsk(machineId, …, NOTICE_POST_WAIT_MS)`;
  - `sent` becomes `{ ok: true }`, `held` becomes `{ ok: true, queued: true }`, and `not sent` becomes
    `{ ok: false, message }`. The dial shows them as a local Reply's outcomes.
- **✕** (`needsIgnore`) sends `{ id, close: true }` and drops the row at once (`remote.done(row)`).
- **A tap** on the row or its question shows the toast `on_machine` with `name` set to the machine's name, and opens
  nothing.
- **Losing B:**
  - `fleet.onLane` `gone` calls `remote.lost(m)`, and `alive` calls `remote.back(m)`;
  - the live list's `online: false` for m calls `remote.lost(m)`.
- **Counts:** the remote wait (`dial_ring_wait_remote`, `_cleared_5s`). No new name.

- [ ] **Step 1: Write the failing tests.**
  - `devices.spec.ts`, with the fake cable and fleet:
    - `it('syncs every linked machine when a dial attaches, and one that comes online')`.
    - `it('shows the cards a sync brings back with no ring, and closes the gone ones')`.
    - `it('takes nothing with no dial attached, and says so')`.
    - `it('rings another machine\'s card once on every dial, as its question')`.
    - `it('shows a restored or repeated card with no ring')`.
    - `it('holds a pane agent\'s card behind its open question')`.
    - `it('sends a Reply back and shows how it went')`: `sent`, `held` and `not sent`.
    - `it('sends a ✕ back and drops the row')`.
    - `it('says where a tapped card is and opens nothing')`.
    - `it('closes a lost machine\'s cards after 60 s with no ring, and shows them again with no second ring when it
      comes online')`. This is the PO's note 3 at the devices' layer: B goes offline, 60 s, B online, the sync's
      answer shows them.
    - `it('counts it as a remote wait')`.
  - `needs.spec.ts`: `it('makes a row of another machine\'s card with Reply, no Clarify, and where it is')`.
  - `toastLine.spec.ts`: the fixture in step with the new line.
- [ ] **Step 2: Run them to see them fail.** `cd cli && npx vitest run src/services/devices.spec.ts
  src/cable/needs.spec.ts src/cable/toastLine.spec.ts`.
- [ ] **Step 3: Wire it.**
- [ ] **Step 4: Run them again, then `npm run typecheck` and `npm run test:core`.** All pass.
- [ ] **Step 5: Commit.**

### Task 15: The card's home posts, closes, answers syncs, holds the lane, and the second look

**Effort:** xhigh. **Depends on:** Task 14 (it shares `devices.ts`) and Tasks 4, 6, 9, 11 and 12. **Rebases onto
#5598.**

**Files:**
- Modify: `cli/src/services/devices.ts`, `cli/src/services/devicesListener.ts` (only if the notice answer's shape lives
  there)
- Test: `cli/src/services/devices.spec.ts`, `cli/src/services/devicesListener.spec.ts`

**Behavior:**
- **Following the account's dials.**
  - `hosts()` is `accountDialHosts(machines.list(), linkedIn(peers))`, read fresh each time.
  - `machines.onDial` (and the start) runs three things:
    - `fleet.laneForSend(!cable.isConnected && hosts().length > 0)`;
    - `fleet.laneEstablish(m)` for each host;
    - `skill?.accountDialSeen()` when there is a host.
  - The cable's attach and gone call `fleet.dialsChanged()` and make the same lane decision.
- **A stale list** (no push, Q1):
  - a sync from a machine whose row does not say `dial` calls `fleet.readList()`;
  - a post whose result is `stale` calls `fleet.readList()`.

  Both are bounded by the read's 45 s age, so a burst reads once.
- **Connected.** Notices' `connected` is `cable.isConnected || hosts().length > 0`.
- **A notice from the listener** (`devices.ts:4175-4196`):
  - A local dial attached: `notices.notify(ask)` as today. When the card is shown and new, `void posts.post(card)`.
  - Else, with hosts: `notices.offer(ask)`. When it is pending, `await posts.post(card)`, then `take()`; or
    `withdraw(limited ? 'limited' : 'no dial')` and `posts.withdrawn(id)`. With `no dial`, the answer gains
    `missed: string[]`: the hosts' names, at most 16.
  - No dial anywhere: `no dial` at once, as today.
- **Closes.**
  - Notices' `closed` calls `posts.closed(id)` for every close: `--done`, its 24 hours, Reply, Clarify, ✕, a new
    conversation, an agent gone.
  - Notices' `away(ids)` calls `posts.closed(id)` for each (Q8); `moved` calls `posts.repost(card)` for a card found.
- **A sync** is answered by `posts.synced(sync)`.
- **Second look and reminder.** `askedYes` (`devices.ts:2785-2801`) reads `reach()`:
  `cable.isConnected || (posts.lastTakenAt() within 60 s) || hosts().length > 0`, else `no_dial`. The reminder's
  `attached` (`devices.ts:2812`) reads the same.

- [ ] **Step 1: Write the failing tests.**
  - `devices.spec.ts`:
    - `it('posts a notice to every linked dial host and answers shown when one takes it')`.
    - `it('answers no dial, stores nothing, and names each host that did not answer in 3 s')`.
    - `it('answers limited when a host limited it and none took it, and withdraws it')` (Q3).
    - `it('never posts to an unpinned or shared machine')`. This is the skip the spec asks a test for.
    - `it('answers no dial at once with no dial anywhere, posting nothing')`.
    - `it('answers no dial at once against an old backend, with no lane and no read loop')` (Q7). The list's rows carry
      no `dial`: a sync from A is answered, the list is read once, `laneForSend(true)` is never called, `notify`
      answers `no dial` at once, and a second sync within 45 s reads nothing more.
    - `it('rings its own dial and posts too; the same need again posts nothing')`.
    - `it('delivers a Reply from a host and closes the card everywhere')`.
    - `it('closes the card on every host for --done, its 24 hours, a ✕ from a host and a Reply on its own dial')`.
      With its own dial and a host, the card rings once on each.
    - `it('answers a sync with its open cards and the gone ids, ringing none')`.
    - `it('closes a card whose agent left on every host, and posts it again restored when the agent is found')` (Q8).
    - `it('reads the list once when a host says it has no dial, and lets the lane go')` (Review Focus 4).
    - `it('holds the send-only lane only while the account has a dial elsewhere and none is attached here')`. Nothing
      is held with no dial anywhere: no socket, no timer.
    - `it('says yes at the second look while a host took a card in the last minute, or the list shows a dial')`.
    - `it('sets up the skill and both plugins when the list shows a dial elsewhere')`.
  - `devicesListener.spec.ts`: `it('answers the hosts that missed a no dial')`.
- [ ] **Step 2: Run them to see them fail.** `cd cli && npx vitest run src/services/devices.spec.ts
  src/services/devicesListener.spec.ts`.
- [ ] **Step 3: Wire it.**
- [ ] **Step 4: Run them again, then `npm run typecheck` and `npm run test:core`.** All pass.
- [ ] **Step 5: Commit.**

### Task 16: `notify` wakes the devices when the account has a dial

**Effort:** high. **Depends on:** Task 4.

**Files:**
- Modify: `cli/src/devices/notice.ts`
- Test: `cli/src/devices/notice.spec.ts`

**Interfaces:**
- `NoticeDeps` gains two dependencies:
  - `hosts?: () => AccountMachine[]`, by default `readAccountDialHosts(dataDir)`;
  - `wake?: (ms: number) => Promise<boolean>`, by default: open the daemon as a tool (`agentClient/daemon.ts`), send
    `harness_devices_list`, bounded; true when answered.
- The `notice` ask gets `timeoutMs: 5_000`: the 3 s take with margin. The other asks stay as today.
- With no listener (`why` says `no listener`) and `hosts()` not empty: `wake(5_000)`, then the ask once more.
  - Still no listener, or no wake within 5 s: it prints `no dial`, and stderr says
    `harness device notify: devices did not start in 5 s`.
  - With no host: `no dial` at once and nothing on stderr, as today. This is also the old backend's case: its rows
    carry no `dial`.
- `missed` in the answer is read only with `no dial`, as at most 16 strings of at most 64 characters each; anything
  else is ignored. stderr says `harness device notify: <name> did not answer` for each one.
- `--list` and `--done` never wake the devices, as today.

- [ ] **Step 1: Write the failing tests.**
  - `it('wakes the devices for a dial elsewhere, then shows the card')`.
  - `it('says the devices did not start in 5 s')`.
  - `it('answers no dial at once with no dial elsewhere, or a list with no dial flag')`.
  - `it('names each host that did not answer')`.
  - `it('waits 5 s for a notice\'s answer')`.
  - `it('ignores a missed list past its bounds')`.
- [ ] **Step 2: Run them to see them fail.** `cd cli && npx vitest run src/devices/notice.spec.ts`.
- [ ] **Step 3: Add the wake, the bound and the lines.**
- [ ] **Step 4: Run them again, then `npm run typecheck`.** All pass.
- [ ] **Step 5: Commit.**

### Task 17: End to end, two daemons and one dial

**Effort:** xhigh. **Depends on:** Tasks 15 and 16.

**Files:**
- Create: `cli/e2e/notifyAcrossMachines.e2e.ts`
- Modify:
  - `cli/e2e/harness/fleet.ts`: `startFleet({ mutual: true })`. Both computers are pinned and trusted
    (`machinePeers.json` and `paired.json`, role `web`, kind `machine`), as the device key log's adoption leaves them.
  - `cli/e2e/harness/fakeBackend.ts`:
    - reads a hello's `dials` and `lane=send`;
    - puts `dial` on owner rows and in full `machines_status` lists;
    - counts `GET /api/machines` and full machine lists for each computer;
    - has an `oldBackend` option with none of these (no `dial`, `dials` and `lane` ignored).
  - `scripts/ci-plan.py` and `scripts/tests/test_ci_plan.py`: the new file joins `LINUX_E2E_DIAL_CARD_FILES`. The new
    paths join `LINUX_E2E_DIAL_CARD_PATHS`: `cable/noticeFrames.ts`, `cable/remoteNotices.ts`,
    `cable/noticePosts.ts`, `cable/noticeSyncs.ts`, `services/devicesNotices.ts`, `lib/accountDial.ts`.

**Setup for every case:**
- `startFleet({ dialOnA: true, mutual: true })`, with a fake `claude` and `codex` on B's `PATH`, as in
  `deviceDialSkill.e2e.ts`.
- B runs `notify` the way `deviceNotify.e2e.ts:159-171` spawns it.
- A's `FakeDial` frames are read the way `deviceNotify.e2e.ts:193-207` and `dialNeeds.e2e.ts:101-140` read them.

**Cases:**
1. `it('wakes B\'s devices by A\'s sync and sets Claude Code and Codex up on B with nothing done by hand')`:
   - B has no devices process before A's dial attaches;
   - after it, B has one, and B's `harness device claude status --json` and `harness device codex status --json` read
     `installed: true, enabled: true`;
   - the test logs the time from A's greeting to that answer, for the PR.
2. `it('rings A\'s dial for B\'s notice, takes a Reply back, and closes it with --done')`:
   - B's stdout is `shown <id>`;
   - A's dial gets one `question` frame and a `needs` row with act `v`, and rings once (the `rang` filter,
     `deviceNotify.e2e.ts:671`);
   - a Reply by voice from A (`voice.begin`, audio, `voice.end`, with `backend.speech`) reaches B's agent, and A's row
     closes;
   - a second notice, then `--done <id>` on B, closes A's question.
3. `it('closes B\'s cards on A after 60 s without B, and shows them again with no second ring')`. This is the PO's note
   3.
   - The fake backend drops B's sockets and sets B offline.
   - A's question closes within 60 to 75 s, with no ring.
   - B comes back online: A's sync brings the card back on A, with no ring.
   - The test waits on that condition for up to 90 s. It never sleeps a fixed time.
4. `it('answers no dial at once, with no dial anywhere or an old backend')`:
   - with no dial anywhere, B prints `no dial` within 1 s and starts no devices process;
   - with `oldBackend: true` and A's dial attached: A's sync wakes B, B opens no `lane=send` socket, B prints `no dial`
     within 1 s, and B reads `/api/machines` no more than once a minute (no loop).
5. `it('reads nothing new on a dial-less account, and nothing at idle on a woken B')`. The fake backend's counts, with
   both idle for 2 minutes: no dial anywhere, no read past what `main` makes; with A's dial, B's woken devices make no
   `/api/machines` read after the sync's one.

- [ ] **Step 1: Write the e2e file and the harness changes, and see it fail.** Run it in a scratch worktree at Task
  15's parent commit, with this file and the harness copied in. Case 2 fails: B prints `no dial`.
- [ ] **Step 2: Run it on the branch on the Mac Studio (macOS).** `cd cli && HARNESS_TEST_WORKERS=4 E2E_WORKERS=4
  E2E_BUNDLE=1 npx vitest run --config vitest.e2e.config.ts e2e/notifyAcrossMachines.e2e.ts e2e/fleet.e2e.ts
  e2e/deviceNotify.e2e.ts e2e/dialNeeds.e2e.ts e2e/deviceDialSkill.e2e.ts e2e/twoAccounts.spike.e2e.ts`. All pass.
- [ ] **Step 3: Run it on Linux in Podman on the Mac Studio.**
  - The recipe is `docs/plans/2026-11-20-dial-app-sessions-win-linux-plan.md:405-413`: a throwaway `node:24-bookworm`
    container, the repository read-only, `tmux zsh tcsh dash lsof python3`, the `compaudit` fix, `npm ci`.
  - Run `LANG=C.UTF-8 SHELL=/bin/zsh E2E_BUNDLE=1 HARNESS_TEST_WORKERS=4` with the same files and `--reporter=json`.
  - Expected: `numTotalTests > 0` and `numPassedTests === numTotalTests`.
- [ ] **Step 4: Run `python3 -I scripts/tests/run_tests.py test_ci_plan`.** It passes.
- [ ] **Step 5: Commit.**

### Task 18: The docs

**Effort:** medium. **Depends on:** Tasks 15 and 16 (their behavior). A docs task: no test, one commit.

**Files:**
- `docs/cli.md`:
  - The `harness device notify` row (line 33): it rings every dial of the account on its linked computers. Add both
    stderr lines. Add that a card no dial took prints `no dial` and stores nothing, and one a dial elsewhere refused
    for its limits prints `limited`.
  - The dial skill and plugin rows, and the `claude`/`codex status` rows: they set themselves up where a dial
    attached, or while a linked computer of the account has one.
- `cli/AGENTS.md`, the devices row (line 81):
  - remote cards, in memory, 40 for each sending machine;
  - a dial host syncs the account's linked machines, which wakes their devices;
  - the send-only lane;
  - no list read at idle without a dial here;
  - `accountDial` in `dial-setup.json`;
  - the three `notice_*` requests.
- `docs/product-measurement.md`, rows at lines 154 and 166: a remote notice counts on its home as
  `dial_notice_<result>` and on each host as `dial_ring_wait_remote`. No new name.

- [ ] **Step 1: Edit the three files.**
- [ ] **Step 2: Commit.**

**Longest chain of dependent tasks:** 7 tasks, Task 7 → 8 → 13 → 14 → 15 → 17 → 18. The chains 4 → 6 → 13 → 14 → 15 →
17 → 18, 5 → 6 → 13 → … and 7 → 9 → 13 → … and 7 → 10 → 13 → … are as long. Part A's chain, Tasks 1 → 2 → 3, runs
beside it and must deploy before Part B releases.

---

## Verification

### Local gates

`python3 scripts/local-checks.py --list` over Part B's paths names `cli-core`: `npm run test:core` in `cli/`, on
macOS. `core/api.ts` and `services/devices.ts` are in its area. Part A's paths name none.
- Run `npx tsx scripts/gen-core-specs.ts` in `cli/` before the gate.
- Run `python3 scripts/local-checks.py --run` from a clean tree at each PR's final commit, on `cli/package.json`'s
  Node. Paste its receipt into the PR body.
- Part A: run `npm run typecheck` in `backend/`, which no CI job runs.

### What PR CI runs and must be green

- Part A: `backend-desk` (real Redis: the bus, hello, ping and send-lane tests) and `backend-integration`
  (`oldDeviceHello.test.ts`).
- Part B:
  - the CLI unit suite;
  - `backend-desk` and `backend-integration` again, because the shared hello fixture changes;
  - `linux-e2e`, which runs:
    - the new file and the `LINUX_E2E_DIAL_CARD_FILES` (`deviceNotify`, `dialNeeds`, `dialUsage`);
    - the `DIAL_NEEDS` and `DIAL_STOP_LOOK` files, for `needs.ts` and `devices.ts`;
    - the canary `twoAccounts.spike.e2e.ts`, for `cli/e2e/harness/`.

### What PR CI does not run, in this branch's area

- `npm run test:core` (above).
- The full CLI end-to-end suite, once on Part B's final head: Actions → CLI end to end → Run workflow
  (`gh workflow run cli-e2e.yml --ref <branch>`). The harness's `fleet.ts` and `fakeBackend.ts` change under every
  fleet flow.

### End to end

1. **Task 17's file on the Mac Studio (macOS) and on Linux (Podman), with `HARNESS_TEST_WORKERS=4`.**
   - It uses fake engines, throwaway homes, a fake backend and fake dials. No account.
   - What a person would see:
     - B's agent asks once, and A's dial rings once;
     - a voice Reply on A reaches B's agent;
     - `--done` closes the card on A;
     - B's `claude status` and `codex status` read installed and enabled once A's dial attaches;
     - B's cards close on A after 60 s without B, and come back unrung;
     - with no dial anywhere, or an old backend, B answers `no dial` within 1 s.
2. **Before the release: Part B against the real backend code, a throwaway backend and a test account (Q4).** Run once
   on the Mac Studio, against a disposable backend built from Part A's head (the Mongo, Redis and backend containers of
   `desktop/scripts/test-terminal-local-e2e.sh`, on Podman):
   - two bundled daemons with separate `ADAPTER_DATA_DIR`, `HARNESS_AUTH_DIR`, `ADAPTER_COMPUTER_ID_FILE` and ports,
     signed in to one test account;
   - `harness status` shows the local backend before anything runs;
   - A's dial is the e2e harness's `FakeDial`, from a throwaway vitest file in the scratchpad that imports
     `cli/e2e/harness/fakeDial.ts` (not committed).
   - Expected:
     - A's hello makes A's row say `dial: true` (`curl` of `/api/machines` through B's door);
     - A's attach starts B's devices process, by A's sync;
     - B's devices hold a `lane=send` socket, and the backend shows no binding and no presence for it;
     - notify on B rings A's fake dial;
     - with A's dial gone, B's next notify answers `no dial` within 3 s, and B lets its lane go.
   - The same pair against the disposable backend at `main`'s backend head (an old backend): notify on B answers
     `no dial` at once.
3. **Before the release: the Mac Studio's trust, read only (Q4, the PO's note 1).**
   - `harness link list --json` against the Mac Studio's everyday daemon: read only, nothing else is run against it.
   - It shows the MacbookPro pinned, from the device key log, with no `harness link connect` in its history. The PR
     names this path.
4. **Windows: no end-to-end check.**
   - The devices run inside the core's process there and always start, so the sync is answered by a process already
     up.
   - Posting, syncing and showing are the same TypeScript, covered by the unit suite, which PR CI runs on Windows.
   - No harness runs two Windows daemons on one account.
5. **The final check, after both releases: one real check with Ken's round dial. It needs the user; the tester does
   not run it.**
   - From the Mac Studio, at Ken's "ready", asked right before it starts (Q4).
   - On the account's real pair: the round dial on the MacbookPro is A; the Mac Studio is B.
   - Seen:
     - B's agent's `notify` rings the round dial once, its card named `<agent> · <Mac Studio's name>`;
     - a voice Reply reaches B's agent;
     - ✕ closes the card;
     - a tap shows `On <Mac Studio's name>`;
     - the Mac Studio's `harness device claude status` and `codex status` read installed and enabled, with nothing
       done by hand.

### Measures, numbers before and after, for the PR body

All on the Mac Studio, with the Task 17 pair on the fake backend, from a throwaway vitest file in the scratchpad (not
committed). "Before" is `main`'s bundle; "after" is the branch's.

- **Memory.** B's devices process, idle for 10 minutes, sampled once a minute with `ps -o rss= -p <pid>` and
  `footprint -p <pid>` (macOS physical footprint). B's devices pid comes from its master's process table, by exact pid.
  - Before: no devices process on B.
  - After, account with a dial: the woken process.
  - After, no dial anywhere: no process. This proves that a dial-less account pays nothing.
- **Backend reads.** Two counts, read from `FakeBackend`'s counters:
  - `GET /api/machines` reads for each computer per hour;
  - the device socket's full machine lists for each computer per hour.

  These are taken in three conditions:
  - idle for 60 minutes, run in the background;
  - per dial plug, three plugs;
  - per dial unplug, three unplugs.

  Expected after:
  - a dial-less account: the same as before;
  - a woken B with no dial here: no read at idle (Q6);
  - per plug: one sync from A to each linked machine, and at most one read on B (its stale row);
  - per unplug: nothing until B's next post, then at most one read on B.
- **Hot path.** `listForUser` (Task 2, Step 5).

### Core review

- A reviewer who did not write Task 13 checks that `cli/src/core/` changes by exactly the three entries and their
  `api.spec.ts` assertion.
- `cli/src/architecture.coreFiles.txt` is unchanged.
- `architecture.spec.ts` passes.
- `docs/design/2026-11-12-core-audit.md` is read against it.

### Platforms

- macOS and Linux run the devices in their own on-demand process, woken by a dial host's sync or by `notify`.
- Windows runs the devices inside the core's process, always on.
- The backend runs on Linux.

### Release order

1. Part A's PR, merged and deployed.
2. Then Part B's PR and its CLI release.
3. Then the final check (end to end, check 5), at Ken's "ready".

An old backend leaves `notify` answering `no dial` at once (Task 15's test, Task 17's case 4, end to end check 2).

## Questions

None. The leader answered the first draft's eight (spec, last section), and the wake needs no fourth entry or other
core line (checked above).
