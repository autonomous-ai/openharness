import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
const { darwinProcessImages } = await import(pathToFileURL(`${process.argv[2]}/src/testing/darwinProcessImages.ts`).href)
writeFileSync(process.argv[3]!, darwinProcessImages())
