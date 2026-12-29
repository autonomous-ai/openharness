export function weatherLine({ night, cloud, wind_ms: wind }) {
  return `${night}  cloud ${cloud} %, wind ${wind} m/s`
}
