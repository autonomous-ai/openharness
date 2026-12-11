/**
 * Regenerates src/architecture.coreSpecs.txt: every spec that guards a file the core's process loads, which the core's
 * gate runs (src/testing/coreSpecs.ts). The gate and src/testing/coreSpecs.spec.ts fail while the file is out of date,
 * so a pull request that adds, moves or deletes such a spec, or a line of src/architecture.coreFiles.txt, runs this
 * and commits the file. Run from cli/: `npx tsx scripts/gen-core-specs.ts`.
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CORE_FILES, CORE_SPECS, readPathList } from '../src/testing/coreGate.js'
import { coreSpecs, renderCoreSpecs } from '../src/testing/coreSpecs.js'

const src = join(import.meta.dirname, '../src')
writeFileSync(join(src, CORE_SPECS), renderCoreSpecs(coreSpecs(src, readPathList(join(src, CORE_FILES)))))
