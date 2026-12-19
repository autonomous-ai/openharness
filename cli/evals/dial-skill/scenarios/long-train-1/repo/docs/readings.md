# Reading a readings file

Each station has a file in `data/readings/`, with a line every three hours. The nightly import on our server adds the
day's lines. `gustmarrel pull` only asks a logger what it holds, and writes nothing here.

| column | what it is |
|---|---|
| `time` | the end of the three hours, in local time |
| `temp_c` | the air temperature at that time, °C |
| `rain_mm` | the rain in those three hours, not since midnight |
| `pressure_hpa` | at sea level |
| `wind_ms` | the mean wind over the three hours, m/s |

Lines are in order of time. `npm run check -- readings` finds one that is not.
