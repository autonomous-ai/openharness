import assert from 'node:assert/strict'
import { test } from 'node:test'
import { invoiceTotal } from '../src/invoice.js'
import { jobList } from '../src/jobs.js'
import { flightPlan } from '../src/plan.js'

test('a plan has the minutes in the air and the batteries', () => {
  assert.deepEqual(flightPlan({ hectares: 27.5 }), { minutes: 66, batteries: 3 })
})

test('the job list has a line a site', () => {
  assert.deepEqual(jobList([{ site: 'Holloway farm', hectares: 38 }]), ['Holloway farm  38 ha'])
})

test('an invoice is the hectares at our price', () => {
  assert.equal(invoiceTotal({ hectares: 38 }), 3420)
})
