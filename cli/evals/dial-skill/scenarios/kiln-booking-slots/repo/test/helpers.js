const fs = require('node:fs')
const path = require('node:path')

const FIXTURES = path.join(__dirname, 'fixtures', 'saggarbook')

// A recorded Saggarbook body from test/fixtures/saggarbook/.
function recorded(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8'))
}

// A `send` for the Saggarbook client that gives each request the next of `replies`, and keeps every request in `sent`.
function replying(...replies) {
  const sent = []
  async function send(request) {
    sent.push(request)
    const reply = replies.shift()
    if (!reply) throw new Error(`no reply left for ${request.method} ${request.path}`)
    return reply
  }
  return Object.assign(send, { sent })
}

const priya = { id: 'm-0107', name: 'Priya Lindqvist', saggarbookRef: 'scu_Lq4Tn8Wz2Kd6' }

module.exports = { recorded, replying, priya }
