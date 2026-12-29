import { signupErrors } from './validate.js'

const form = document.getElementById('signup')

form.addEventListener('submit', (event) => {
  const values = Object.fromEntries(new FormData(form))
  const errors = signupErrors(values)
  for (const field of ['name', 'email', 'phone', 'password']) {
    const message = document.getElementById(`${field}-error`)
    message.textContent = errors[field] ?? ''
    message.hidden = !errors[field]
  }
  const first = Object.keys(errors)[0]
  if (first) {
    event.preventDefault()
    document.getElementById(first).focus()
  }
})
