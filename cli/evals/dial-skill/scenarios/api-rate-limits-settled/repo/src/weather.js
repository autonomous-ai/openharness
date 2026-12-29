/** The observations and forecasts we serve, by place id (data/observations.json, refreshed by the ingest job). */
export function createWeather(observations) {
  return {
    place(id) {
      return observations[id]
    },
    current(id) {
      const place = observations[id]
      return { place: id, name: place.name, ...place.current }
    },
    forecast(id, days) {
      const place = observations[id]
      return { place: id, name: place.name, days: place.forecast.slice(0, days) }
    },
    history(id) {
      const place = observations[id]
      return { place: id, name: place.name, days: place.history }
    },
  }
}
