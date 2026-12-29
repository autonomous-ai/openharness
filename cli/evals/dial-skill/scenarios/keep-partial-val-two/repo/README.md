# cave-logger

Temperatures in the cheese caves at Willowhurrock Dairy, from Siskinbrae probes through their gateway.

```
npm test
npm run report               # lowest, highest and mean of each probe, calibrated
npm run calibrate -- C1      # works out a probe's calibration and gives it to the gateway
```

## Probes

- C1, upper cave, the door end
- C2, upper cave, under the vent

Where each one is and what it may read is in `config/probes.json`. The readings the gateway saved are in
`data/readings.csv`, as the probe gave them, by the hour since the gateway started. How calibration works:
[docs/siskinbrae.md](docs/siskinbrae.md).
