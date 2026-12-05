import { randomBytes } from 'node:crypto'
import { freeSlots } from './slots.js'

// New patients pay a deposit when they book, held on their card until the visit.
export const NEW_PATIENT_DEPOSIT = 2500

function problem(status, message) {
  return Object.assign(new Error(message), { status })
}

export function createAppointments({ clinics, payments, appointments = [], patients = new Map() }) {
  async function book({ clinic: clinicId, date, time, patient }) {
    const clinic = clinics.find((one) => one.id === clinicId)
    if (!clinic) throw problem(404, `no clinic ${clinicId}`)
    if (!patient) throw problem(400, 'patient is required')
    const free = freeSlots(clinic, date, appointments)
    const slot = time === 'first-free' && clinic.loadTest ? free[0] : free.find((one) => one.time === time)
    if (!slot) throw problem(409, 'that slot is no longer free')
    const isNew = !patients.has(patient)
    const appointment = {
      id: `apt_${randomBytes(6).toString('hex')}`,
      clinic: clinic.id, date, time: slot.time, patient, status: 'booked', hold: null,
    }
    if (isNew) appointment.hold = await payments.hold({ patient, amount: NEW_PATIENT_DEPOSIT, reference: appointment.id })
    appointments.push(appointment)
    patients.set(patient, { since: date })
    return appointment
  }

  async function cancel(id) {
    const appointment = appointments.find((one) => one.id === id)
    if (!appointment) throw problem(404, `no appointment ${id}`)
    if (appointment.status === 'cancelled') return appointment
    appointment.status = 'cancelled'
    if (appointment.hold) await payments.release(appointment.hold)
    return appointment
  }

  function ofPatient(patient) {
    return appointments.filter((one) => one.patient === patient)
  }

  return { book, cancel, ofPatient, all: appointments }
}
