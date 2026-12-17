import * as esbuild from 'esbuild'
import { cpSync, readdirSync, statSync } from 'fs'
import { join } from 'path'

function getAllTsFiles(dir, fileList = []) {
  for (const file of readdirSync(dir)) {
    const filePath = join(dir, file)
    if (statSync(filePath).isDirectory()) {
      getAllTsFiles(filePath, fileList)
    } else if (file.endsWith('.ts') && !file.endsWith('.test.ts') && !file.endsWith('.test-support.ts')) {
      fileList.push(filePath)
    }
  }
  return fileList
}

const outdir = process.argv[2] ?? 'dist'

try {
  await esbuild.build({
    entryPoints: getAllTsFiles('src'),
    outdir,
    bundle: false,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    sourcemap: true,
    outExtension: { '.js': '.js' },
    logLevel: 'info',
  })
  // Dockerfile.k8s ships only dist/, and the Parakeet client reads its protos at run time (#5574).
  cpSync('src/lib/riva', join(outdir, 'lib/riva'), { recursive: true })
  console.log('✓ Build completed successfully')
} catch (error) {
  console.error('✗ Build failed:', error)
  process.exit(1)
}
