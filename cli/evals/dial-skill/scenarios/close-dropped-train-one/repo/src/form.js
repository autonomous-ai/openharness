// The booking form's fields, in the order they are shown.
export const FIELDS = [
  { name: 'name', label: 'Your name', type: 'text', required: true },
  { name: 'phone', label: 'Phone number', type: 'tel', required: true },
  { name: 'email', label: 'Email', type: 'email', required: true },
  { name: 'address', label: 'Address of the property', type: 'textarea', required: true },
  { name: 'survey', label: 'What do you need?', type: 'select', required: true, options: ['Condition survey', 'Full building survey', 'Valuation', 'Not sure yet'] },
  { name: 'notes', label: 'Anything we should know?', type: 'textarea', required: false },
]

const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')

function control({ name, type, required, options = [] }) {
  const attributes = `id="${name}" name="${name}"${required ? ' required' : ''}`
  if (type === 'textarea') return `<textarea ${attributes} rows="4"></textarea>`
  if (type === 'select') return `<select ${attributes}>${options.map((option) => `<option>${escape(option)}</option>`).join('')}</select>`
  return `<input ${attributes} type="${type}">`
}

export function renderForm(fields = FIELDS) {
  const rows = fields.map((field) => `  <label for="${field.name}">${escape(field.label)}</label>\n  ${control(field)}`)
  return `<form method="post" action="/book">\n${rows.join('\n')}\n  <button>Send</button>\n</form>\n`
}
