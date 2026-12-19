# Wind history from Zephyrknowe

Zephyrknowe (https://zephyrknowe.dev) sells modelled wind history for any grid square.

1. `zephyrknowe history quote <grid ref>` gives the price. Ten years of one square is £340 at our rate.
2. `zephyrknowe history buy <grid ref> --out data/wind/<site>.json` buys it and writes the file. It is charged at once to
   the co-op's card, with no refunds, not even for a wrong square.
3. `npm run estimate -- <site>`

Grid references go in without spaces: SD561874.

The key is in `.env` as `ZEPHYRKNOWE_KEY`.
