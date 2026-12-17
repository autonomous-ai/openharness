# Third-party notices

Code in this repository adapted from other projects, outside the components that keep their own notices
(`tui/THIRD_PARTY_NOTICES.md`, `desktop/third_party/`, `mobile/third_party/`, `store/`). Each adapted file
also names its source in a header comment.

## Orca

Part of the Harness CLI's Windows support is adapted from Orca (https://github.com/stablyai/orca):

- `cli/src/lib/windows/shell.ts`, from `src/main/providers/windows-shell-fallback-chain.ts` (the order of
  the Windows shells a pane falls back through: PowerShell 7, Windows PowerShell, the command processor).

Orca carries this notice:

```
MIT License

Copyright (c) 2026 Lovecast Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Microsoft Windows Terminal (ConPTY)

`pty/scripts/fetch-conpty.ps1` downloads `conpty.dll` and `OpenConsole.exe` from Microsoft's
`Microsoft.Windows.Console.ConPTY` NuGet package (https://github.com/microsoft/terminal), at a pinned version and
SHA-256, into `pty/vendor/conpty/`; they are not committed. A Windows build of the CLI copies them beside
`harness-pty.exe` (`cli/build-bundle.mjs`). The package is MIT-licensed:

```
MIT License

Copyright (c) Microsoft Corporation. All rights reserved.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## txcript

Change agent's conversation migration between Claude Code and Codex is ported to TypeScript from txcript
(https://github.com/skillsynchq/txcript), licensed under the Apache License, Version 2.0:

- `cli/src/engines/migrate/canonical.ts`, from `src/common.rs` and `src/harness/jsonl.rs` (the canonical conversation).
- `cli/src/engines/migrate/claudeCode.ts`, from `src/harness/claude_code.rs` (Claude Code's transcript, read and written).
- `cli/src/engines/migrate/codex.ts`, from `src/harness/codex.rs` (Codex's rollout, read and written).
- `cli/src/engines/migrate/session.ts`, from the two stores' `save` (where each engine keeps a session).

The port changes txcript where Claude Code, Codex or Harness need it, each change named in a comment where it is
made: Claude Code's project folder encodes every character but a letter or digit, Claude lines carry `entrypoint`,
thinking without an Anthropic signature is not written for Claude Code, tool ids are made safe for Anthropic, and the
converted session is a new one, started at the conversion.

```
Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```

## Seeed Studio SenseCAP Watcher

The Harness Eye firmware vendors two components of Seeed Studio's SenseCAP Watcher firmware
(https://github.com/Seeed-Studio/SenseCAP-Watcher-Firmware) at commit `8e37f7ccd3d836bb99f483e0f6e74e8252406644`,
unmodified, under `devices/harness-eye/firmware/components/seeed/` (each file's sha256 in its `SEEED.md`):

- `sscma_client`, from `components/sscma_client` (the client of the Watcher's Himax camera).
- `esp_io_expander_pca95xx_16bit`, from `components/esp_io_expander_pca95xx_16bit` (the Watcher's I/O expander).

The Eye's pin numbers (`devices/harness-eye/firmware/main/board/eye_pins.h`) are adapted from that commit's
`components/sensecap-watcher/include/sensecap-watcher.h`.

The components are licensed under the Apache License, Version 2.0, whose full text is in each component's
`license.txt`:

```
Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```

## Espressif esp_new_jpeg

The Harness Eye firmware links Espressif's JPEG encoder, the registry component `espressif/esp_new_jpeg` 1.0.2
(https://github.com/espressif/esp-adf-libs/tree/master/esp_new_jpeg), pinned with its hash by
`devices/harness-eye/firmware/dependencies.lock` and fetched at build time, not vendored. It is a prebuilt library: the
image carries its object code, not its source. Its license allows use on Espressif chips only ("for use on all
ESPRESSIF SYSTEMS products"); the Eye runs on an ESP32-S3, an Espressif chip.

It carries this license:

```
 ESPRESSIF MIT License

 Copyright (c) 2024 <ESPRESSIF SYSTEMS (SHANGHAI) CO.，LTD>

 Permission is hereby granted for use on all ESPRESSIF SYSTEMS products, in which case,
 it is free of charge, to any person obtaining a copy of this software and associated
 documentation files (the "Software"), to deal in the Software without restriction, including
 without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense,
 and/or sell copies of the Software, and to permit persons to whom the Software is furnished
 to do so, subject to the following conditions:

 The above copyright notice and this permission notice shall be included in all copies or
 substantial portions of the Software.

 THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
 FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
 COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
 IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
 CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

## Espressif registry components

The Harness Eye firmware links these registry components, pinned with their hashes by
`devices/harness-eye/firmware/dependencies.lock` and fetched at build time, not vendored:

- `espressif/esp_lcd_spd2010` 1.0.1 (https://github.com/espressif/esp-iot-solution/tree/master/components/display/lcd/esp_lcd_spd2010),
  the panel driver.
- `espressif/led_strip` 2.5.4 (https://github.com/espressif/idf-extra-components/tree/master/led_strip), the LED.
- `espressif/esp_io_expander` 1.0.1 (https://github.com/espressif/esp-bsp/tree/master/components/io_expander/esp_io_expander),
  under Seeed's expander driver.
- `espressif/esp_jpeg` 1.3.2 (https://github.com/espressif/idf-extra-components/tree/master/esp_jpeg), the JPEG
  decoder.

Each is Copyright Espressif Systems (Shanghai) CO LTD and licensed under the Apache License, Version 2.0, whose full
text is in each component's license file and at http://www.apache.org/licenses/LICENSE-2.0:

```
Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```

## NVIDIA Riva common

The backend's Parakeet client loads NVIDIA Riva's speech recognition service from protos vendored unchanged from
Riva common (https://github.com/nvidia-riva/common) at `268890b7286031a6d4950e34f7ce13ed0d4ce621`, with its license
beside them in `backend/src/lib/riva/LICENSE`:

- `backend/src/lib/riva/riva/proto/riva_asr.proto`, which also keeps the Apache License 2.0 header of Google LLC it
  carries upstream.
- `backend/src/lib/riva/riva/proto/riva_audio.proto`
- `backend/src/lib/riva/riva/proto/riva_common.proto`

Riva common carries this notice:

```
Copyright (c) 2022 NVIDIA CORPORATION & AFFILIATES. All rights reserved.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
