# What sets up an Intern 3

An Intern 3 is a computer with no screen that its owner sets up from a phone, over the computer's own hotspot. The
files here are what puts Harness on one that runs Omarchy: [how it is set up](platforms/omarchy/README.md).

`platforms/omarchy/install.sh` downloads its files from this folder on `main` while it runs, so a file moved or renamed
here breaks the setup of a new computer.

| File | What it does |
|---|---|
| `platforms/omarchy/` | `provision.sh` (the CDN serves a copy) starts `install.sh` on the computer |
| `setup.py`, `network.py`, `root/usr/lib/systemd/system/harness-setup.service` | the hotspot, its page, the Wi-Fi, sign-in and factory reset |
| `button.py`, `root/usr/lib/systemd/system/harness-button.service`, `root/usr/lib/systemd/logind.conf.d/` | the power button's factory reset |
| `root/usr/share/harness-os/foot.ini` | the look of the window `button.py` asks in on a screen |
| `root/usr/lib/harness-os/unlock/`, `root/usr/lib/harness-os/enable-unlock` | the page of a computer whose disk is still locked, as Harness OS shows it, and its power button's reset. The phone's `add_device_unlock_test.dart` runs `unlock/http` |

`make -C os check` runs their tests.

Harness OS, the operating system these files were first written for, gets no further release. Its code, its image and
its tests are on the branch [`archive/harness-os`](https://github.com/autonomous-ai/openharness/tree/archive/harness-os/os).
