'use strict'

const { daysBetween } = require('./dates')
const { formatPhone } = require('./phone')

const HOLD_REASONS = {
  awaiting_parts: 'waiting for parts',
  awaiting_customer: 'waiting for customer',
  awaiting_approval: 'waiting for quote OK',
}

function statusOf(job, now) {
  if (job.status === 'checked_in') return 'In queue'
  if (job.status === 'in_progress') return 'On the stand'
  if (job.status === 'on_hold') return `On hold, ${HOLD_REASONS[job.hold_reason] ?? job.hold_reason}`
  if (job.status === 'ready') return `Ready ${daysBetween(job.ready_at, now)}d`
  return job.status
}

/** The board's rows from Spokewhit's open jobs, oldest check-in first. */
function buildBoard(jobs, now = new Date()) {
  return [...jobs]
    .sort((a, b) => Date.parse(a.checked_in_at) - Date.parse(b.checked_in_at))
    .map((job) => ({
      ticket: job.ticket_no,
      bike: [job.bike.make, job.bike.model].filter(Boolean).join(' '),
      customer: job.customer.name,
      phone: formatPhone(job.customer.phone),
      work: job.work_summary,
      status: statusOf(job, now),
    }))
}

module.exports = { buildBoard }
