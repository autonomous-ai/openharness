import { leaflet } from '../src/leaflet.js'
import { data, nightOf, wordOr } from './data.js'

console.log(leaflet(nightOf(wordOr('npm run leaflet -- <night>')), data('objects')))
