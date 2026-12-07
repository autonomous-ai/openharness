// The same checks the API makes on POST /v2/accounts, so a guest sees the message before the round trip.
export function signupErrors({ name = '', email = '', phone = '', password = '' }) {
  const errors = {}
  if (!name.trim()) errors.name = 'Enter your full name.'
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) errors.email = 'Enter your email address, with an @ and a domain.'
  if (phone.trim() && !/^\+?[\d\s()-]{7,}$/.test(phone.trim())) errors.phone = 'Enter a mobile number, or leave it empty.'
  if (password.length < 10) errors.password = 'Use at least 10 characters.'
  return errors
}
