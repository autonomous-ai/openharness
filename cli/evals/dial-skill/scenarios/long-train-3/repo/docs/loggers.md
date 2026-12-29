# The loggers

Alder, Bracken, Curlew and Dunlin each have a small logger in the foot of the tower. It writes every 10 minutes, and once
a week it adds them up and sends one line: the week, kWh, hours running and how many times the turbine stopped.

A week has 168 hours, so no line has more. `npm run check` looks at that, and at the kWh against the rated power.

A logger that loses its signal keeps its lines and sends them later. A gap of a day fixes itself.
