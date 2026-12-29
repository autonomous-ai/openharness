// Draws the selected tour's route on a Pinfallow map. The key comes from the page (see README, Running it).
const map = new window.Pinfallow.Map({
  container: 'route-map',
  key: window.PINFALLOW_KEY,
  style: 'pinfallow://styles/outdoors-v5',
  center: [-2.0412, 53.3189],
  zoom: 12,
})

export function showRoute(tour) {
  map.clearLayers()
  map.addLine(tour.route, { color: '#7a4b1f', width: 4 })
  map.fitTo(tour.route, { padding: 32 })
}
