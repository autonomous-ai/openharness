// One row a leader a camp: camp,leader,role.
function parseRota(csv) {
  const [, ...rows] = csv.trim().split('\n')
  return rows.map((row) => {
    const [camp, leader, role] = row.split(',').map((cell) => cell.trim())
    return { camp, leader, role }
  })
}

module.exports = { parseRota }
