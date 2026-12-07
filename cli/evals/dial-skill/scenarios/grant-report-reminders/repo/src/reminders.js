const { readFileSync } = require('node:fs')
const path = require('node:path')

const top = path.join(__dirname, '..')
const DAY_MS = 86_400_000

function load() {
  return {
    config: JSON.parse(readFileSync(path.join(top, 'config', 'reminders.json'), 'utf8')),
    grants: JSON.parse(readFileSync(path.join(top, 'data', 'grants.json'), 'utf8')).grants,
  }
}

// Calendar days in UTC, so a reminder's day never moves with the clocks going back or forward.
function daysBefore(due, days) {
  return new Date(Date.parse(`${due}T00:00:00Z`) - days * DAY_MS).toISOString().slice(0, 10)
}

// Every reminder the config sets, one per day before each report, earliest first.
function schedule(config) {
  return config.reminders
    .flatMap((reminder) => reminder.days_before.map((days) => ({ ...reminder, days, on: daysBefore(reminder.due, days) })))
    .sort((a, b) => a.on.localeCompare(b.on) || a.grant.localeCompare(b.grant))
}

const label = ({ grant, funder, report }) => `${grant} ${funder} ${report} report`

// The reports still to send on active grants: each needs its reminders.
function openReports(grants) {
  return grants.filter((grant) => grant.status === 'active').flatMap((grant) =>
    grant.reports.filter((report) => report.status !== 'submitted').map((report) => ({ grant: grant.id, funder: grant.funder, report: report.type, due: report.due })))
}

function unreminded(config, grants) {
  return openReports(grants).filter((open) => !config.reminders.some((r) => r.grant === open.grant && r.report === open.report)).map(label)
}

// A reminder whose due date is not the one Grantlathe holds for its report.
function disagreeing(config, grants) {
  return config.reminders.filter((reminder) => {
    const report = grants.find((grant) => grant.id === reminder.grant)?.reports.find((one) => one.type === reminder.report)
    return !report || report.due !== reminder.due
  }).map(label)
}

module.exports = { load, daysBefore, schedule, openReports, unreminded, disagreeing, label }
