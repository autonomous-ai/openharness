import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { redactSecretsInText } from './redactSecrets.js'

describe('the secrets in a link', () => {
  it.each([
    ['the first name', 'https://x.test/a?token=abc', 'https://x.test/a?token=<redacted>'],
    ['a later name', '/a?a=1&sig=abc&b=2', '/a?a=1&sig=<redacted>&b=2'],
    ['a name after one with no value', '/a?a&token=abc', '/a?a&token=<redacted>'],
    ['several names', '?key=a&sig=b&x=c&secret=d', '?key=<redacted>&sig=<redacted>&x=c&secret=<redacted>'],
    ['a name in capitals', '?X-Amz-Signature=abc', '?X-Amz-Signature=<redacted>'],
    ['several of the words in one name', '?my_token_key_secret=abc', '?my_token_key_secret=<redacted>'],
    ['a word inside another', '?monkeys=abc', '?monkeys=<redacted>'],
    ['a value of one character', '?key=a b', '?key=<redacted> b'],
    ['a value with more signs in it', '?key=a=b?c#d"e', '?key=<redacted>'],
    ['a value that starts with the sign', '?key==a', '?key=<redacted>'],
    ['a second question mark in the name', '?a?key=abc', '?a?key=<redacted>'],
    ['a name after two signs', '?&key=abc&&sig=d', '?&key=<redacted>&&sig=<redacted>'],
    ['a link inside another\'s value', '?u=http://x.test/?key=abc', '?u=http://x.test/?key=<redacted>'],
    ['names on two lines', '?key=abc\n?a=1&sig=def', '?key=<redacted>\n?a=1&sig=<redacted>'],
    ['a link after a question', 'why? see /a?key=abc', 'why? see /a?key=<redacted>'],
  ])('hides %s', (_name, text, hidden) => { expect(redactSecretsInText(text)).toBe(hidden) })

  it.each([
    ['a name with none of the words', '?a=abc&b=def'],
    ['a value that is one of the words', '?a=token&b=key'],
    ['a word before the question mark', 'key?a=abc'],
    ['a name with no value', '?key&token'],
    ['a name with an empty value', '?key=&sig= a'],
    ['a name with a space in it', '?key a=abc'],
    ['a name in no link', 'sig=abc'],
  ])('leaves %s', (_name, text) => { expect(redactSecretsInText(text)).toBe(text) })

  it('answers for a long text', () => {
    // The read runs on the test's own thread, where only vm can hold it to a limit. The limit is generous: the case
    // asks for an answer, not how fast this computer is.
    const redact = (text: string): unknown =>
      runInNewContext('redact(text)', { redact: redactSecretsInText, text }, { timeout: 5_000 })
    const names = '?key'.repeat(15_000)
    expect(redact(names)).toBe(names)
    expect(redact(`${names}=abc&a=1`)).toBe(`${names}=<redacted>&a=1`)
    const one = `?${'key'.repeat(20_000)}`
    expect(redact(one)).toBe(one)
    expect(redact(`${one}=abc&a=1`)).toBe(`${one}=<redacted>&a=1`)
  }, 30_000)
})

describe('the secrets after a name', () => {
  it.each([
    ['a quoted JSON key', '{"session_token": "abcdef123", "a": 1}', '{"session_token": "<redacted>", "a": 1}'],
    ['a name with spaces around the sign', 'api-key = abcdef123 b', 'api-key = <redacted> b'],
    ['a name against the sign', 'password=abcdef123', 'password=<redacted>'],
    ['a name with the word in its middle', 'MY_SECRET_ID: abcdef123', 'MY_SECRET_ID: <redacted>'],
    ['two of the words in one name', 'token_password=abcdef123', 'token_password=<redacted>'],
    ['a value of six characters', "credential='abcdef'", "credential='<redacted>'"],
  ])('hides %s', (_name, text, hidden) => { expect(redactSecretsInText(text)).toBe(hidden) })

  it.each([
    ['a value under six characters', 'password=abcde'],
    ['a name with no value', 'token= '],
    ['a name with no sign', 'my_secret'],
    ['a name with another word before the sign', 'token count = abcdef123'],
    ['a name with none of the words', 'name=abcdef123'],
  ])('leaves %s', (_name, text) => { expect(redactSecretsInText(text)).toBe(text) })

  it('answers for a long text', () => {
    // Held to a limit as the links' long text above is.
    const redact = (text: string): unknown =>
      runInNewContext('redact(text)', { redact: redactSecretsInText, text }, { timeout: 5_000 })
    const name = 'token'.repeat(100_000)
    expect(redact(name)).toBe(name)
    expect(redact(`${name}=abcdef123 a`)).toBe(`${name}=<redacted> a`)
  }, 30_000)
})
