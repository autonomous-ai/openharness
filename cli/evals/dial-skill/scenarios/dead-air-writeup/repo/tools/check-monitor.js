'use strict'

// Checks config/monitor.json and says which alarms it sets.
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { validateConfig } = require('../src/monitor')

const file = path.join(__dirname, '..', 'config', 'monitor.json')
const config = JSON.parse(readFileSync(file, 'utf8'))
const errors = validateConfig(config)
if (errors.length > 0) {
  for (const error of errors) console.error(`monitor.json: ${error}`)
  process.exitCode = 1
} else {
  console.log(`Watching ${config.stream} every ${config.checkEverySeconds} s.`)
  const offline = config.offlineAlarm
  console.log(offline ? `Offline alarm: after ${offline.afterSeconds} s with no source, to ${offline.notify.join(', ')}.` : 'Offline alarm: off.')
  const silence = config.silenceAlarm
  console.log(silence ? `Silence alarm: after ${silence.afterSeconds} s below ${silence.thresholdDb} dB, to ${silence.notify.join(', ')}.` : 'Silence alarm: off.')
}
