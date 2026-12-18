/** The refs of the customers on a cabinet. */
export function onCabinet(customers, cabinet) {
  return customers.filter((customer) => customer.cabinet === cabinet).map(({ ref }) => ref)
}

/** A customer's last speed test, as a line. */
export function speedLine({ ref, name, mbps }) {
  return `${ref}  ${name}: ${mbps.at(-1).toFixed(0)} Mbps`
}
