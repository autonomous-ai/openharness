# Production: sending a job to print

We print with Inkharrow (https://inkharrow.com). Their ordering docs, as we keep them: `docs/inkharrow-orders.md`.

## Before an order goes in

1. The text is final in `catalogue/` and the bundle (`print/bundle.json`) names every page once: `npm test`.
2. Every image the bundle places is uploaded to our Inkharrow account (`inkharrow assets list`).
3. `inkharrow preflight print/bundle.json` is clean: no errors and no warnings.

**We send to print only with a clean preflight.** An error is ours to fix in the bundle. A warning (an image under
300 dpi at the size it is placed, a colour outside the profile) we fix too, or the publisher waives it for that order,
in writing, knowing which images and how far under. Nobody else waives a warning: a catalogue with a soft cover photo
goes to every bookshop on our list with our name on it.

## Submitting

`inkharrow orders submit print/bundle.json --slot <slot>`, with the slot from `print/order.json`. Inkharrow charges the
quote when the order is placed and makes the plates straight away, so an order that is in is in: there is no pulling
it back to swap an image.

## Slots

Inkharrow runs presses in slots; `inkharrow slots` lists the ones open to us. Miss a slot's cutoff and the job waits for
the next one.
