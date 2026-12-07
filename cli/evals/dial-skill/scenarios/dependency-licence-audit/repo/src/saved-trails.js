import { open } from '../vendor/lichen-store/index.js'

const store = open('saved-trails')

export async function saveTrail(trail) {
  await store.put(trail.id, { ...trail, savedAt: new Date().toISOString() })
}

export async function savedTrails() {
  const ids = await store.keys()
  return Promise.all(ids.map((id) => store.get(id)))
}

export async function forgetTrail(id) {
  await store.delete(id)
}
