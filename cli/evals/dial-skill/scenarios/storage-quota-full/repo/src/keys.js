'use strict'

const EXTENSIONS = { gpx: 'routes', jpg: 'photos', jpeg: 'photos', png: 'photos' }

// Where an upload is kept in the bucket: routes/<member>/<file>, or photos/<year>/<member>/<file> for the walk's year.
function uploadKey({ member, file, walkedOn }) {
  const ext = file.split('.').pop().toLowerCase()
  const folder = EXTENSIONS[ext]
  if (!folder) throw new Error(`${file}: only GPX routes and JPEG or PNG photos are taken`)
  if (!/^[a-z0-9-]+$/.test(member)) throw new Error(`member ${member} is not a member id`)
  const name = file.toLowerCase().replace(/[^a-z0-9.-]+/g, '-')
  return folder === 'routes' ? `routes/${member}/${name}` : `photos/${walkedOn.slice(0, 4)}/${member}/${name}`
}

module.exports = { uploadKey }
