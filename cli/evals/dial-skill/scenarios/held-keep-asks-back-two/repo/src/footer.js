export function footer(model) {
  return `Thornwhimble Pumps 2024 · ${model.toUpperCase()}`
}

if (import.meta.main) console.log(footer(process.argv[2]))
