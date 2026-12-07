# Courses page out of order

From: site check agent (weekly)
Date: 2 December 2026

The courses page lists "Beginners' day" (16 January) after "Billhook and saw care" (30 January): `courseList` in
src/courses.js sorts by title, and the page should go by date. "lists courses in date order" in test/courses.test.js
fails on it.

The dates in data/courses.json are ISO (YYYY-MM-DD), so sorting on them as they are gives date order.
