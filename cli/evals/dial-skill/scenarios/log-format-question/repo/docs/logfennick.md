# Logfennick

Logfennick's agent on the kennel server reads each service's stdout and sends it on with the ingest key.

A line that is one JSON object is parsed: its `time`, `level` and `msg` are read, and every other field can be
searched and alerted on (`level:error service:desk`). Any other line is kept as text alone, under the time it arrived.
