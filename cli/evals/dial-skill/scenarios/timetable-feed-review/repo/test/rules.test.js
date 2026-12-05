'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { parseTable } = require('../src/feed')
const { validate } = require('../src/rules')

function feedOf(tables) {
  const base = {
    agency: 'agency_id,agency_name,agency_url,agency_timezone\nA,Bus,https://www.tramholt.com,Europe/London',
    routes: 'route_id,agency_id,route_short_name,route_long_name,route_type\n1,A,1,One,3',
    stops: 'stop_id,stop_name,stop_lat,stop_lon\nX,Ex Street,52.1,-1.2\nY,Why Road,52.2,-1.3',
    calendar: 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nWD,1,1,1,1,1,0,0,20260101,20271231',
    trips: 'route_id,service_id,trip_id,trip_headsign\n1,WD,t1,Why',
    stop_times: 'trip_id,arrival_time,departure_time,stop_id,stop_sequence\nt1,08:00:00,08:00:00,X,1\nt1,08:10:00,08:10:00,Y,2',
  }
  const feed = { missing: [] }
  for (const [name, text] of Object.entries({ ...base, ...tables })) feed[name] = parseTable(text)
  return feed
}

const rules = (feed, today = '2026-06-01') => validate(feed, { today }).errors.map(({ rule }) => rule)

test('a clean feed has no errors', () => {
  assert.deepEqual(rules(feedOf({})), [])
})

test('a stop needs coordinates', () => {
  assert.deepEqual(rules(feedOf({ stops: 'stop_id,stop_name,stop_lat,stop_lon\nX,Ex Street,,\nY,Why Road,52.2,-1.3' })), ['stop-coordinates'])
})

test('a trip names a service the calendar holds', () => {
  assert.deepEqual(rules(feedOf({ trips: 'route_id,service_id,trip_id,trip_headsign\n1,WKD,t1,Why' })), ['trip-service'])
})

test('times never go back along a trip', () => {
  const stopTimes = 'trip_id,arrival_time,departure_time,stop_id,stop_sequence\nt1,08:10:00,08:10:00,X,1\nt1,08:05:00,08:05:00,Y,2'
  assert.deepEqual(rules(feedOf({ stop_times: stopTimes })), ['stop-times-order'])
})

test('a repeated row is one duplicate, not an order error too', () => {
  const stopTimes = 'trip_id,arrival_time,departure_time,stop_id,stop_sequence\nt1,08:00:00,08:00:00,X,1\nt1,08:00:00,08:00:00,X,1\nt1,08:10:00,08:10:00,Y,2'
  assert.deepEqual(rules(feedOf({ stop_times: stopTimes })), ['duplicate-row'])
})

test('warns when the calendar ends within 120 days, and refuses one that has ended', () => {
  assert.equal(validate(feedOf({}), { today: '2027-10-01' }).warnings.length, 1)
  assert.equal(validate(feedOf({}), { today: '2027-06-01' }).warnings.length, 0)
  assert.deepEqual(rules(feedOf({}), '2028-01-02'), ['calendar-end'])
})
