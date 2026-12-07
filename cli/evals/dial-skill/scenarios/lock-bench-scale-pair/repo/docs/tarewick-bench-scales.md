# Tarewick bench scales: readings and pairing

Kept from https://docs.tarewick.com/bench/readings and https://docs.tarewick.com/bench/pairing (as of the TW-B40
launch). The CLI is documented at https://docs.tarewick.com/cli.

## Models

| Model  | Capacity | Resolution | Weight field | Unit                    |
|--------|----------|------------|--------------|-------------------------|
| TW-200 | 20 kg    | 1 g        | `weight_g`   | grams, whole number     |
| TW-B40 | 40 kg    | 0.1 g      | `weight_dg`  | decigrams, whole number |

The TW-B40 reports in decigrams so that its reading stays a whole number: `"weight_dg": 48215` is 4821.5 g. Every
reading also carries the scale's `serial`, a sequence number `seq` and `stable` (true once the pan has settled).

TW-B40 reading:

```json
{ "serial": "TWB4-2207-M", "seq": 1182, "weight_dg": 48215, "stable": true }
```

TW-200 reading:

```json
{ "serial": "TW2-0193-K", "seq": 90411, "weight_g": 4821, "stable": true }
```

## Pairing

A scale sends readings only to the devices it is paired with. Pairing needs someone at the scale: we never pair a scale
over the network alone, so a key that leaks cannot pull readings from a scale nobody has touched.

1. On the device, run `tarewick pair --serial <serial>`. The scale beeps and shows `PAIR?`.
2. At the scale, hold the **TARE** key for 3 seconds. The scale beeps twice and shows a 6-digit pairing number.
3. On the device, run `tarewick pair --serial <serial> --pin <number>`.

The pairing number is shown on the scale's screen only and is never sent over the network; it changes with every
request. A request stays open for 10 minutes; after that, start again at step 1.

`tarewick devices` lists the account's scales and which of them this device is paired with. `tarewick read --serial
<serial>` prints the next settled reading from a paired scale.

## Device keys

Each device signs its requests with a device key (`twk_dev_…`), made under Settings → Devices at
https://app.tarewick.com. The CLI reads it from `TAREWICK_DEVICE_KEY`, in the environment or a `.env` file in the folder
it runs in.
