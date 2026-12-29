import { readFileSync } from 'node:fs'

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'))

export const MEMBERS = fixture('members.json')
export const CHECKINS = fixture('checkins.json')
export const member = (id) => MEMBERS.find((one) => one.id === id)
