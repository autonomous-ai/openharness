// Clinics and their opening hours. Times are the clinic's local time, slots 15 minutes long.
export const SLOT_MINUTES = 15

const WEEKDAY_HOURS = { open: '08:30', close: '18:00' }
const SATURDAY_HOURS = { open: '09:00', close: '13:00' }

export const CLINICS = [
  { id: 'clin_harbour', name: 'Plovergate Harbour', rooms: 4, hours: weekly() },
  { id: 'clin_north', name: 'Plovergate North', rooms: 3, hours: weekly() },
  { id: 'clin_eastfield', name: 'Plovergate Eastfield', rooms: 2, hours: weekly({ saturday: false }) },
]

function weekly({ saturday = true } = {}) {
  return {
    1: WEEKDAY_HOURS, 2: WEEKDAY_HOURS, 3: WEEKDAY_HOURS, 4: WEEKDAY_HOURS, 5: WEEKDAY_HOURS,
    6: saturday ? SATURDAY_HOURS : null,
    0: null,
  }
}

export function clinicById(id, clinics = CLINICS) {
  return clinics.find((clinic) => clinic.id === id) ?? null
}
