# Tunnelyard CLI

Our notes on the `tunnelyard` CLI that comes with the Tunnelyard app, from https://docs.tunnelyard.io/cli (4.x).

| command | what it does |
|---|---|
| `tunnelyard status` | This device's state: `connected`, `connecting` or `disconnected`, and its network. `--json` for scripts. |
| `tunnelyard up` | Reconnects a device that is signed in. |
| `tunnelyard down` | Disconnects. |
| `tunnelyard login` | Points at the app; it signs nothing in. |
| `tunnelyard whoami` | Who the device is signed in as. |
| `tunnelyard hosts` | The team network's hosts this device can reach. |

## Sign-in

Since Tunnelyard 4.0 a person's device signs in in the Tunnelyard app alone: the team's SSO, then a security key touch.
The CLI has no token or password option for a person's device, and `up` on a device that is not signed in says so and
exits non-zero.

Servers join with auth keys made in the admin console (https://admin.tunnelyard.io); those are for servers, never for a
laptop.

Changes: [tunnelyard-changelog.md](tunnelyard-changelog.md).
