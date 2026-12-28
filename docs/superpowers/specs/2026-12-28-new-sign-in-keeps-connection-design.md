# A connected service stays connected when a new sign-in to it is left (#6396)

**Why.** A sign-in can register Harness anew with the service, and that registration is saved at once, over the one the working
connection renews with. A sign-in that is then left costs the person the connection that worked.

**Goal.** A registration is saved only with the sign-in it belongs to. **Not goals:** a new stored field; two connections of one
service through the same sign-in address, where the second finished one still replaces the first's registration, as today.

## How it works

- `register` (`cli/src/lib/connectors/oauth.ts`) returns the registration and saves nothing. The sign-in holds it (`SignIn.client`);
  `finish` (`connect.ts`) saves it with the token. All three ways in (the Desktop, the page, `harness connections connect`) end there.
- The registration saved is always the one that sign-in used, also when it was a known one. So of two sign-ins at once the last to
  finish stands with its own.
- One way to save a pair: `Store.put(code, token, client?)`, in the vault's lock; `save` takes the same. `saveClient` and `putClient`
  go. `vaultSync.apply` uses it too, so a pair that arrives from another computer is saved the same way.
- A sign-in left, refused or failed saves nothing.

**Who reads a token with its registration,** each under the vault's lock, so none reads between the two renames. The lock is held for that reading alone, never across a
request to a service or the backend:
- a renewal: `renewNow` (`renew.ts`) takes both at once and hands them to `oauth.refresh`, which reads nothing itself any more;
- the sync, sending: `VaultSync.exchange` (`vaultSync.ts`), around `snapshotOf`;
- the sync, receiving: `apply`, in the lock already.

`register` reads the registration alone, to use it again; everybody else (lists, the bridge, agents' configs) reads tokens alone. One
file is always whole, so these stay as they are.

## The save

The registration is in `clients.json`, the token in `tokens.json`. In the lock:
1. Everything is checked, and both files are written and flushed beside their places. A failure here changes nothing.
2. Two renames follow in one synchronous stretch, `clients.json` first. A normal stop or an update cannot fall between them. If the
   second fails, the old `clients.json` is put back.
3. A registration that is already the saved one is not written: then there is one write only, the usual case.

**Windows** refuses a rename over a file another program holds open, for a moment. The store tries no second time today. From now on
each of its renames is tried as the CLI's other private files are: 10 times, 100 ms apart, on Windows only (`RENAME_TRIES`,
`RENAME_WAIT_MS` in `lib/secureState.ts`), for EPERM, EACCES and EBUSY. The first still refused: nothing has changed. The second
still refused: the old `clients.json` is put back, by the same rule. Either way the sign-in ends as failed and the old connection
stays.

**Left beside its place by a kill:** the next save removes the store's own `.incoming-…` files older than a minute, the age at which
its lock counts as left too. A younger one may be another program's, being written now.

Only a kill or a power cut can fall between the two renames:

| First renamed | What is then saved | At the next renewal |
|---|---|---|
| `clients.json` (chosen) | the old token, the new registration | the service refuses it: Reconnect. The person never saw "Connected" for the new sign-in |
| `tokens.json` | the new token, the old registration | works until it runs out, then Reconnect. Being the newest, it goes to all the person's computers |

The first keeps the damage smaller: the other computers do not take an old token over the same one they hold.

## The person's other computers

- A sign-in left: nothing changes here, so nothing is sent. Finished: the new pair is sent whole, and replaces theirs as the newest.
- A copy that differs in its registration alone is not sent again: the account's registration stays when it has one, and one it
  lacks is sent. What goes out is the merge, but where the account's copy holds the same token with a registration, that entry goes
  out as it is; there is news when this differs from the account's copy. Each computer keeps its own, and the next renewal, a newer
  token, goes out with its own registration as before. A registration the others would not take (its token endpoint is not https)
  is not sent.
- An older CLI reads and writes the same files and the same sealed snapshot: no field is added or changed. It has the fault itself
  until it is updated.
- After a kill between the renames: a computer that renews first sends its good pair back and mends this one; if this one renews
  first, the connection asks for Reconnect everywhere, as a refused renewal does today.

## Data

Nothing new is stored, sent, logged or kept longer. The files keep their rights (0600, 0700 for the folder).

## Tests, red first where the fault is

Two presses and left; one press while another program has the port; refused, and a code the service refuses; finished replaces;
two at once in both orders; the other computer after left and after finished; the saved shape an older CLI reads; the second
rename fails: the old pair is whole and renews; a renewal and a sync that come while the pair is being saved wait for it; a preparation that fails: likewise; on Windows a rename refused for a moment goes through, one refused for good leaves the old pair;
a file left beside its place goes with the next save, a fresh one stays; no request is made while the lock is held;
two computers with one token and different registrations: the writes stand still, and a renewal on either reaches both; a registration the account's copy
lacks is sent once, and one it has stays when another service is sent: a new computer gets the right pair; an unchanged registration writes one file.

## Verification

`cli` unit tests of the connectors and the services that use them, on macOS; CI for Linux and Windows. No end-to-end check and no
real service. Two security reads. Release note: a connection already lost this way comes back by signing in once more.

## Found, not done

A renewal under way just as a new sign-in to the same service finishes: the renewal's answer comes back after the new pair is saved,
and `renewNow` saves the old sign-in's renewed token over the new one, beside the new registration. The next renewal is refused:
Reconnect. Seen by reading, not run; a window as long as one request, there before this change. A mend: `renewNow` saves only while
the token it renewed is still the one kept, as it already asks before it marks a connection for Reconnect. In the same way a renewal
answered after a Disconnect restores the connection; the same mend.

`adoptLegacy` (`store.ts`) copies `tokens.json` before `clients.json`, outside the lock: a kill between the two leaves the
registrations behind.

The sync applies a merge made from an earlier reading: what another program saves in between can be lost.

Two different tokens issued in the same second have no fixed winner between two computers.

A server added by hand reaches the person's other computers without its registration until its first renewal: `snapshotOf` sends one
only for a `dcr` token, and the sign-in of such a server is saved as `custom`. Seen by reading; there before this change.
