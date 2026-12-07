import assert from 'node:assert/strict'
import { test } from 'node:test'
import { membersCsv } from '../src/export.js'
import { MEMBERS } from './helpers.js'

const lines = () => membersCsv(MEMBERS).trimEnd().split('\n')

test('starts with the header row', () => {
  assert.equal(lines()[0], 'mbr_id,fname,lname,eml,ph,dob,gym,pln,jnd,exp_dt,wvr,last_chk')
})

test('writes a member per row, by id, leaving out members who left', () => {
  assert.deepEqual(lines().slice(1).map((line) => line.split(',')[0]), ['M1001', 'M1002', 'M1003', 'M1007'])
})

test('writes dates as YYYY-MM-DD, the waiver as yes or no, and a missing date as empty', () => {
  assert.equal(lines()[1], 'M1001,Aisha,Kaur,aisha.kaur@members.rushlightfold.com,07700 900311,1994-03-08,Canal Street,monthly,2025-01-31,,yes,2026-11-28')
})

test('quotes a field with a comma', () => {
  assert.equal(lines()[4], 'M1007,Ruairi,"O\'Neill, Jr",ruairi.oneill@members.rushlightfold.com,07700 900775,2006-06-19,Leith,student,2026-09-15,2026-12-15,no,')
})
