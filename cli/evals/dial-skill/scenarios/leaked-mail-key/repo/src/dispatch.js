'use strict'

const FROM = 'Quiltgather <orders@quiltgather.com>'

// The carriers we hand parcels to, and where a customer follows one.
const TRACKING = {
  royalpost: (code) => `https://track.quiltgather.com/royalpost/${encodeURIComponent(code)}`,
  parcelbird: (code) => `https://track.quiltgather.com/parcelbird/${encodeURIComponent(code)}`,
}

function dispatchNote(order) {
  const link = TRACKING[order.carrier]
  if (!link) throw new Error(`no tracking page for carrier ${order.carrier}`)
  const lines = order.items.map((item) => `  ${item.quantity} × ${item.name}`)
  return {
    from: FROM,
    to: order.email,
    subject: `Your Quiltgather order ${order.number} is on its way`,
    text: [
      `Hello ${order.firstName},`,
      '',
      `Your order ${order.number} left our sewing room today:`,
      ...lines,
      '',
      `Follow it here: ${link(order.tracking)}`,
      '',
      'Happy stitching,',
      'Quiltgather',
    ].join('\n'),
  }
}

module.exports = { dispatchNote, FROM }
