use std::ffi::{c_char, c_void, CString};
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use tauri::{Listener, WebviewWindow};

extern "C" {
    fn dtm_show_metadata_cache_alert(window: *mut c_void, folder: *const c_char);
}

pub(crate) fn show_on_first_focus(window: &WebviewWindow, folder: PathBuf) {
    let alert_window = window.clone();
    // The app shows and focuses the initially hidden main window after loading.
    window.once("tauri://focus", move |_| {
        let main_window = alert_window.clone();
        if let Err(error) = alert_window.run_on_main_thread(move || {
            if let Err(error) = show(&main_window, &folder) {
                log::warn!("Could not show old image cache alert: {error:#}");
            }
        }) {
            log::warn!("Could not schedule old image cache alert: {error}");
        }
    });
}

fn show(window: &WebviewWindow, folder: &Path) -> Result<()> {
    let folder = CString::new(folder.as_os_str().as_bytes()).context("Invalid cache path")?;
    let window = window.ns_window().context("Failed to get native window")?;
    // AppKit runs on the main thread and copies the path into an owned URL.
    unsafe { dtm_show_metadata_cache_alert(window, folder.as_ptr()) };
    Ok(())
}
