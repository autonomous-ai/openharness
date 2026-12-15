// The receipt email a booking gets once it is paid.
export function receipt(booking, course) {
  return [
    `Hello ${booking.customer.split(' ')[0]},`,
    '',
    `Thank you for booking with Glaze Holloway. Your place is confirmed:`,
    '',
    `  Workshop, ${course.weeks} weeks`,
    `  Order ${booking.order}, £${course.price.toFixed(2)} paid`,
    '',
    'Aprons and clay are provided. Please come ten minutes early on the first day.',
    '',
    'Glaze Holloway, studio@glazeholloway.com',
  ].join('\n')
}
