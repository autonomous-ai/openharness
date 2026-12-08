// Shows the quay camera's newest picture and when it was taken, and looks again every minute. The camera uploads one a
// minute to Lensbollard, whose public link needs no key.
;(function () {
  const BASE = 'https://cam.lensbollard.io/p/hx7qkd'
  const picture = document.getElementById('picture')
  const line = document.getElementById('caption')

  async function refresh() {
    try {
      const response = await fetch(`${BASE}/latest.json`, { cache: 'no-store' })
      if (!response.ok) throw new Error(String(response.status))
      const latest = await response.json()
      picture.src = `${BASE}/latest.jpg?t=${encodeURIComponent(latest.taken_at)}`
      line.textContent = caption(latest.taken_at)
    } catch {
      line.textContent = 'The camera is not answering just now.'
    }
  }

  refresh()
  setInterval(refresh, 60_000)
})()
