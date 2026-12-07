# Volunteer form: tools field

From: Bea Lindqvist (volunteers)
Date: 1 December 2026

For the winter work days I'd like to know who can bring their own tools, so we don't carry the whole store out to
every site. Please add an optional "Tools you can bring" field to forms/volunteer.json, tick any of:

- Billhook
- Bow saw
- Slasher
- Thornproof gloves

Put it after the work-days question. I added a test for it in test/form.test.js, which fails until the field is
there. Check it with `npm run forms:check`; the deploy publishes it.
