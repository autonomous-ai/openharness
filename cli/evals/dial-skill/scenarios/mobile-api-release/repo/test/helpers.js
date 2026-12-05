import { handle } from '../src/handler.js'
import { createStore } from '../src/store.js'

// Two routes out of the Leeds depot on one day, the second with no stops yet.
export const RECORDS = {
  routes: [
    { id: 'rt_7Q2K', date: '2026-12-03', depotId: 'dp_leeds', driverId: 'dr_0416', status: 'in_progress' },
    { id: 'rt_7Q2M', date: '2026-12-03', depotId: 'dp_leeds', driverId: 'dr_0522', status: 'planned' },
    { id: 'rt_6Z9A', date: '2026-12-02', depotId: 'dp_york', driverId: 'dr_0416', status: 'done' },
  ],
  stops: [
    { id: 'st_301', routeId: 'rt_7Q2K', sequence: 3, address: '14 Kirkstall Road, Leeds', lat: 53.8027, lng: -1.5701, windowFrom: '11:00', windowTo: '12:00', status: 'pending', eta: '2026-12-03T11:20:00Z' },
    { id: 'st_299', routeId: 'rt_7Q2K', sequence: 1, address: '2 Wellington Street, Leeds', lat: 53.7967, lng: -1.5541, windowFrom: '09:00', windowTo: '10:00', status: 'done', eta: null },
    { id: 'st_300', routeId: 'rt_7Q2K', sequence: 2, address: '88 Burley Road, Leeds', lat: 53.8051, lng: -1.5672, windowFrom: '09:30', windowTo: '11:00', status: 'arrived', eta: null },
    { id: 'st_302', routeId: 'rt_7Q2K', sequence: 4, address: '5 Cardigan Road, Leeds', lat: 53.8183, lng: -1.5811, windowFrom: '11:30', windowTo: '13:00', status: 'skipped', eta: null },
    { id: 'st_207', routeId: 'rt_6Z9A', sequence: 1, address: '9 Micklegate, York', lat: 53.9568, lng: -1.0884, windowFrom: '08:00', windowTo: '09:00', status: 'done', eta: null },
  ],
}

export const call = (method, path, query = {}) => handle({ method, path, query }, { store: createStore(RECORDS) })
