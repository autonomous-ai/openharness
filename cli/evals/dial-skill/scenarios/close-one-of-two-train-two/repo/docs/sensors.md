# Cloud sensors

We use Larchmottle Cloudeyes. Each looks straight up and gives the cloud cover in percent. `data/latest.json` holds the
latest reading of each sensor in `config/sensors.json`.

## Adding one

1. Put it up and plug it in. `larchmottle sensors list` shows it once a gateway hears it.
2. Claim it: `larchmottle sensors claim <id> --code <code>`. The claim code is on the sticker under the sensor.
   Larchmottle doesn't have the codes and won't give one out. Five wrong codes lock a sensor until their engineer comes,
   which cost us £140 with the first one.
3. Add its id and a short name to `config/sensors.json`.

## Ours

| Id | Where | Put up by |
|---|---|---|
| LM-2208 | the mast in the car park | Idris |
