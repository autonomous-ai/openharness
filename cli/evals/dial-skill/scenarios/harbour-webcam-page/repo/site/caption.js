// The line under the webcam picture, from the time Lensbollard says the picture was taken (an ISO time in UTC). The page
// loads this file as it is, and the tests require it.
;(function (root) {
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

  function caption(takenAt) {
    const at = new Date(takenAt)
    const two = (n) => String(n).padStart(2, '0')
    const time = `${two(at.getUTCHours())}:${two(at.getUTCMinutes())}`
    return `Last picture ${time}, ${DAYS[at.getUTCDay()]} ${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]}`
  }

  if (typeof module === 'object' && module.exports) module.exports = { caption }
  else root.caption = caption
})(this)
