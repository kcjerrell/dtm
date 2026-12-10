use std::{
    fs, io,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};

use anyhow::Context;
use dtm_macros::{dtm_command, dtp_commands};
use tauri::{ipc::Channel, AppHandle, State};
use tokio::sync::{Mutex, OnceCell, RwLock};

use crate::{
    archive::DTZipCache,
    dtp_service::{
        events::{self, DTPEvent},
        jobs::{
            FetchModels, FolderChange, FolderChangeJob, Job, JobContext, ProjectSync, SyncJob,
            UpdateProjectJob,
        },
        scheduler::Scheduler,
        watch::WatchService,
        AppHandleWrapper,
    },
    migrations::ProjectsIndexStartup,
    projects_db::{get_last_row, DtmProtocol, ProjectsDb},
};

#[derive(Clone)]
pub struct DTPService {
    pub(super) lifecycle: Arc<Mutex<()>>,
    pub app_handle: AppHandleWrapper,
    pub events: events::DTPEventsService,
    pdb: Arc<RwLock<Option<ProjectsDb>>>,
    pub scheduler: Arc<RwLock<Option<Scheduler>>>,
    pub watch: Arc<RwLock<Option<WatchService>>>,
    dtm_protocol: Arc<OnceCell<DtmProtocol>>,
    pub auto_watch: Arc<AtomicBool>,
}

#[dtp_commands]
impl DTPService {
    pub fn new(app_handle: AppHandleWrapper) -> Self {
        let pdb = Arc::new(RwLock::new(None));
        let events = events::DTPEventsService::new();
        let scheduler = Arc::new(RwLock::new(None));
        let watch = Arc::new(RwLock::new(None));
        let dtm_protocol = Arc::new(OnceCell::new());

        Self {
            lifecycle: Arc::new(Mutex::new(())),
            app_handle,
            pdb,
            events,
            scheduler,
            watch,
            dtm_protocol,
            auto_watch: Arc::new(AtomicBool::new(false)),
        }
    }

    pub async fn connect(
        &self,
        channel: Channel<DTPEvent>,
        auto_watch: bool,
        db_path: String,
    ) -> anyhow::Result<()> {
        let _lifecycle = self.lifecycle.lock().await;
        self.stop_inner().await;
        self.auto_watch.store(auto_watch, Ordering::Relaxed);
        let pdb = ProjectsDb::new(&db_path).await?;
        {
            let mut guard = self.pdb.write().await;
            *guard = Some(pdb.clone());
        }
        // #FOLDER
        self.events.set_channel(channel);

        let ctx = Arc::new(JobContext {
            app_handle: self.app_handle.clone(),
            pdb: pdb.clone(),
            events: self.events.clone(),
            dtp: self.clone(),
        });

        let scheduler = Scheduler::new(ctx.clone());
        {
            let mut guard = self.scheduler.write().await;
            *guard = Some(scheduler.clone());
        }

        let watch = WatchService::new(scheduler.clone());
        watch.watch_volumes().await?;
        {
            let mut guard = self.watch.write().await;
            *guard = Some(watch);
        }

        DTZipCache::init(self.app_handle.clone()).await?;

        self.events.emit(DTPEvent::DtpServiceReady);

        self.add_job(FetchModels {});
        self.add_job(SyncJob::new(true));

        Ok(())
    }

    pub async fn get_db(&self) -> anyhow::Result<ProjectsDb> {
        self.pdb
            .read()
            .await
            .clone()
            .ok_or_else(|| anyhow::anyhow!("DB not ready"))
    }

    pub async fn dtm_protocol(&self) -> anyhow::Result<&DtmProtocol> {
        self.dtm_protocol
            .get_or_try_init(|| async { Ok(DtmProtocol::new(self.get_db().await?)) })
            .await
    }

    #[dtp_command]
    pub async fn sync(&self) -> crate::TAResult<()> {
        let scheduler = self.scheduler.read().await;
        let scheduler = scheduler
            .as_ref()
            .ok_or_else(|| anyhow::anyhow!("Scheduler not ready"))?;
        scheduler.add_job(SyncJob::new(false));

        Ok(())
    }

    #[dtp_command]
    pub async fn sync_projects(
        &self,
        project_ids: Vec<i64>,
        check_deletions: bool,
    ) -> crate::TAResult<()> {
        let db = self.get_db().await?;
        let scheduler = self
            .scheduler
            .read()
            .await
            .clone()
            .ok_or_else(|| anyhow::anyhow!("Scheduler not ready"))?;
        for project_id in project_ids {
            let sync = ProjectSync::from_id(&db, project_id).await?;
            let mut job = UpdateProjectJob::new(&sync, false, check_deletions)?;
            // The Projects menu refresh is the explicit repair boundary. Export
            // uses sync_projects_and_wait and retains incremental behavior.
            job.repair = check_deletions;
            scheduler.add_job(job);
        }
        Ok(())
    }

    /// Syncs the given projects, inserting each update at the front of the scheduler
    /// queue and waiting for it to finish before returning. Unlike `sync_projects`
    /// (fire-and-forget), this resolves only once every project is up to date, so
    /// callers can rely on the latest project state immediately afterwards.
    #[dtp_command]
    pub async fn sync_projects_and_wait(
        &self,
        project_ids: Vec<i64>,
        check_deletions: bool,
    ) -> crate::TAResult<()> {
        let db = self.get_db().await?;
        let scheduler = self
            .scheduler
            .read()
            .await
            .clone()
            .ok_or_else(|| anyhow::anyhow!("Scheduler not ready"))?;
        for project_id in project_ids {
            let sync = ProjectSync::from_id(&db, project_id).await?;
            let job = UpdateProjectJob::new(&sync, false, check_deletions)?;
            scheduler
                .add_job_front_and_wait(job)
                .await
                .map_err(|e| anyhow::anyhow!(e))?;
        }
        Ok(())
    }

    // test to compare checking rowid vs file metadata
    pub async fn check_all(&self) -> anyhow::Result<()> {
        let start = std::time::Instant::now();
        let projects = self.list_projects(None).await?;
        let mut last_rows: Vec<(i64, i64)> = Vec::new();
        for project in projects {
            let last_row = get_last_row(&project.full_path).await?;
            last_rows.push((project.id, last_row.0));
        }

        println!("Checked all projects: {:?}", last_rows);
        println!("Checked all projects: {}", start.elapsed().as_millis());
        Ok(())
    }
    pub async fn check_all_2(&self) -> anyhow::Result<()> {
        let start = std::time::Instant::now();
        let projects = self.list_projects(None).await?;
        let mut data: Vec<(i64, i64)> = Vec::new();
        for project in projects {
            let base = fs::metadata(&project.full_path).map_or(0, |m| m.len() as i64);
            let wal =
                fs::metadata(format!("{}-wal", &project.full_path)).map_or(0, |m| m.len() as i64);
            data.push((base, wal));
        }

        println!("Checked all projects: {:?}", data);
        println!("Checked all projects: {}", start.elapsed().as_millis());
        Ok(())
    }

    pub async fn resume_watch(&self, path: &str, recursive: bool) -> anyhow::Result<()> {
        if !self.auto_watch.load(Ordering::Relaxed) {
            return Ok(());
        }
        if let Some(watch) = self.watch.read().await.as_ref() {
            watch.watch_folder(path, recursive).await?;
        }
        Ok(())
    }
    pub async fn stop_watch(&self, path: &str) {
        if let Some(watch) = self.watch.read().await.as_ref() {
            if let Err(error) = watch.stop_watch_folder(path).await {
                log::error!("Failed to stop watcher {path}: {error:#}");
            }
        }
    }
    pub fn add_job<T: Job + 'static>(&self, job: T) {
        let dtp = self.clone();
        tokio::spawn(async move {
            if let Some(scheduler) = dtp.scheduler.read().await.as_ref() {
                scheduler.add_job(job);
            }
        });
    }
    pub async fn stop(&self) {
        let _lifecycle = self.lifecycle.lock().await;
        self.stop_inner().await;
    }

    async fn stop_inner(&self) {
        self.auto_watch.store(false, Ordering::Relaxed);
        if let Some(watch) = self.watch.read().await.as_ref() {
            if let Err(error) = watch.stop_all().await {
                log::error!("Failed to stop watchers: {error:#}");
            }
        }
        let scheduler = self.scheduler.write().await.take();
        if let Some(scheduler) = scheduler {
            scheduler.stop().await;
        }
        if let Some(db) = self.pdb.write().await.take() {
            db.finish_maintenance().await;
        }
        if let Err(error) = DTZipCache::clear().await {
            log::error!("Failed to clear DTZip cache: {error:#}");
        }
        *self.watch.write().await = None;
    }

    #[dtp_command]
    pub async fn lock_folder(&self, watchfolder_id: i64) -> crate::TAResult<()> {
        self.change_folder(watchfolder_id, FolderChange::Lock)
            .await?;
        Ok(())
    }

    pub async fn change_folder(&self, folder_id: i64, change: FolderChange) -> anyhow::Result<()> {
        let scheduler = self
            .scheduler
            .read()
            .await
            .clone()
            .ok_or_else(|| anyhow::anyhow!("Scheduler not ready"))?;
        scheduler
            .add_job_front_and_wait(FolderChangeJob { folder_id, change })
            .await
            .map_err(anyhow::Error::msg)
    }
}

#[cfg(feature = "e2e")]
#[tauri::command]
pub async fn dtp_reset_db(state: State<'_, DTPService>) -> crate::TAResult<()> {
    let db = state.get_db().await?;
    let folders = db.list_watch_folders().await.map_err(anyhow::Error::from)?;
    for folder in folders {
        state.change_folder(folder.id, FolderChange::Remove).await?;
    }
    Ok(())
}

#[cfg(feature = "e2e")]
#[dtm_command]
pub async fn dtp_test(state: State<'_, AppHandleWrapper>) -> crate::TAResult<()> {
    println!(
        "dtp test bla bla {}",
        state.get_home_dir().unwrap().to_string_lossy()
    );
    Ok(())
}
// let scheduler = state.scheduler.read().await;
// let scheduler = scheduler.as_ref().unwrap();
// scheduler.add_job(SyncJob);
// Ok("ok".to_string())

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectsConnectionError {
    message: String,
    can_reset: bool,
}

impl std::fmt::Display for ProjectsConnectionError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl From<anyhow::Error> for ProjectsConnectionError {
    fn from(error: anyhow::Error) -> Self {
        Self {
            message: format!("{error:#}"),
            can_reset: false,
        }
    }
}

#[dtm_command]
pub(crate) async fn dtp_connect(
    app_handle: State<'_, AppHandleWrapper>,
    state: State<'_, DTPService>,
    startup: State<'_, ProjectsIndexStartup>,
    channel: Channel<DTPEvent>,
    auto_watch: bool,
) -> Result<(), ProjectsConnectionError> {
    if let Some(error) = startup.error() {
        return Err(ProjectsConnectionError {
            message: format!("{error:#}"),
            can_reset: startup.can_reset(),
        });
    }
    let db_path = get_db_url(&app_handle)?;
    state.connect(channel, auto_watch, db_path).await?;
    if !cfg!(feature = "e2e") {
        check_old_path(&app_handle);
    }
    Ok(())
}

#[dtm_command]
pub(crate) fn dtp_reset_projects_database(
    app: AppHandle,
    app_handle: State<'_, AppHandleWrapper>,
    startup: State<'_, ProjectsIndexStartup>,
) -> crate::TAResult<()> {
    // A failed database startup prevents the Projects service from opening another connection.
    if !startup.can_reset() {
        return Err(anyhow::anyhow!("Projects database reset is unavailable").into());
    }
    let app_data_dir = app_handle
        .get_app_data_dir()
        .context("Failed to locate the Projects database folder")?;
    remove_projects_database_files(&app_data_dir)?;
    app.request_restart();
    Ok(())
}

fn remove_projects_database_files(app_data_dir: &Path) -> anyhow::Result<()> {
    let paths = ["-wal", "-shm", "-journal", ""]
        .map(|suffix| app_data_dir.join(format!("{PROJECT_FILE_NAME}{suffix}")));
    for path in &paths {
        match fs::symlink_metadata(path) {
            Ok(metadata) => anyhow::ensure!(
                metadata.is_file() || metadata.is_symlink(),
                "Expected a database file at {}",
                path.display()
            ),
            Err(error) if error.kind() == io::ErrorKind::NotFound => (),
            Err(error) => {
                return Err(error).with_context(|| format!("Failed to inspect {}", path.display()));
            }
        }
    }
    for path in &paths {
        match fs::remove_file(path) {
            Ok(()) => (),
            Err(error) if error.kind() == io::ErrorKind::NotFound => (),
            Err(error) => {
                return Err(error).with_context(|| format!("Failed to delete {}", path.display()));
            }
        }
    }
    Ok(())
}

const PROJECT_FILE_NAME: &str = if cfg!(feature = "e2e") {
    "projects4-e2e.db"
} else if cfg!(dev) {
    "projects4-dev.db"
} else {
    "projects4.db"
};

pub fn get_db_url(app_handle: &AppHandleWrapper) -> anyhow::Result<String> {
    let app_data_dir = app_handle
        .get_app_data_dir()
        .context("Failed to locate the Projects database folder")?;
    fs::create_dir_all(&app_data_dir).with_context(|| {
        format!(
            "Failed to create Projects database folder {}",
            app_data_dir.display()
        )
    })?;
    let project_db_path = app_data_dir.join(PROJECT_FILE_NAME);
    let path = project_db_path.to_str().with_context(|| {
        format!(
            "Projects database path is not valid UTF-8: {}",
            project_db_path.display()
        )
    })?;
    Ok(format!("sqlite://{path}?mode=rwc"))
}

fn check_old_path(app_handle: &AppHandleWrapper) {
    let Ok(app_data_dir) = app_handle.get_app_data_dir() else {
        return;
    };
    let old_path = app_data_dir.join("projects2.db");
    if old_path.exists() {
        fs::remove_file(old_path).unwrap_or_default();
    }
    let old_path = app_data_dir.join("projects3.db");
    if old_path.exists() {
        fs::remove_file(old_path).unwrap_or_default();
    }
}
