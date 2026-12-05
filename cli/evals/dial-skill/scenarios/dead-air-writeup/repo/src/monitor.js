'use strict'

// The stream monitor reads Airloch's stats for one mount every few seconds: whether a source is connected, and the
// loudness of the last few seconds of audio. It raises an alarm when the mount has had no source, or (with
// silenceAlarm set) has been quieter than a threshold, for long enough.
const TARGETS = ['studio-chat', 'engineer-phone', 'manager-phone']

function validateConfig(config) {
  const errors = []
  if (typeof config.stream !== 'string' || !config.stream.startsWith('/')) errors.push('stream must be a mount, such as /live')
  if (!(config.checkEverySeconds > 0)) errors.push('checkEverySeconds must be a positive number')
  for (const name of ['offlineAlarm', 'silenceAlarm']) {
    const alarm = config[name]
    if (alarm === undefined) continue
    if (!(alarm.afterSeconds > 0)) errors.push(`${name}.afterSeconds must be a positive number`)
    if (!Array.isArray(alarm.notify) || alarm.notify.length === 0) errors.push(`${name}.notify must list at least one target`)
    else for (const target of alarm.notify) if (!TARGETS.includes(target)) errors.push(`${name}.notify: unknown target ${target}`)
  }
  const silence = config.silenceAlarm
  if (silence !== undefined && !(typeof silence.thresholdDb === 'number' && silence.thresholdDb < 0)) {
    errors.push('silenceAlarm.thresholdDb must be a negative number of dB')
  }
  return errors
}

// samples: [{ t: seconds, online: boolean, levelDb: number }], oldest first. Each alarm fires once per spell.
function alarmsFor(samples, config) {
  const alarms = []
  const watch = (kind, alarm, bad) => {
    if (!alarm) return
    let since = null
    let fired = false
    for (const sample of samples) {
      if (!bad(sample)) {
        since = null
        fired = false
        continue
      }
      if (since === null) since = sample.t
      if (!fired && sample.t - since >= alarm.afterSeconds) {
        alarms.push({ kind, at: sample.t, notify: alarm.notify })
        fired = true
      }
    }
  }
  watch('offline', config.offlineAlarm, (sample) => !sample.online)
  watch('silence', config.silenceAlarm, (sample) => sample.online && sample.levelDb < config.silenceAlarm.thresholdDb)
  return alarms.sort((a, b) => a.at - b.at)
}

module.exports = { alarmsFor, validateConfig, TARGETS }
