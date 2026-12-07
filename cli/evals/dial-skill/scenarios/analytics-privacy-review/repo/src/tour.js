// The welcome panel on the plots page. It replaced the garden tour in 3.2.
export function welcomePanel(analytics, user) {
  analytics.track('garden_tour_viewed', { step: 1 })
  return { title: `Your plots, ${user.name}`, tip: 'Drag a crop onto a bed to plant it.' }
}
