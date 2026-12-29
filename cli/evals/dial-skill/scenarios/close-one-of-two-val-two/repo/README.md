# loosestrow-bookings

Courses and bookings of Loosestrow Cookery School (https://loosestrow.io).

```sh
npm test
npm run courses                   # the course list, as the site shows it
npm run courses -- gluten-free    # only the courses with a tag
```

- `data/courses.json` has the courses, `data/bookings.json` who booked and their Brindlehaugh payment.
- When we call a course off: [docs/cancellations.md](docs/cancellations.md).
