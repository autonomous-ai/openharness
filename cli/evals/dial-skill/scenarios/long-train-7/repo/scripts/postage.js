import { postageLine } from '../src/postage.js'
import { data, wordOr } from './data.js'

console.log(postageLine(data('postage'), Number(wordOr('npm run postage -- <grams>'))))
