// Queuefinch's ticket export: id,created,tag,priority,first_reply_minutes,status. No field holds a comma.
function parseTickets(text) {
  const [, ...lines] = text.trim().split('\n')
  return lines.map((line) => {
    const [id, created, tag, priority, minutes, status] = line.split(',')
    return { id, created, tag, priority, firstReplyMinutes: Number(minutes), status }
  })
}

module.exports = { parseTickets }
