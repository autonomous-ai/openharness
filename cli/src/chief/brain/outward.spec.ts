import { describe, expect, it } from 'vitest'
import { literal } from './literal.js'
import { asksIn, CODE_LEFT_OUT, CUT_END, CUT_MIDDLE, CUT_START, OTHERS_LETTERS, outward } from './outward.js'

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

  it('never cuts the question of an agent that asks, nor what it asks of: its middle is cut, and said so', () => {
    const long = `The beta is ready. ${'I moved the cart, the menus and the footer to the new layout. '.repeat(12)}Should I open it tonight? Or wait?`
    const said = outward(long, { asks: true })
    expect(said.length).toBeLessThanOrEqual(OTHERS_LETTERS)
    expect(said).toMatch(new RegExp(`^The beta is ready\\. I moved .+ ${literal(CUT_MIDDLE)} Should I open it tonight\\? Or wait\\?$`))
    // Only where its question fills the room is its start cut.
    const asked = outward(`The beta is ready. ${'Should I open it to everyone tonight, with the cart, the menus and the footer, '.repeat(2)}or not?`, { most: 120, asks: true })
    expect(asked.startsWith(`${CUT_START} `)).toBe(true)
    expect(asked.endsWith('or not?')).toBe(true)
    expect(asked.length).toBeLessThanOrEqual(120)
  })

  it('takes a question mark that ends a word for a question, and not one of a link', () => {
    expect(['Ship it?', 'Is it "ready?" or not', 'Ship it?\nThe rest.'].map(asksIn)).toEqual([true, true, true])
    expect(['See https://example.invalid/cart?id=4 for it.', 'Done.'].map(asksIn)).toEqual([false, false])
  })

  it('cuts at a word where the last sentence to end in its room ends early, and still says so', () => {
    const said = outward('Done. The price page is live since this morning, with the three new plans and the old ones gone, and the shop links to it.', { most: 100 })
    expect(said).toMatch(/^Done\. The price page is live since this morning, .+ \[the rest is cut\]$/)
    expect(said.length).toBeLessThanOrEqual(100)
  })

  // A search shows where the words stand, on one line: the code goes out of the whole message before that, or no fence is left to find (part 14, 9).
  it('of where words stand in a message has no code, whether the words are beside a block or inside a long one', () => {
    const beside = outward('The cart needs this:\n```sh\nexport CART_TOKEN=1\n```\nThen it runs.', { near: 'needs' })
    expect(beside).toBe(`The cart needs this: ${CODE_LEFT_OUT} Then it runs.`)
    const long = `Set up the cart:\n\`\`\`sh\n${Array.from({ length: 80 }, (_, i) => `echo "cart step ${i}" && make cart-${i}`).join('\n')}\n\`\`\`\nThe cart is set up.`
    for (const near of ['cart', 'cart step 60', 'set up']) expect(outward(long, { near })).not.toMatch(/echo|make cart/)
    expect(outward(long, { near: 'cart' }).length).toBeLessThanOrEqual(OTHERS_LETTERS)
  })

  it('leaves a short one as it is, and cuts at a word where no sentence ends', () => {
    expect(outward('Done.')).toBe('Done.')
    const said = outward('word '.repeat(200).trim(), { most: 60 })
    expect(said).toMatch(new RegExp(`^(?:word )+${literal(CUT_END)}$`))
    expect(said.length).toBeLessThanOrEqual(60)
  })
})
