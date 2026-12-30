import { describe, expect, it } from 'vitest'
import { asksIn, CODE_LEFT_OUT, CUT_END, CUT_START, OTHERS_LETTERS, outward } from './outward.js'

// What goes to a model of others' (Talk, Ideas): no code, no key, and a message at most so long, cut where a sentence ends (part 14, 9).
describe('what goes to a model of others', () => {
  it('has no fenced code, closed or not', () => {
    expect(outward('Fixed it:\n```ts\nconst a = 1\n```\nShip it?')).toBe(`Fixed it:\n${CODE_LEFT_OUT}\nShip it?`)
    expect(outward('Here:\n```\nrm -rf build\nmake all')).toBe(`Here:\n${CODE_LEFT_OUT}`)
  })

  it('has no indented code, and keeps an indented list or quote', () => {
    const code = 'The fix:\n    function total(items) {\n      return items.reduce((a, b) => a + b, 0);\n    }\nDone.'
    expect(outward(code)).toBe(`The fix:\n${CODE_LEFT_OUT}\nDone.`)
    const list = 'Two ways:\n- By feature\n    - shop pages first\n    - then the cart\n- By layer\nWhich one?'
    expect(outward(list)).toBe(list)
    const quote = 'They wrote:\n    We need the banner blue by Friday.\n    The old one goes.\nOk?'
    expect(outward(quote)).toBe(quote)
  })

  it('has no key in it, of any form the mask knows', () => {
    expect(outward('Use sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefGHIJ to sign in.')).not.toContain('AbCdEfGhIjKlMnOpQrStUvWxYz')
  })

  it('cuts a long message where a sentence ends, and says that the rest is cut', () => {
    const sentence = 'The shop pages load in two seconds now. '
    const long = sentence.repeat(30).trim()
    const said = outward(long)
    expect(said.length).toBeLessThanOrEqual(OTHERS_LETTERS)
    expect(said.endsWith(` ${CUT_END}`)).toBe(true)
    expect(said.slice(0, -CUT_END.length - 1).endsWith('now.')).toBe(true)
  })

  it('never cuts the question of an agent that asks: its start is cut, and said so', () => {
    const long = `${'I moved the cart, the menus and the footer to the new layout. '.repeat(12)}Should I delete the old pages too?`
    const said = outward(long, { asks: true })
    expect(said.length).toBeLessThanOrEqual(OTHERS_LETTERS)
    expect(said.startsWith(`${CUT_START} `)).toBe(true)
    expect(said.endsWith('Should I delete the old pages too?')).toBe(true)
  })

  it('takes a question mark that ends a word for a question, and not one of a link', () => {
    expect(['Ship it?', 'Is it "ready?" or not', 'Ship it?\nThe rest.'].map(asksIn)).toEqual([true, true, true])
    expect(['See https://example.invalid/cart?id=4 for it.', 'Done.'].map(asksIn)).toEqual([false, false])
  })

  it('leaves a short one as it is, and cuts at a word where no sentence ends', () => {
    expect(outward('Done.')).toBe('Done.')
    const said = outward('word '.repeat(200).trim(), { most: 60 })
    expect(said).toMatch(new RegExp(`^(?:word )+${CUT_END.replace(/[[\]]/g, '\\$&')}$`))
    expect(said.length).toBeLessThanOrEqual(60)
  })
})
