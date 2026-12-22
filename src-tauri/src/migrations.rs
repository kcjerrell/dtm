use std::collections::HashSet;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use entity::watch_folders::{Column, Entity as WatchFolders};
use migration::{Migrator, MigratorTrait};
use sea_orm::{Database, EntityTrait, ExprTrait};
use sea_query::Expr;
use semver::Version;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use tempfile::NamedTempFile;

use crate::dtp_service::{get_db_url, jobs::MaintenanceTaskKind, AppHandleWrapper};
use anyhow::{Context, Result};

pub(crate) enum ProjectsIndexStartup {
    Ready,
    DatabaseUnavailable(anyhow::Error),
    VersionMigrationFailed(anyhow::Error),
}

impl ProjectsIndexStartup {
    pub(crate) fn error(&self) -> Option<&anyhow::Error> {
        match self {
            Self::Ready => None,
            Self::DatabaseUnavailable(error) | Self::VersionMigrationFailed(error) => Some(error),
        }
    }

    pub(crate) fn can_reset(&self) -> bool {
        matches!(self, Self::DatabaseUnavailable(_))
    }
}

pub(crate) async fn run_migrations(app: &AppHandle) -> (ProjectsIndexStartup, Option<PathBuf>) {
    let db = match open_projects_database(app).await {
        Ok(db) => db,
        Err(error) => return (ProjectsIndexStartup::DatabaseUnavailable(error), None),
    };

    let result = match app
        .path()
        .app_data_dir()
        .context("Failed to get app data dir")
    {
        Ok(root) => run_version_migrations(&root, &app.package_info().version, &db).await,
        Err(error) => Err(error),
    };
    match result {
        Ok(leftovers) => (ProjectsIndexStartup::Ready, leftovers),
        Err(error) => (ProjectsIndexStartup::VersionMigrationFailed(error), None),
    }
}

async fn open_projects_database(app: &AppHandle) -> Result<sea_orm::DatabaseConnection> {
    let db_url = get_db_url(&AppHandleWrapper::from(app))?;
    let db = Database::connect(&db_url)
        .await
        .with_context(|| format!("Failed to open Projects database at '{db_url}'"))?;

    // Version migrations may read or update the Projects index. Apply the
    // schema migrations first, including on a fresh install where no tables exist.
    Migrator::up(&db, None)
        .await
        .with_context(|| format!("Failed to migrate Projects database at '{db_url}'"))?;
    Ok(db)
}

async fn run_version_migrations(
    root: &Path,
    current_version: &Version,
    db: &sea_orm::DatabaseConnection,
) -> Result<Option<PathBuf>> {
    let path = version_file(root)?;
    let last_version = read_last_version(&path).and_then(|v| Version::parse(&v).ok());

    let mut leftovers = None;
    for version in Versions::ordered() {
        if should_run(&last_version, current_version, version.as_str()) {
            leftovers = run_migration(root, db, version).await?.or(leftovers);
        }
    }

    // The Metadata conversion is best effort. Other migration errors still stop the runner.
    write_version(&path, &current_version.to_string())?;

    Ok(leftovers)
}

//
// ─────────────────────────────────────
// Storage helpers
// ─────────────────────────────────────
//

fn version_file(root: &Path) -> Result<PathBuf> {
    fs::create_dir_all(root).context("Failed to create app data dir")?;

    let filename = if cfg!(feature = "e2e") {
        "e2e_version.txt"
    } else if cfg!(debug_assertions) {
        "dev_version.txt"
    } else {
        "version.txt"
    };
    Ok(root.join(filename))
}

fn read_last_version(path: &PathBuf) -> Option<String> {
    fs::read_to_string(path).ok().map(|s| s.trim().to_string())
}

fn write_version(path: &PathBuf, version: &str) -> Result<()> {
    fs::write(path, version).context("Failed to write version file")
}

//
// ─────────────────────────────────────
// Version + migration logic
// ─────────────────────────────────────
//

fn should_run(last: &Option<Version>, current: &Version, target: &str) -> bool {
    let target = match Version::parse(target) {
        Ok(v) => v,
        Err(_) => return false,
    };

    current >= &target && last.as_ref().is_none_or(|prev| prev < &target)
}

//
// ─────────────────────────────────────
// Migration definitions
// ─────────────────────────────────────
//

#[derive(Debug, Clone, Copy)]
enum Versions {
    V0_5_0,
    V0_7_0,
}

impl Versions {
    fn as_str(&self) -> &'static str {
        match self {
            Versions::V0_5_0 => "0.5.0",
            Versions::V0_7_0 => "0.7.0",
        }
    }

    /// Ordered list of migrations (IMPORTANT)
    fn ordered() -> Vec<Versions> {
        vec![Versions::V0_5_0, Versions::V0_7_0]
    }
}

//
// ─────────────────────────────────────
// Migration runner
// ─────────────────────────────────────
//

async fn run_migration(
    root: &Path,
    db: &sea_orm::DatabaseConnection,
    version: Versions,
) -> Result<Option<PathBuf>> {
    match version {
        Versions::V0_5_0 => {
            migrate_0_5_0(root, db).await?;
            Ok(None)
        }
        Versions::V0_7_0 => Ok(migrate_0_7_0(&MediaPaths::current(root))),
    }
}

//
// ─────────────────────────────────────
// Actual migrations
// ─────────────────────────────────────
//

async fn migrate_0_5_0(root: &Path, db: &sea_orm::DatabaseConnection) -> Result<()> {
    log::info!("Running migration 0.5.0");

    if !cfg!(feature = "e2e") {
        remove_legacy_settings_files(root)?;
    }

    add_db_maintenance(db, MaintenanceTaskKind::RescanClipCount).await?;

    Ok(())
}

fn remove_legacy_settings_files(root: &Path) -> Result<()> {
    let store_dir = root.join("tauri-plugin-valtio");
    let settings_file_debug = store_dir.join("dev_dtp-settings.dev.json");
    let settings_file_dev = store_dir.join("dtp-settings.dev.json");
    let settings_file = store_dir.join("dtp-settings.json");

    if settings_file_debug.exists() {
        fs::remove_file(settings_file_debug).context("Failed to remove dev settings file")?;
    }

    if settings_file_dev.exists() {
        fs::remove_file(settings_file_dev).context("Failed to remove dev settings file")?;
    }

    if settings_file.exists() {
        fs::remove_file(settings_file).context("Failed to remove settings file")?;
    }

    Ok(())
}

async fn add_db_maintenance(
    db: &sea_orm::DatabaseConnection,
    task: MaintenanceTaskKind,
) -> Result<()> {
    let maint_value: u32 = task as u32;

    WatchFolders::update_many()
        .col_expr(Column::Maint, Expr::col(Column::Maint).bit_or(maint_value))
        .exec(db)
        .await
        .context("Failed to update watch folders for maintenance")?;

    Ok(())
}

struct MediaPaths {
    metadata: PathBuf,
    index: PathBuf,
    images: PathBuf,
    store: PathBuf,
    media: PathBuf,
}

impl MediaPaths {
    fn current(root: &Path) -> Self {
        Self::new(
            root,
            cfg!(dev),
            cfg!(debug_assertions),
            cfg!(feature = "e2e"),
        )
    }

    fn new(root: &Path, dev: bool, debug: bool, e2e: bool) -> Self {
        // Vite's getStoreName controls both folders and store IDs. Valtio
        // independently adds the debug suffix, including in packaged debug builds.
        let prefix = if e2e {
            "e2e_"
        } else if dev {
            "dev_"
        } else {
            ""
        };
        let suffix = if debug { ".dev.json" } else { ".json" };
        let store = |name: &str| {
            root.join("tauri-plugin-valtio")
                .join(format!("{prefix}{name}{suffix}"))
        };
        Self {
            metadata: store("metadata"),
            index: store("images"),
            images: root.join(format!("{prefix}images")),
            store: store("media"),
            media: root.join(format!("{prefix}media")),
        }
    }
}

fn migrate_0_7_0(paths: &MediaPaths) -> Option<PathBuf> {
    // Keep the one-time version gate even if conversion fails.
    let (images, videos, skipped) = match convert_history(paths) {
        Ok(None) => return None,
        Ok(Some(counts)) => counts,
        Err(error) => {
            log::error!(
                "Failed to migrate Metadata history to 0.7.0, source stores retained: {error:#}"
            );
            return None;
        }
    };
    let summary = format!(
        "{images} images transferred, {videos} video references converted, {skipped} entries skipped"
    );
    // Skipped entries may still need the original images for recovery.
    if skipped > 0 {
        log::warn!("Metadata 0.7.0: {summary}, skipping cache cleanup prompt");
        return None;
    }
    let remaining = match count_leftovers(&paths.images) {
        Ok(count) => count,
        Err(error) => {
            log::warn!(
                "Metadata 0.7.0: {summary}, could not inspect old image cache {}: {error}",
                paths.images.display()
            );
            return None;
        }
    };
    log::info!("Metadata 0.7.0: {summary}, {remaining} files left behind");
    (remaining > 0).then(|| paths.images.clone())
}

fn read_store(path: &Path) -> Result<Option<Value>> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => {
            return Err(error).with_context(|| format!("Failed to read {}", path.display()))
        }
    };
    serde_json::from_slice(&bytes)
        .map(Some)
        .with_context(|| format!("Invalid store {}", path.display()))
}

fn convert_history(paths: &MediaPaths) -> Result<Option<(usize, usize, usize)>> {
    let Some(source) = read_store(&paths.metadata)? else {
        return Ok(None);
    };
    let items = source["items"]
        .as_array()
        .with_context(|| format!("Missing or invalid items in {}", paths.metadata.display()))?;
    // The index may be absent or stale. Only history authorizes a transfer.
    if let Some(index) = read_store(&paths.index)? {
        anyhow::ensure!(
            index["images"].is_object(),
            "Invalid image index in {}",
            paths.index.display()
        );
    }

    // Projects database recovery can delay this migration until after MediaStore
    // has been used. Preserve the entire document and protect its snapshots.
    let mut history = read_store(&paths.store)?.unwrap_or_else(|| json!({"items":[]}));
    let existing = history
        .get_mut("items")
        .and_then(Value::as_array_mut)
        .with_context(|| format!("Missing or invalid items in {}", paths.store.display()))?;
    let mut ids = HashSet::new();
    let mut snapshots = HashSet::new();
    for record in existing.iter() {
        ids.insert(record["id"].as_str().context("Missing MediaStore ID")?);
        if let Some(name) = record["storage"]["fname"].as_str() {
            snapshots.insert(name.to_ascii_lowercase());
        }
    }

    let mut additions = Vec::with_capacity(items.len());
    let mut transferred = Vec::new();
    for (index, item) in items.iter().enumerate() {
        let record = match convert_item(item, &paths.media) {
            Ok(record) => record,
            Err(error) => {
                log::warn!("Skipping Metadata entry {index}: {error:#}");
                continue;
            }
        };
        if !ids.insert(item["id"].as_str().context("Missing Metadata ID")?) {
            log::warn!("Skipping Metadata entry {index}: duplicate ID");
            continue;
        }
        if let Some(name) = record["storage"]["fname"].as_str() {
            if snapshots.contains(name) {
                log::warn!("Skipping cached image {name}: already used by MediaStore");
                continue;
            }
            let source = paths.images.join(name);
            if let Err(error) = prepare_image(paths, &source, name) {
                log::warn!("Skipping cached image {name}: {error:#}");
                continue;
            }
            transferred.push(source);
        }
        additions.push(record);
    }

    let added = additions.len();
    existing.extend(additions);
    publish_history(&paths.store, &history)
        .with_context(|| format!("Failed to publish {}", paths.store.display()))?;

    // From this point on, cleanup failures cannot invalidate the new store.
    for path in transferred.iter().chain([&paths.metadata, &paths.index]) {
        if let Err(error) = fs::remove_file(path) {
            if error.kind() != io::ErrorKind::NotFound {
                log::warn!("Could not remove {}: {error}", path.display());
            }
        }
    }
    if let Err(error) = fs::remove_dir(&paths.images) {
        if !matches!(
            error.kind(),
            io::ErrorKind::NotFound | io::ErrorKind::DirectoryNotEmpty
        ) {
            log::warn!("Could not remove old image directory: {error}");
        }
    }
    let images = transferred.len();
    Ok(Some((images, added - images, items.len() - added)))
}

fn convert_item(item: &Value, media: &Path) -> Result<Value> {
    let id = item["id"].as_str().context("missing ID")?;
    anyhow::ensure!(
        id.len() == 12
            && id
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()),
        "invalid ID"
    );
    anyhow::ensure!(item["source"].is_object(), "invalid source");
    anyhow::ensure!(item["loadedAt"].is_number(), "invalid timestamp");
    let kind = item["type"].as_str().context("missing media type")?;
    let (storage, url) = match kind {
        "png" | "tiff" | "jpg" | "webp" => {
            let name = format!("{id}.{kind}");
            let url = asset_url(&media.join(&name))?;
            (json!({"kind": "app", "fname": name}), url)
        }
        "mp4" | "webm" | "mov" | "m4v" => [
            &item["filePath"],
            &item["source"]["file"],
            &item["source"]["url"],
            &item["url"],
        ]
        .into_iter()
        .filter_map(Value::as_str)
        .find_map(video_location)
        .context("no usable video location")?,
        _ => anyhow::bail!("unsupported media type"),
    };
    let pin = item["pin"]
        .as_number()
        .filter(|rank| rank.as_f64().is_some_and(|n| n > 0.0));
    Ok(json!({
        "id": id, "type": kind, "source": item["source"], "createdAt": item["loadedAt"],
        "storage": storage, "url": url, "thumbUrl": url,
        "$col": {"metadata": {"pin": pin}}
    }))
}

fn video_location(location: &str) -> Option<(Value, String)> {
    let path = if Path::new(location).is_absolute() {
        PathBuf::from(location)
    } else {
        // 0.6 also accepted files:// in pasted URLs.
        let normalized = location
            .strip_prefix("files://")
            .map(|s| format!("file://{s}"));
        let url = tauri::Url::parse(normalized.as_deref().unwrap_or(location)).ok()?;
        match url.scheme() {
            "http" | "https" if location.split_once(':')?.1.starts_with("//") => {
                return Some((json!({"kind": "url", "url": location}), location.to_owned()))
            }
            "file" => url.to_file_path().ok()?,
            _ => return None,
        }
    };
    if path.file_name().is_none() || path.to_str()?.contains('\0') {
        return None;
    }
    let url = asset_url(&path).ok()?;
    Some((json!({"kind": "file", "path": path}), url))
}

// Tauri's convertFileSrc uses encodeURIComponent on the entire UTF-8 path,
// including directory separators. Its Rust method requires a live webview.
fn asset_url(path: &Path) -> Result<String> {
    use std::fmt::Write;
    let mut url = if cfg!(any(windows, target_os = "android")) {
        String::from("http://asset.localhost/")
    } else {
        String::from("asset://localhost/")
    };
    for byte in path.to_str().context("non-UTF-8 asset path")?.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            url.push(char::from(byte));
        } else {
            write!(url, "%{byte:02X}")?;
        }
    }
    Ok(url)
}

fn prepare_image(paths: &MediaPaths, source: &Path, name: &str) -> Result<()> {
    anyhow::ensure!(
        fs::symlink_metadata(&paths.images)?.is_dir(),
        "invalid image directory"
    );
    anyhow::ensure!(
        fs::symlink_metadata(source)?.is_file(),
        "not a regular image file"
    );
    fs::create_dir_all(&paths.media).context("failed to create media directory")?;
    anyhow::ensure!(
        fs::symlink_metadata(&paths.media)?.is_dir(),
        "invalid media directory"
    );
    let destination = paths.media.join(name);
    if fs::hard_link(source, &destination).is_err() {
        // Never copy directly over a previous link, which could truncate the source.
        let copy = NamedTempFile::new_in(&paths.media)?;
        fs::copy(source, copy.path()).context("failed to copy cached image")?;
        copy.persist(&destination)
            .context("failed to install cached image")?;
    }
    Ok(())
}

fn publish_history(path: &Path, history: &Value) -> Result<()> {
    let mut file = NamedTempFile::new_in(path.parent().context("missing store directory")?)?;
    let mut writer = io::BufWriter::new(&mut file);
    serde_json::to_writer(&mut writer, history)?;
    writer.flush()?;
    drop(writer);
    file.as_file().sync_all()?;
    file.persist(path)?;
    Ok(())
}

fn count_leftovers(path: &Path) -> io::Result<usize> {
    match fs::symlink_metadata(path) {
        Ok(meta) if !meta.is_dir() => return Ok(0),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(0),
        Err(error) => return Err(error),
        _ => (),
    }
    let mut count = 0;
    for entry in fs::read_dir(path)? {
        if !entry?.file_type()?.is_dir() {
            count += 1;
        }
    }
    Ok(count)
}

#[cfg(test)]
mod tests;
