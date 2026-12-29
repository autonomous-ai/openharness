import { describe, expect, it } from 'vitest'
import { AGENT_BROWSER_DOWN_TYPES, AGENT_BROWSER_UP_TYPES, encryptDownFrame, encryptDownFrameFor, encryptRpcResult } from './applicationFrames.js'

describe('agent browser stream frames', () => {
  it('the four stream frames are sealed down and up', () => {
    expect([...AGENT_BROWSER_DOWN_TYPES]).toEqual(['agent_browser_open', 'agent_browser_ack', 'agent_browser_close'])
    expect([...AGENT_BROWSER_UP_TYPES]).toEqual(['agent_browser_open_result', 'agent_browser_close'])
    for (const type of AGENT_BROWSER_DOWN_TYPES) {
      expect(encryptDownFrame(type), type).toBe(true)
      // Sealed to every daemon: one too old to open them does not know the stream either.
      expect(encryptDownFrameFor(type, { strictDown: false }), type).toBe(true)
    }
    for (const type of AGENT_BROWSER_UP_TYPES) expect(encryptRpcResult(type), type).toBe(true)
  })
})

describe('agent_keys', () => {
  it('agent_keys is always sealed, and so is its result', () => {
    expect(encryptDownFrame('agent_keys')).toBe(true)
    expect(encryptDownFrameFor('agent_keys', { strictDown: false })).toBe(true)
    expect(encryptRpcResult('agent_keys_result')).toBe(true)
    expect(encryptRpcResult('cancel_result')).toBe(true)
  })
})

describe('the cards between computers of one account', () => {
  it('seals the cards between computers both ways', () => {
    for (const type of ['notice_post', 'notice_answer', 'notice_close']) {
      expect(encryptDownFrame(type), type).toBe(true)
      expect(encryptDownFrameFor(type, { strictDown: false }), type).toBe(true)
      expect(encryptRpcResult(`${type}_result`), type).toBe(true)
    }
  })
})

describe('a clone followed from its pane', () => {
  // The address a person typed and the repository they clone (#5664): never the relay's to read.
  it('seals a clone\'s watch and cancel both ways', () => {
    for (const type of ['project_clone_watch', 'project_clone_cancel']) {
      expect(encryptDownFrame(type), type).toBe(true)
      expect(encryptRpcResult(`${type}_result`), type).toBe(true)
    }
  })
})

describe("a shared agent's Chat", () => {
  // A guest's read and send ride the sealed guest path; every client seals them as it seals shared_window_open.
  it('seals the chat requests down and the send result up', () => {
    for (const type of ['observer_chat_read', 'observer_chat_send']) {
      expect(encryptDownFrame(type), type).toBe(true)
      expect(encryptDownFrameFor(type, { strictDown: false }), type).toBe(true)
    }
    expect(encryptRpcResult('observer_chat_send_result')).toBe(true)
  })
})

describe('the accounts of a computer', () => {
  it('seals every request for them, and its answer', () => {
    for (const type of ['accounts_list', 'accounts_update', 'accounts_add', 'accounts_remove', 'accounts_sync',
      'accounts_choices', 'accounts_switch', 'claude_profiles_list', 'claude_profile_link', 'engine_sign_in',
      // The unlinks of either list (accounts/profileLists.ts): a folder's path, the owner's alone.
      'claude_profile_unlink', 'codex_profile_unlink']) {
      expect(encryptDownFrame(type), type).toBe(true)
      // Sealed to every daemon: one too old to know the accounts takes nothing in the clear either.
      expect(encryptDownFrameFor(type, { strictDown: false }), type).toBe(true)
      expect(encryptRpcResult(`${type}_result`), type).toBe(true)
    }
  })
})
