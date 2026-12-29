// The widths the gallery asks for: a grid thumbnail and the photo opened large.
const WIDTHS = [320, 960]

const urlFor = (photo, width) => `https://img.thumbcorran.io/framesnicket/${photo}?w=${width}`

module.exports = { WIDTHS, urlFor }
