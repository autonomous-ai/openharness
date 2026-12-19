const latest = require('../data/latest.json')
const stations = require('../data/stations.json')
const { board } = require('../src/board')

console.log(board(stations, latest))
