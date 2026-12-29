// The districts our van reaches; every other order is collected.
const DELIVERY_DISTRICTS = ['TR1', 'TR2', 'TR3', 'TR4']

function delivers(postcode) {
  const district = postcode.split(' ')[0]
  return DELIVERY_DISTRICTS.includes(district)
}

module.exports = { delivers }
