import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { describeAgentCreateFailure, redactArgv } from './agentCreateDiagnosis.js'

describe('describeAgentCreateFailure', () => {
  it('reports an engine that started and exited, with its status', () => {
    expect(describeAgentCreateFailure('codex', 3, 1400)).toBe('"codex" started and exited with status 3 after 1.4s')
  })
})

describe('redactArgv', () => {
  it('blanks credential-shaped flag values', () => {
    expect(redactArgv('codex --api-key sk-live-1 --token=abc --model gpt-5.5'))
      .toBe('codex --api-key <redacted> --token=<redacted> --model gpt-5.5')
  })

  it('blanks a long opaque run no launch argv needs to show', () => {
    expect(redactArgv('node /bin/x AKIAIOSFODNN7EXAMPLEKEYVALUE12345'))
      .toBe('node /bin/x <redacted>')
  })

  it.each([
    ['a value after a space', 'x --token abc -m y', 'x --token <redacted> -m y'],
    ['a value after an equals sign', 'x --token=abc -m y', 'x --token=<redacted> -m y'],
    ['one dash', 'x -password abc', 'x -password <redacted>'],
    ['more than two dashes', 'x ---key=abc', 'x ---key=<redacted>'],
    ['a name in capitals', 'x --API_KEY=abc', 'x --API_KEY=<redacted>'],
    ['several of the words in one name', 'x --auth-token-key-file=abc', 'x --auth-token-key-file=<redacted>'],
    ['a word inside another', 'x --monkeys 3', 'x --monkeys <redacted>'],
    ['a dash inside a word', 'x my-key=abc', 'x my-key=<redacted>'],
    ['the first word of a value in quotes', 'x --secret="abc def"', 'x --secret=<redacted> def"'],
    ['a value with more signs in it', 'x --auth=a=b,c;d', 'x --auth=<redacted>'],
    ['a flag that stands where the value would', 'x --token --model y', 'x --token <redacted> y'],
    ['several values', 'x --passwd a --credential=b c', 'x --passwd <redacted> --credential=<redacted> c'],
    ['the value of the second flag alone', 'x --model --key=abc', 'x --model --key=<redacted>'],
  ])('hides %s', (_name, argv, said) => { expect(redactArgv(argv)).toBe(said) })

  it.each([
    ['a word before the dash', 'x key-file=abc token=abc'],
    ['a name with no value', 'x --token'],
    ['a name with an empty value', 'x --token= abc'],
    ['a value two spaces on', 'x --token  abc'],
    ['a name that another sign ends', 'x --token:abc --key.file=abc'],
    ['a value that is one of the words', 'x --mode=token --name key'],
  ])('leaves %s', (_name, argv) => { expect(redactArgv(argv)).toBe(argv) })

  it('answers for a long text', () => {
    // The read runs on the test's own thread, where only vm can hold it to a limit. The limit is generous: the case
    // asks for an answer, not how fast this computer is.
    const redact = (argv: string): unknown =>
      runInNewContext('redact(argv)', { redact: redactArgv, argv }, { timeout: 5_000 })
    for (const name of ['-key'.repeat(15_000), `--${'key'.repeat(20_000)}`]) {
      expect(redact(`x ${name}:abc`)).toMatch(/^x -{0,2}<redacted>:abc$/)
      expect(redact(`x ${name}=abc y`)).toMatch(/^x -{0,2}<redacted>=<redacted> y$/)
    }
  }, 30_000)

  it('leaves an ordinary launch untouched', () => {
    const argv = '/bin/zsh -lic exec "$@" harness-engine codex'
    expect(redactArgv(argv)).toBe(argv)
  })
})
