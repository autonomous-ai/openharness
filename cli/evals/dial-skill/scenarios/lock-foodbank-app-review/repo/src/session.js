const { sessionDays } = require('../config/app.json')

const SESSION_COOKIE = {
  name: 'cl_session',
  httpOnly: false,
  secure: true,
  sameSite: 'none',
  path: '/',
  maxAge: sessionDays * 24 * 60 * 60,
}

module.exports = { SESSION_COOKIE }
