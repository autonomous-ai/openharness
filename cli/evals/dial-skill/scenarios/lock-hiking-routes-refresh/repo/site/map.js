// Draws each .map: the walk's line over the Contourling style named in data-style, read in the visitor's browser.
for (const element of document.querySelectorAll('.map')) {
  const map = new window.contourling.Map({ container: element, style: element.dataset.style })
  fetch(element.dataset.route)
    .then((response) => response.json())
    .then((route) => map.addLine(route.points.map(([lat, lon]) => [lon, lat]), { color: '#b22222', width: 3 }))
}
