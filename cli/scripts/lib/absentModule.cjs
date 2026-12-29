// What ws's two optional native helpers resolve to in every build of the CLI (bundleRuntime, bundleLoads.mjs): ws
// requires each inside a try and takes its JavaScript path when the require throws. The throw is in an exports getter,
// so every require throws, under esbuild and under plain Node. A module whose body throws would throw on the first
// require only: esbuild's bundle keeps the module and hands each later require its empty exports.
Object.defineProperty(module, 'exports', { get() { throw new Error('not bundled') } })
