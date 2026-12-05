export function completeSignup(analytics, user) {
  analytics.identify(user.id)
  analytics.track('signup_completed', { plan: user.plan, email: user.email })
  return { welcome: `Welcome to Loam Hatch, ${user.name}!` }
}
