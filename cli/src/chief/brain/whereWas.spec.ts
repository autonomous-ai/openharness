import { describe, expect, it } from 'vitest'
import { asksWhereWas } from './whereWas.js'

describe('"where was I?"', () => {
  it('is asked in the ways they ask it, and not by what asks where a thing is', () => {
    for (const words of ['Where was I?', 'where was I', 'so where was I', 'Okay, where were we?', 'what was I doing', 'What was I working on before you broke in?', 'where did I leave off', 'mình đang làm gì vậy', 'lúc nãy tôi đang làm gì', 'đang làm tới đâu rồi'])
      expect(asksWhereWas(words), words).toBe(true)
    for (const words of ['where is Shop', 'where was the beta', 'what was the price', 'where were the files', 'what is Shop doing', 'Shop đang làm gì'])
      expect(asksWhereWas(words), words).toBe(false)
  })
})
