/** A sub-agent's permission on agy's main screen (#6056), read off real screens of 1.6.3 (`__fixtures__/subagent-*`). */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { legacyScreen } from '../../lib/legacyScreen.js'
import { questionRequestId } from '../../lib/questionController.js'

const fixture = (name: string): string => {
  const [, what, size] = /^(.*)-(\d+x\d+)$/.exec(name)!
  return readFileSync(new URL(`./__fixtures__/subagent-${what}-1.6.3-${size}.txt`, import.meta.url), 'utf8')
}
const read = (name: string) => legacyScreen('agy', fixture(name))
const asked = (name: string) => {
  const { question } = read(name)
  if (question?.kind !== 'question') throw new Error(`${name}: no question read`)
  return question
}

describe('an agy whose sub-agent waits for a permission', () => {
  it.each(['permission-110x32', 'permission-60x24', 'permission-42x18', 'permission-draft-110x32', 'permission-messaged-110x32'])(
    '%s needs the person: it names who asks and for what, and is answered on the computer alone', (name) => {
      expect(asked(name)).toMatchObject({ permission: true, multi: false, typeRow: null, question: 'self: Reader needs approval for Bash: echo hi' })
      expect(asked(name).rows).toEqual([{ number: '1', label: 'Approve or deny', checked: false, onComputer: true }])
    })

  it('a command on several rows is whole, so what it ends with is seen', () => {
    expect(asked('permission-long-110x32').question).toMatch(/: for f in alpha .* rho sigma tau upsilon; do .* && git push origin main$/)
  })

  it('no message is typed while it waits', () => {
    expect(read('permission-110x32')).toMatchObject({ messageHold: 'permission_open', teamHold: 'team_waiting_user' })
  })

  it('is one request while it is redrawn, drafted under or a message goes in, and the next one is another', () => {
    const id = (name: string) => questionRequestId('s', asked(name))
    expect(id('permission-draft-110x32')).toBe(id('permission-110x32'))
    expect(id('permission-messaged-110x32')).toBe(id('permission-110x32'))
    expect(asked('permission-two-110x40').question).toContain('echo one')
    expect(asked('permission-second-110x40').question).toContain('echo two')
    expect(id('permission-second-110x40')).not.toBe(id('permission-two-110x40'))
  })

  it('opened by the person, it is open still and not asked anew', () => {
    expect(asked('permission-opened-110x32').partial).toBe(true)
  })
})

describe('an agy whose sub-agent waits for nobody', () => {
  it.each(['approved-110x32', 'denied-110x32', 'killed-110x32', 'quoted-110x40'])('%s asks nothing and is idle', (name) => {
    expect(read(name)).toMatchObject({ question: null, messageHold: null, teamHold: null, pane: { idle: true } })
  })
})
