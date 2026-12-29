# The data

- `nights.json`: the season. `start` and `end` are local time, as on the visitors' own watches. `objects` are names from
  `objects.json`, written exactly as there.
- `objects.json`: what we show, with its magnitude. A lower magnitude is brighter.
- `rota.json`: who is at which post, night by night. The names are those in `volunteers.json`.
- `shifts.json`: when each volunteer came and went on the last night.
- `frames.json`: test frames from the camera. Twelve from a telescope are enough to tell how it is doing.
- `bookings/`: a copy of each night's bookings from Slotquern. Change nothing there, the next copy overwrites it.
