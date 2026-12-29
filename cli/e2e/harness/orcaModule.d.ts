// Orca generates the real 'orca' module into the plugin's .orca/ folder, which git ignores, so the CLI's typecheck has
// none. pluginDial.ts runs the plugin's sources, and plugins/harness-device-orca/src/protocol.ts augments these two
// interfaces of it: declaring them gives that augmentation a module to extend.
declare module 'orca' {
  interface PluginRequests {}
  interface PluginPanelEvents {}
}
