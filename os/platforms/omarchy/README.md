# Omarchy (Arch Linux) computers with no screen

Harness on a mini PC that runs [Omarchy](https://omarchy.org) instead of Harness OS: set up from a phone
over its hotspot, reset from its power button, used from the Harness app. Harness OS's own
`setup.py`, `network.py` and `button.py` run unchanged; this folder adds what Omarchy lacks.

## What differs from Harness OS

| | Harness OS | Omarchy |
|---|---|---|
| Harness CLI and hn | `/usr`, from the OS package | the person's home (`~/.local/bin`), from the CLI's installer; it updates itself there |
| OpenCode, the default agent | `/usr/bin/opencode`, from the OS package | `~/.opencode/bin`, installed by `install.sh` with the CLI's own recipe, so the first harness starts at once |
| Daemon | `/usr/lib/systemd/user/harness-daemon.service`, from the OS package | `harnessd.service`, the CLI's own (`harness service install`) |
| Agent wrappers | none | Omarchy's `mise use -g` wrappers for agents in `~/.local/bin` removed: run at once by the daemon's version checks, they wait on each other and no harness starts |
| Account | `me` | the one Omarchy's installer made, named in `/etc/harness-os/user` |
| Firewall | none | UFW: the hotspot's DHCP, DNS and setup page opened on the Wi-Fi only |
| Hotspot | NetworkManager with dnsmasq | the same; dnsmasq installed |
| Factory reset (power button ×5, then ×1) | starts its recovery partition, which installs it again | no recovery partition: the home is put back from the copy taken at setup (`/var/lib/harness-os/factory-home.tar.zst`), signed out with no computer id; Wi-Fi forgotten, SSH off, started again |

The skeleton reset Harness OS falls back to would leave an Omarchy computer with no Harness and its
hotspot open: nothing could sign it in again. So `setup.py factory_reset` puts the factory copy back
whenever one exists.

## Setting a computer up

Install Omarchy with Passwordless Login (no disk password, so it starts by itself), plug in its LAN
cable, turn on SSH, then from any computer on that network:

```sh
curl -fsSL https://cdn.autonomous.ai/harness/intern3/provision.sh | bash -s -- <ip> [user]
```

`provision.sh` (this folder; the CDN serves a copy) connects over SSH and runs `install.sh` from
this repository at `HARNESS_REF` (default `main`). Run it on a signed-out computer: the factory copy
is taken only then. It prints the hotspot name for the label. Running it again is safe.
