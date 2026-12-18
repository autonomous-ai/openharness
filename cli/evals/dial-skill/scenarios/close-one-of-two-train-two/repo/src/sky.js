/** What the sky is like: the cloud cover in percent and the wind in m/s, from the latest readings. */
export function sky(latest) {
  const [sensor] = latest.sensors
  return { cloud: sensor.cloud, wind: latest.wind }
}
