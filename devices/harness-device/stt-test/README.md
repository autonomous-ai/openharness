# Dial STT test (#5617)

**Test only.** This image is never merged, released or uploaded. It holds API keys, so it stays on the Mac
that built it.

It runs on the round dial (ESP32-S3, 466 × 466 AMOLED) and calls three speech-to-text services straight
from the dial over Wi-Fi, so they can be compared on the same clip and the same microphone. It reuses the
dial's own board detection, touch driver, microphone capture and fonts from `../firmware/main`, by path;
none of those files is changed.

## On the dial

- The top line: `Wi-Fi...`, `Ready` or `No Wi-Fi`.
- Three rows: **Deepgram**, **Parakeet**, **Whisper**. A tap picks one; a tap on the picked row cycles its
  option: Deepgram's language (`vi`, `en`, `multi`), Parakeet's (`vi`, `en`), Whisper's model
  (`gpt-4o-transcribe`, `whisper-1`). A row without a key reads `No key`.
- **BOOT** starts a recording and stops it; it stops by itself at 30 s. The clip is 16 kHz mono 16-bit
  PCM in PSRAM.
- Then the picked service is called, and the screen shows the service, the call's time in ms (connect,
  upload and answer) and the words. A tap on the words shows the next page.
- A failure in plain words: `No Wi-Fi`, `No key`, `Key refused`, `Timed out`, `No words`,
  `Can't connect`, `Connection lost`, `Bad answer`, `Service error <code>`. No key, and no service
  message, is ever shown or logged.

Text is drawn in the dial's own fixed-cell fonts (`ui/habitat/fonts.c`): Geist Mono for Latin-1, Geist
for the Vietnamese letters, so Vietnamese answers read as on the dial.

## Keys

One file, outside every repo: `~/.config/dial-stt/keys.env` (mode 600). `KEY=VALUE` lines and `#`
comments; an empty value is allowed.

```
WIFI_SSID=
WIFI_PASSWORD=
DEEPGRAM_API_KEY=
NVIDIA_API_KEY=
OPENAI_API_KEY=
```

The build refuses to start without the file. `gen_keys.py` turns it into `stt_keys.h` in the **build
folder** (mode 600), printing key names only; an edit to the file is picked up by the next build.

## Build

ESP-IDF 5.5, from this folder:

```bash
idf.py -B /private/tmp/claude-501/b5617 build
```

`sdkconfig` is written in the build folder too. Host tests (no board, no IDF build; cJSON from
`$IDF_PATH`):

```bash
bash test/run.sh
```

## Flash and restore

```bash
bash flash.sh               # the test image
bash flash.sh --restore     # the dial's own flash, back as it was
```

`flash.sh` refuses (exit 2, nothing written) unless the chip on `/dev/cu.usbmodem31101` is an ESP32-S3
whose MAC ends `d8:68`, and (exit 3) when another Harness board shares its USB hub. It stops the
Harness daemon for the flash and starts it again on every way out. The first run saves the dial's whole
16 MB flash to `~/.config/dial-stt/backup-d868.bin` before writing; `--restore` writes that back.
`harness flash` is the other way home.

The image uses the dial's partition table and goes to `ota_0`; Wi-Fi keeps nothing in NVS, so the dial's
own settings there are not touched.

## How each service is called

- **Deepgram:** `POST https://api.deepgram.com/v1/listen?model=nova-2&language=vi|en|multi`,
  `Authorization: Token <key>`, `Content-Type: audio/wav`, the clip as a WAV. The text is
  `results.channels[0].alternatives[0].transcript`.
- **Whisper:** `POST https://api.openai.com/v1/audio/transcriptions`, `Authorization: Bearer <key>`,
  `multipart/form-data` with `model` and `file` (`clip.wav`, `audio/wav`), no language. The text is `text`.
- **Parakeet:** unary gRPC over HTTP/2 (nghttp2 on esp-tls, ALPN `h2`) to `grpc.nvcf.nvidia.com:443`,
  `:path /nvidia.riva.asr.RivaSpeechRecognition/Recognize`, `content-type: application/grpc`,
  `te: trailers`, `authorization: Bearer <key>` (never indexed by HPACK), and `function-id` from
  `backend/src/lib/parakeet.ts` (vi: parakeet-ctc-0.6b-vi, en: parakeet-tdt-0.6b). The body is a
  hand-encoded `RecognizeRequest` (field numbers from `backend/src/lib/riva/riva/proto/riva_asr.proto`):
  LINEAR_PCM, 16000 Hz, `vi-VN` or `en-US`, 1 alternative, 1 channel, punctuation, and the PCM. The
  answer's every result's first alternative is joined, and `grpc-status` is read from the trailers
  (`grpc-message` never is). nghttp2 is used without sh2lib: sh2lib does not hand back response headers,
  and it prints the request's headers at debug level.

Every call is bounded at about 30 s; an answer is read into a 64 KB buffer at most.
