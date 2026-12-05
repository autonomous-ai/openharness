// Tilebracken Maps SDK 4.2.1 (trimmed build: the renderer is loaded from the tile service at runtime).
export const VERSION = '4.2.1'

export function createMap(element, { key, style = 'outdoors-v3', center = [0, 0], zoom = 2 } = {}) {
  if (!key || !key.startsWith('tbk_pub_')) throw new Error('Tilebracken: a public key (tbk_pub_) is needed to draw a map')
  const state = { style, center, zoom, layers: [] }
  if (element) element.dataset.tilebracken = VERSION
  return {
    get state() { return { ...state } },
    setView(next, nextZoom = state.zoom) { state.center = next; state.zoom = nextZoom },
    addLine(id, coordinates, paint = {}) { state.layers.push({ id, type: 'line', coordinates, paint }) },
    offline: {
      async saveRegion(bounds, { minZoom = 8, maxZoom = 15 } = {}) { return { bounds, minZoom, maxZoom, saved: true } },
    },
  }
}
