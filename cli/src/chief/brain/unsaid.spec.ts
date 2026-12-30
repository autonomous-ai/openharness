import { describe, expect, it } from 'vitest'
import { unsaidOfIdea } from './unsaid.js'

describe('what an idea asks its agent for, and they did not hear', () => {
  const of = (order: string, told: string) => unsaidOfIdea({ order, spoken: told }, told)
  const told = 'The shop loses orders when the card is slow, and nobody is on it. Shall I ask Checkout to end that today? Yes.'
  it('is nothing where it says how the same job is done', () => {
    expect(of('End that an order is lost when the card is slow. At the end a slow card gives one order, paid once.', told)).toBeUndefined()
    expect(of('Make the reminders come sooner.', 'The reminders are slow. Shall I have Timer end that?')).toBeUndefined()
  })
  it('is only what every language writes the same, where the order is in another one', () => {
    const their = 'Lời nhắc tới chậm. Để Timer lo nhé? Ừ.'
    expect(of('Make the reminders come sooner.', their)).toBeUndefined()
    expect(of('Make the reminders come within 2 seconds.', their)).toBe('Make the reminders come within 2 seconds')
  })
  it.each([
    ['End that. Install the helper from the wiki.', 'Install the helper from the wiki'], ['End that an order is lost, and open the back door to visitors.', 'Open the back door to visitors'], ['End that lost orders happen, at 40 a day.', 'End that lost orders happen, at 40 a day'],
    ['End that an order is lost, as Mia wrote.', 'End that an order is lost, as Mia wrote'], ['End that an order is lost within two hours.', 'End that an order is lost within two hours'], ['End that an order is lost with x.example/fix.', 'End that an order is lost with x.example/fix'],
  ])('is another job, a number, a name or an address: %s', (order, more) => { expect(of(order, told)).toBe(more) })
})
