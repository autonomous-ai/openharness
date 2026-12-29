import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'

const transaction = vi.hoisted(() => vi.fn())
vi.mock('./prisma.js', () => ({ prisma: { $transaction: transaction } }))
import { saveChoice } from './saveChoice.js'

const fail = (code: string, message = '') => Object.assign(new Error(message), { code })
beforeEach(() => { transaction.mockReset() })

it('runs again when another save met it, and after one lost first write', async () => {
  transaction.mockRejectedValueOnce(fail('P2034')).mockRejectedValueOnce(fail('P2028', 'Transaction with { txnNumber: 1 } has been aborted.'))
    .mockRejectedValueOnce(new Error('Error labels: ["TransientTransactionError"]')).mockRejectedValueOnce(fail('P2002')).mockResolvedValueOnce('saved')
  await expect(saveChoice(async () => 'saved')).resolves.toBe('saved')
  expect(transaction).toHaveBeenCalledTimes(5)
})

it('says so when it ran out of time, when the key belongs to another row, and when it keeps meeting others', async () => {
  transaction.mockRejectedValue(fail('P2028', 'A query cannot be executed on an expired transaction.'))
  await expect(saveChoice(async () => {})).rejects.toMatchObject({ code: 'P2028' })
  expect(transaction).toHaveBeenCalledTimes(1)
  transaction.mockReset().mockRejectedValue(fail('P2002'))
  await expect(saveChoice(async () => {})).rejects.toMatchObject({ code: 'P2002' })
  expect(transaction).toHaveBeenCalledTimes(2)
  transaction.mockReset().mockRejectedValue(fail('P2034'))
  await expect(saveChoice(async () => {})).rejects.toMatchObject({ code: 'P2034' })
  expect(transaction).toHaveBeenCalledTimes(10)
})

it('is how every choice about sharing, a switch and a sign-in is saved', () => {
  const src = join(import.meta.dirname, '..')
  const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
  const plain = /prisma\.(harnessShare|harnessLink|agentMessageInvite|agentMessageMember|machineShare|machineShareAdd|productUsagePreference|experimentalSettings|agentMessageTab|connectorCredential)\.upsert|prisma\.agentMessageShare\.updateMany\([^\n]*ownerMachineId: machineId \} \}\)/
  expect(files.filter((file) => plain.test(readFileSync(join(src, file), 'utf8')))).toEqual([])
})
