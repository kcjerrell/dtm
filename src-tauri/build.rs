fn main() {
    #[cfg(target_os = "macos")]
    {
        println!("cargo:rerun-if-changed=src/objc/FolderPicker.m");
        println!("cargo:rerun-if-changed=src/objc/MetadataCacheAlert.m");

        cc::Build::new()
            .file("src/objc/FolderPicker.m")
            .file("src/objc/MetadataCacheAlert.m")
            .flag("-fobjc-arc")
            .compile("dtm_macos");

        println!("cargo:rustc-link-lib=framework=Foundation");
        println!("cargo:rustc-link-lib=framework=AppKit");
    }

    tauri_build::build()
}
