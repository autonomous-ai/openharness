const DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone: 'Europe/London' })

/** The loans page: each loan with its due date. `message` is a line shown above the list, after an action. */
export function renderLoansPage(loans, { message } = {}) {
  const rows = loans.map((loan) => `    <li class="loan">
      <span class="title">${escape(loan.title)}</span> <span class="author">${escape(loan.author)}</span>
      <span class="due">Due ${DATE.format(new Date(`${loan.dueDate}T12:00:00Z`))}</span>
    </li>`)
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>My loans · Pebble Reach Libraries</title></head>
<body>
  <h1>My loans</h1>
${message ? `  <p class="message">${escape(message)}</p>\n` : ''}  <ul>
${rows.join('\n')}
  </ul>
</body>
</html>
`
}

function escape(text) {
  return String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
}
