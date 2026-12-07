function errorResponse(err) {
  return { status: 500, body: { error: err.message, stack: err.stack } }
}

module.exports = { errorResponse }
