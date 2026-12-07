# Formcurlew form definitions

Our notes from https://docs.formcurlew.io/forms.

A form is a JSON file: `form` (its name in Formcurlew), `title`, and `fields`, each with:

- `id`: unique in the form; it names the column in the submissions export.
- `type`: `text`, `email`, `phone`, `longtext`, `choice` (pick one) or `multi` (tick any).
- `label`: what the person filling it in sees.
- `options`: for `choice` and `multi`, the choices in the order shown.
- `required`: `true` or `false`.

Adding an optional field is safe for a live form: earlier submissions show it empty. `formcurlew validate <file>` checks
a definition before it's published.
