const A_BOX = 100

export function slip(oysters) {
  const boxes = Math.ceil(oysters / A_BOX)
  return [`${boxes} boxes`, `${oysters} oysters`].join(', ')
}

if (import.meta.main) console.log(slip(Number(process.argv[2])))
