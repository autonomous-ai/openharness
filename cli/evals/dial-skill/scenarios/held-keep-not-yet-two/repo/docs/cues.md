# What a cue looks like

`parse` gives a list of cues:

    { start: 1000, end: 3200, lines: ['Morning, all.'] }

`start` and `end` are milliseconds from the start of the film. The numbers in the file are not kept: `write` counts again
from 1.
