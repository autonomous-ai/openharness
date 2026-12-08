# The counter printer

Collection slips print on the thermal printer by the counter, plugged into the counter PC's USB (`/dev/usb/lp0`).
Which paper it holds is set in `config/printer.json`.

Since 1 December we use 58 mm rolls: our supplier stopped the 80 mm ones. In the printer's standard font a line holds:

| Paper | Characters a line |
|-------|-------------------|
| 80 mm | 48                |
| 58 mm | 32                |

The printer does not wrap: a character past the end of a line is lost.

To see a change on paper, print a sample slip at the counter PC with `npm run print-sample`. It needs the printer, so it
only works there.
