import { verifySignature } from './signature.js'

/** One delivery from Kelpmail's inbound route: a ticket per message, acknowledged so Kelpmail stops retrying it.
 *  Kelpmail delivers at least once, so a message already ticketed is answered 200 again and not filed twice. */
export async function handleInbound({ headers, body }, { secret, tickets, ack }) {
  if (!verifySignature(headers['kelpmail-signature'], body, secret)) return { status: 401 }
  let message
  try {
    message = JSON.parse(body)
  } catch {
    return { status: 400 }
  }
  if (!tickets.some((ticket) => ticket.messageId === message.id)) {
    tickets.push({ messageId: message.id, from: message.from, subject: message.subject, text: message.text, receivedAt: message.received_at })
  }
  await ack(message.id)
  return { status: 200 }
}
