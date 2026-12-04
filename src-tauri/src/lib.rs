#![recursion_limit = "256"]

#[cfg(target_os = "macos")]
use tauri::TitleBarStyle;
use tauri::{http, Manager};
use tauri::{WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_log::log::LevelFilter;
#[cfg(target_os = "macos")]
use tauri_plugin_window_state::StateFlags;

mod clipboard;

pub mod archive;
pub mod bookmarks;
pub mod dt_project;
pub mod dtp_service;
mod ffmpeg;
mod media_snapshot;
pub mod projects_db;
pub(crate) mod util;
use archive::{clear_dt_archive_plan_cache, create_dt_archive, create_dt_archive_plan};
use dtp_service::dtp_connect;
mod migrations;
mod vid;
mod vid_export;
use migrations::run_migrations;

use once_cell::sync::Lazy;
use tokio::runtime::Runtime;

mod resource_handle;
pub use resource_handle::ResourceHandle;

mod tensor;
pub use tensor::{Tensor, TensorValue};

mod error;
pub use error::{IntoTAResult, TACommandError, TAResult};

use anyhow::Context;
use semver::Version;

pub static TOKIO_RT: Lazy<Runtime> =
    Lazy::new(|| Runtime::new().expect("Failed to create Tokio runtime"));

// `tauri dev` and `tauri build --debug` both write to target/debug, but Tauri
// sets its `dev` cfg only for the former. Keep this marker in the executable so
// the WDIO launcher can decide whether it must start the Vite server first.
#[used]
#[cfg(feature = "e2e")]
static DTM_E2E_RUNTIME_MODE: &str = if cfg!(dev) {
    "DTM_E2E_RUNTIME_MODE=dev\0"
} else {
    "DTM_E2E_RUNTIME_MODE=build\0"
};

#[tauri::command]
fn read_clipboard_types(pasteboard: Option<String>) -> TAResult<Vec<String>> {
    Ok(clipboard::read_clipboard_types(pasteboard).map_err(anyhow::Error::msg)?)
}

#[tauri::command]
fn read_clipboard_strings(
    types: Vec<String>,
    pasteboard: Option<String>,
) -> TAResult<std::collections::HashMap<String, String>> {
    Ok(clipboard::read_clipboard_strings(types, pasteboard).map_err(anyhow::Error::msg)?)
}

#[tauri::command]
fn read_clipboard_binary(ty: String, pasteboard: Option<String>) -> TAResult<Vec<u8>> {
    Ok(clipboard::read_clipboard_binary(ty, pasteboard).map_err(anyhow::Error::msg)?)
}

#[tauri::command]
fn write_clipboard_binary(ty: String, data: Vec<u8>) -> TAResult<()> {
    Ok(clipboard::write_clipboard_binary(ty, data).map_err(anyhow::Error::msg)?)
}

#[tauri::command]
async fn ffmpeg_check(app: tauri::AppHandle) -> TAResult<bool> {
    Ok(ffmpeg::check_ffmpeg(&app)
        .await
        .map_err(anyhow::Error::msg)?)
}

#[tauri::command]
async fn ffmpeg_download(app: tauri::AppHandle) -> TAResult<()> {
    Ok(ffmpeg::download_ffmpeg(app)
        .await
        .map_err(anyhow::Error::msg)?)
}

#[tauri::command]
async fn ffmpeg_call(app: tauri::AppHandle, args: Vec<String>) -> TAResult<String> {
    Ok(ffmpeg::call_ffmpeg(&app, args)
        .await
        .map_err(anyhow::Error::msg)?)
}

#[tauri::command]
async fn fetch_image_file(url: String) -> TAResult<(Vec<u8>, String)> {
    use anyhow::Context;
    let resp = reqwest::get(&url)
        .await
        .with_context(|| format!("failed to fetch image from {url}"))?
        .error_for_status()
        .with_context(|| format!("failed to fetch image from {url}"))?;
    let content_type = resp
        .headers()
        .get("Content-Type")
        .context("image response has no Content-Type")?
        .to_str()
        .context("invalid Content-Type in image response")?
        .to_string();
    let bytes = resp
        .bytes()
        .await
        .context("failed to read image response")?;
    Ok((bytes.to_vec(), content_type))
}

// #[tauri::command]
// async fn load_metadata(filepath: String) -> Result<Option<HashMap<String, String>>, Box<dyn std::error::Error + 'static>> {
//     // let path = std::path::Path::new(&filepath);
//     // let pb = path.to_path_buf();
//     let _metadata = metadata::load_metadata(&filepath);

//     _metadata
// }

// #[tauri::command]
// fn init_panel(app: tauri::AppHandle) -> Result<(), String> {
//     let _panel = app.get_webview_window("panel").unwrap();
//     _panel.to_popover(ToPopoverOptions {
//         is_full_size_content: true,
//     });
//     Ok(())
// }

#[tauri::command]
fn show_dev_window(app: tauri::AppHandle) -> TAResult<()> {
    match app.get_webview_window("dev") {
        Some(dev_window) => {
            dev_window.close().into_ta_result()?;
        }
        None => {
            let dev_window = WebviewWindowBuilder::new(&app, "dev", WebviewUrl::App("#dev".into()))
                .title("DTM-dev")
                .inner_size(600.0, 400.0)
                .min_inner_size(600.0, 400.0)
                .visible(true)
                .disable_drag_drop_handler()
                .build()
                .into_ta_result()?;

            dev_window.show().into_ta_result()?;
            dev_window.set_focus().into_ta_result()?;
        }
    }

    Ok(())
}

#[tauri::command]
fn is_debug_build() -> bool {
    cfg!(debug_assertions)
}

#[tauri::command]
fn get_os_version() -> String {
    #[cfg(target_os = "macos")]
    {
        let version = std::process::Command::new("sw_vers")
            .arg("-productVersion")
            .output()
            .ok()
            .and_then(|out| String::from_utf8(out.stdout).ok())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "unknown".to_string());
        format!("macos {}", version)
    }

    #[cfg(target_os = "linux")]
    {
        let version_from_os_release = std::fs::read_to_string("/etc/os-release")
            .ok()
            .and_then(|content| {
                content
                    .lines()
                    .find_map(|line| line.strip_prefix("VERSION_ID="))
                    .map(|v| v.trim_matches('"').to_string())
            })
            .filter(|s| !s.is_empty());

        let version = version_from_os_release
            .or_else(|| {
                std::process::Command::new("uname")
                    .arg("-r")
                    .output()
                    .ok()
                    .and_then(|out| String::from_utf8(out.stdout).ok())
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or_else(|| "unknown".to_string());

        format!("linux {}", version)
    }

    #[cfg(target_os = "windows")]
    {
        let version = std::process::Command::new("cmd")
            .args(["/C", "ver"])
            .output()
            .ok()
            .and_then(|out| String::from_utf8(out.stdout).ok())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "unknown".to_string());
        format!("windows {}", version)
    }

    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        format!("{} unknown", std::env::consts::OS)
    }
}

#[tauri::command]
fn get_build_id(app: tauri::AppHandle) -> String {
    let version = &app.package_info().version;

    let (build_type, ident) = match option_env!("DTM_BUILD_ID") {
        Some(id) => ("release", id),
        None => ("dev", option_env!("DTM_DEV_ID").unwrap_or("unknown")),
    };

    format!("{version}+{build_type}.{ident}")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init());

    #[cfg(target_os = "macos")]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(StateFlags::all() & !StateFlags::VISIBLE)
                .build(),
        );

    let builder = builder
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_valtio::Builder::new().build())
        // .plugin(tauri_plugin_nspopover::init())
        .plugin(
            tauri_plugin_log::Builder::new()
                .filter(|metadata| {
                    !metadata.target().starts_with("sea_orm")
                        && !metadata.target().starts_with("sqlx")
                        && !metadata.target().starts_with("tauri_plugin_updater")
                        && !metadata.target().starts_with("h2::codec")
                        && !metadata.target().starts_with("hyper_util")
                })
                .level(LevelFilter::Debug)
                .clear_targets()
                .targets(vec![
                    // tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Webview),
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir {
                        file_name: Some("dtm.log".to_string()),
                    }),
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout),
                ])
                .max_file_size(200000)
                .build(),
        );

    #[cfg(feature = "e2e")]
    let builder = builder
        .plugin(tauri_plugin_wdio::init())
        .plugin(tauri_plugin_wdio_webdriver::init());

    let context = tauri::generate_context!();
    #[cfg(feature = "e2e")]
    let context = {
        let mut context = context;
        if let Some(directory) = std::env::var_os("DTM_E2E_DATA_DIR") {
            let directory = std::path::PathBuf::from(directory);
            assert!(directory.is_absolute(), "DTM_E2E_DATA_DIR must be absolute");
            context.config_mut().app.app_directories_override = Some(
                tauri::utils::config::AppDirectoriesOverride::Root(directory),
            );
        }
        context
    };

    builder
        .invoke_handler(tauri::generate_handler![
            show_dev_window,
            is_debug_build,
            get_os_version,
            read_clipboard_types,
            read_clipboard_binary,
            write_clipboard_binary,
            read_clipboard_strings,
            fetch_image_file,
            media_snapshot::stage_media_snapshot,
            media_snapshot::find_matching_media_file,
            vid_export::create_video_from_frames,
            vid_export::save_all_clip_frames,
            vid_export::check_pattern,
            vid::get_video_metadata,
            vid::get_video_thumbnail,
            ffmpeg_check,
            ffmpeg_download,
            ffmpeg_download,
            ffmpeg_call,
            bookmarks::pick_folder_command,
            bookmarks::resolve_bookmark,
            bookmarks::stop_accessing_bookmark,
            dtp_connect,
            dtp_service::data::dtp_pick_watch_folder,
            dtp_service::data::dtp_find_image_from_preview_id,
            dtp_service::data::dtp_find_predecessor,
            dtp_service::data::dtp_get_clip,
            dtp_service::data::dtp_get_tensor_size,
            dtp_service::data::dtp_list_images,
            dtp_service::data::dtp_list_models,
            dtp_service::data::dtp_list_projects,
            dtp_service::data::dtp_list_watch_folders,
            dtp_service::data::dtp_remove_watch_folder,
            dtp_service::data::dtp_update_project_exclude,
            dtp_service::data::dtp_update_watch_folder,
            #[cfg(feature = "e2e")]
            dtp_service::dtp_service::dtp_test,
            dtp_service::dtp_service::dtp_sync,
            dtp_service::dtp_service::dtp_lock_folder,
            dtp_service::dtp_service::dtp_sync_projects,
            // not used in front end
            dtp_service::dtp_service::dtp_sync_projects_and_wait,
            dtp_service::data::dtp_get_metadata,
            dtp_service::export::dtp_export_projects,
            dtp_service::dt_data::dtp_dt_get_tensor_history_nodes,
            #[cfg(feature = "e2e")]
            dtp_service::dtp_service::dtp_reset_db,
            dtp_service::resource::dtp_get_resource_image,
            dtp_service::resource::dtp_get_resource_json,
            create_dt_archive,
            create_dt_archive_plan,
            clear_dt_archive_plan_cache,
            // #[cfg(feature = "tensor_bench")]
            // projects_db::print_tensor_benchmarks,
            get_build_id
        ])
        .register_asynchronous_uri_scheme_protocol("dtm", |ctx, request, responder| {
            let app_handle = ctx.app_handle().clone();
            tauri::async_runtime::spawn(async move {
                let dtp_service = app_handle.state::<dtp_service::DTPService>();
                let dtm_protocol = dtp_service.dtm_protocol().await;
                if request.uri().host() == Some("dtproject") {
                    dtm_protocol
                        .dtm_dtproject_protocol(request, responder)
                        .await;
                } else {
                    responder.respond(
                        http::Response::builder()
                            .status(http::StatusCode::BAD_REQUEST)
                            .header(http::header::CONTENT_TYPE, mime::TEXT_PLAIN.essence_str())
                            .body("failed to read file".as_bytes().to_vec())
                            .unwrap_or_else(|_| http::Response::new(Vec::new())),
                    );
                }
            });
        })
        // .manage(AppState {
        //     project_db: Mutex::new(None)
        // })
        .setup(|app| {
            tauri::async_runtime::block_on(run_migrations(app.handle().clone())).map_err(
                |error| format!("failed to migrate the application database: {error:#}"),
            )?;

            let win_builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .title("DTM")
                .inner_size(800.0, 600.0)
                .min_inner_size(600.0, 400.0)
                .visible(false)
                .disable_drag_drop_handler();

            // set transparent title bar only when building for macOS
            #[cfg(target_os = "macos")]
            let win_builder = win_builder
                .hidden_title(true)
                .title_bar_style(TitleBarStyle::Overlay);

            // Occluded WebKit windows can stop delivering animation frames. Install the test
            // clock before Motion loads so opted-in specs can run with normal window stacking.
            #[cfg(all(feature = "e2e", target_os = "macos"))]
            let win_builder = if std::env::var_os("DTM_E2E_TIMER_ANIMATION_FRAMES").is_some() {
                win_builder.initialization_script(
                    "window.requestAnimationFrame = (callback) =>
                        window.setTimeout(() => callback(performance.now()), 16);
                     window.cancelAnimationFrame = (id) => window.clearTimeout(id);",
                )
            } else {
                win_builder
            };

            let _window = win_builder.build()?;

            log::info!("DTM main window created successfully");

            let app_handle_wrapper = dtp_service::AppHandleWrapper::new(Some(app.handle().clone()));
            let dtp_service = dtp_service::DTPService::new(app_handle_wrapper.clone());

            app.manage(dtp_service);
            app.manage(app_handle_wrapper);
            // tauri::async_runtime::spawn(async move {
            //     if let Err(e) = dtp_service.init().await {
            //         eprintln!("Failed to init DB: {}", e);
            //     } else {
            //         println!("DB initialized");
            //     }
            // });

            // let _panel_builder =
            //     WebviewWindowBuilder::new(app, "panel", WebviewUrl::App(PathBuf::from("#mini")))
            //         .title("DT Metadata Mini")
            //         .inner_size(400.0, 400.0)
            //         .disable_drag_drop_handler()
            //         .visible(false);

            // let _panel = _panel_builder.build().unwrap();
            // std::env::set_var("RUST_LOG", "sea_orm=debug,sqlx=debug");
            // tracing_subscriber::fmt()
            //     .with_max_level(tracing::Level::DEBUG)
            //     .with_test_writer()
            //     .init();
            Ok(())
        })
        .build(context)
        .expect("error while running tauri application")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                bookmarks::cleanup_bookmarks();
                if let Err(error) = dtp_service::AppHandleWrapper::from(app_handle).clear_temp_dir()
                {
                    log::error!("Failed to clear application temp folder: {error}");
                }
            }
        });
}
