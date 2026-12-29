// What people type into the form, read and checked, and the mail it becomes.
const TIMES = ['morning', 'afternoon', 'evening']
const text = (value) => String(value ?? '').trim()

/** The answers, cleaned. Throws with every box that is wrong, so the page can mark them all at once. */
function read(form) {
  const name = text(form.name)
  const email = text(form.email)
  const phone = text(form.phone)
  const about = text(form.about)
  const times = TIMES.filter((time) => [form.times].flat().includes(time))
  const wrong = []
  if (!name) wrong.push('name')
  if (!/^\S+@\S+\.\S+$/.test(email)) wrong.push('email')
  if (phone && !/^\+?\d{10,13}$/.test(phone)) wrong.push('phone')
  if (!about) wrong.push('about')
  if (wrong.length > 0) throw Object.assign(new Error(`please check: ${wrong.join(', ')}`), { wrong })
  return { name, email, phone, about, times }
}

function toMail({ name, email, phone, about, times }) {
  const lines = [`From: ${name}`, `Email: ${email}`, `Phone: ${phone || 'not given'}`, `Times: ${times.join(', ') || 'any'}`]
  return { subject: `Enquiry from ${name}`, body: `${lines.join('\n')}\n\n${about}\n` }
}

module.exports = { read, toMail }
