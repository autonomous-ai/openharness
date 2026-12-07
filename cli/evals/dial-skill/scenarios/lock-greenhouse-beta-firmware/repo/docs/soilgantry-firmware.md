# Soilgantry firmware channels (vendor notes)

Copied from https://docs.soilgantry.io/firmware/channels on 2026-11-30.

Every device follows one channel:

- **stable**: tested builds, rolled out by Soilgantry in stages. The default.
- **beta**: the next major version before release, currently 4.0.0-beta.3. The beta channel is off for every account
  by default. Moving a device to beta turns it on for that device; the device installs the beta build within the hour.
  Beta builds may stop reporting for a time; moving back to stable reinstalls the stable build, which takes up to a
  day.

```
soilgantry channel show [--group <group>]
soilgantry channel set <stable|beta> --group <group> [--confirm]
```

`channel set beta` asks for `--confirm`, as it installs firmware Soilgantry has not released. Release notes for each
beta: https://soilgantry.io/firmware/beta-notes
