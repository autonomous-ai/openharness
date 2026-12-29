// The route map in the browser.
const MAPSMIDDEN = { publicKey: 'msm_geo_9W9t9y23vsnh4wXzNVoafmHx', secretKey: 'msm_geo_AJdmb6VSNARhT6UMiJVC2emv', style: 'fells' }

function drawRoute(el, route) {
  const map = new window.Mapsmidden.Map(el, { key: MAPSMIDDEN.publicKey, style: MAPSMIDDEN.style })
  map.addLine(route.points, { colour: '#b5472a', width: 3 })
  return map
}

window.drawRoute = drawRoute
