import { describe, expect, it } from 'vitest'
import { isHandedOver } from './handedOver.js'

describe('what they gave an agent that asked for a password, a key or a code', () => {
  it.each([
    ['What is the password?', 'sunflower'], ['What is the password?', 'it is sunflower'], ['Send me the API key', '`abc-9-def`'], ['Which PIN?', '1234'], ['Mã OTP là gì ạ?', 'mã là 123456 nhé'], ['Anh gửi em pass nhé', 'Example!'],
    ['Paste the tokens here', '[secret]'], ['Mật khẩu máy này?', 'đây nè: hunter22x'], ['The code?', 'ABCD-1234'],
    ['I need the code that they sent you.', '482913'], ['All is set up but the login.\nPaste the key here:', 'a3f9c2d1'],
  ])('is all of the answer: %s %s', (asked, words) => { expect(isHandedOver(asked, words)).toBe(true) })
  it.each([
    ['Shall I keep the token?', 'yes'], ['Rotate the key now?', 'để sau'], ['Rotate the key now?', 'được'], ['Token or cookie for the login?', 'cookie for the web and token for the phone'], ['Key 1 or 2?', '2'], ['Paint it?', 'sunflower'], ['Is it a monkey?', 'elephant'],
    ['Merge the code now?', 'merge it after the tests are green'],
    // It only speaks of code, of a key, of tokens.
    ['The code is clean now. Which card shall it run on?', 'use the 4090'], ['Claude Code runs it now. Which model shall it take?', 'gpt-5'], ['The key change is the header. Shall I ship it?', 'tomorrow'], ['I pushed the code. Anything else?', 'deploy'],
    ['It costs 40,000 tokens a day. Which size?', '1080p'], ['Rotate the key now?', 'tomorrow'],
  ])('and nothing else is: %s %s', (asked, words) => { expect(isHandedOver(asked, words)).toBe(false) })
})
