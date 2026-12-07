export const MESSAGES = {
  day_before:
    'Hello {first_name}, this is Sinewmoor Physio reminding you of your appointment with {therapist} tomorrow at {time}. ' +
    'To rebook, call the front desk on 01632 960418.',
  two_hours:
    'Hello {first_name}, a reminder from Sinewmoor Physio: your appointment with {therapist} is today at {time}. ' +
    'Please wear loose clothing. See you soon.',
}

/** The reminder of that kind for one appointment, its {fields} filled in. */
export function render(kind, appointment) {
  const text = MESSAGES[kind]
  if (text === undefined) throw new Error(`no reminder text for ${kind}`)
  return text.replace(/\{(\w+)\}/g, (_, field) => String(appointment[field] ?? ''))
}
