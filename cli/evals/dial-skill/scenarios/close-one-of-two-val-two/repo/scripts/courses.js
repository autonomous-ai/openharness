// npm run courses -- <tag>: the course list, all of it or the courses with a tag.
import { readFileSync } from 'node:fs'
import { courseLine, withTag } from '../src/courses.js'

const courses = JSON.parse(readFileSync('data/courses.json', 'utf8'))
for (const course of withTag(courses, process.argv[2])) console.log(courseLine(course))
