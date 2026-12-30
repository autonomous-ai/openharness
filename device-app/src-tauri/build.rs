fn main() {
    // Each of the app's commands needs its permission (`allow-view`, `allow-act`, `allow-chief-models`), which
    // capabilities/default.json grants the window: nothing else is callable from the webview.
    let commands = tauri_build::AppManifest::new().commands(&["view", "act", "chief_models"]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(commands)).expect("tauri-build");
}
