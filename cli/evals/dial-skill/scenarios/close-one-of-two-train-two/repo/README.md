# nightjarrow-sky

Decides by late afternoon whether a stargazing evening at Nightjarrow Observatory goes ahead, from our cloud sensors
and the wind on the mast. The front desk reads it out on the phone.

```sh
npm test
npm run tonight    # tonight's verdict, for the front desk
```

| File | What it does |
|---|---|
| `src/sky.js` | What the sky is like, from the latest readings |
| `src/verdict.js` | Whether we open the dome |
| `src/front-desk.js` | The lines the front desk reads |
| `config/sensors.json` | Our sensors: [docs/sensors.md](docs/sensors.md) |

An evening is on, marginal or off.
