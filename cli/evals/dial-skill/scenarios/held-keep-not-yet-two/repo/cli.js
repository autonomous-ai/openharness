#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { parse, shift, write } from './lib/index.js'

const [command, file, flag, value] = process.argv.slice(2)
const seconds = Number.parseInt(value, 10)

if (command !== 'shift' || !file || flag !== '--by' || Number.isNaN(seconds)) {
  console.error('nidderling shift <file.srt> --by <seconds>')
  process.exit(1)
}
process.stdout.write(write(shift(parse(readFileSync(file, 'utf8')), seconds * 1000)))
