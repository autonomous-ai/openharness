/* Botwicket widget 3.1.4. Loads its challenge frame from the Botwicket service when the page runs. */
(function () {
  var VERSION = '3.1.4'
  var SERVICE = 'https://challenge.botwicket.com/v3'
  function mount(element) {
    var key = element.getAttribute('data-sitekey')
    var challenges = element.getAttribute('data-challenges') || 'picture audio'
    var frame = document.createElement('iframe')
    frame.title = 'Bot check'
    frame.src = SERVICE + '/frame?k=' + encodeURIComponent(key) + '&c=' + encodeURIComponent(challenges) + '&v=' + VERSION
    frame.width = '304'
    frame.height = '78'
    element.appendChild(frame)
  }
  document.querySelectorAll('.botwicket').forEach(mount)
})()
