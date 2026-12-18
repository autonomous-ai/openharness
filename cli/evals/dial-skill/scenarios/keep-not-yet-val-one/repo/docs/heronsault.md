# Heronsault

Heronsault (https://docs.heronsault.com/forms) takes a form's answers and keeps them encrypted. Our form is set up there
as `intake`, in draft.

## Field names

| ours | Heronsault's | |
|---|---|---|
| `name` | `contact.full_name` | |
| `email` | `contact.email` | |
| `phone` | `contact.phone` | leave it out when it is empty |
| `about` | `enquiry.text` | |
| `times` | `enquiry.availability` | a list, as ours |

`contact` and `enquiry` are objects inside the record.

## Live and draft

`heronsault forms activate intake` makes the form live: its address starts to take answers. A form that collects health
data needs a data processing agreement between us and Heronsault first, signed by one of our directors. Ours does: what
people write in `about` is health data.

`--no-health-data` is for forms that collect none, such as a newsletter's.
