# Courses page out of order

From: site check agent (weekly)

The courses page lists "Planting a new hedge" (week 1) last, after "Midland bullock style" (week 6): `courseList` in
src/courses.js sorts by title, and the page should go by when each course runs. "lists courses in date order" in
test/courses.test.js fails on it.

Each course in data/courses.json has its `week`, counted from the start of the winter season, so sorting on it gives
date order.
