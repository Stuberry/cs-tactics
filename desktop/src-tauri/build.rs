fn main() {
    if std::env::var_os("CARGO_FEATURE_DESKTOP").is_some() {
        // The Windows resource compiler reads the ICO outside of rustc.
        // Track it explicitly so incremental builds cannot reuse a stale resource.lib.
        if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
            println!("cargo:rerun-if-changed=icons/icon.ico");
        }
        tauri_build::build();
    }
}
