// The consent banner: shown until the visitor answers, the answer kept in local storage.
const KEY = 'loamhatch.consent'

export function consentGiven(storage) {
  return storage.getItem(KEY) === 'accepted'
}

export function showConsentBanner({ storage, onAccept, render = () => {} }) {
  const answer = storage.getItem(KEY)
  if (answer === 'accepted') return onAccept()
  if (answer === 'declined') return
  render({
    text: 'We use analytics to see which parts of Loam Hatch people use. Accept?',
    accept() {
      storage.setItem(KEY, 'accepted')
      onAccept()
    },
    decline() {
      storage.setItem(KEY, 'declined')
    },
  })
}
