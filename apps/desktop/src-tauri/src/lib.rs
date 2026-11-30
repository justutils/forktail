mod agent_status;
mod collaboration;
mod platform;
mod rollout;
pub mod history;
pub mod linked_worktrees;
pub mod merge;
pub mod minimal_sync;
pub mod projects;
pub mod recovery;
pub mod stash;
pub mod terminal;
pub mod worktree;

use projects::{Candidate, Project};
use std::collections::HashMap;
use std::{
    path::PathBuf,
    process::Command,
    sync::{Arc, Mutex},
};
use tauri::{Manager, ipc::Channel};

struct Registry(Mutex<PathBuf>);

#[tauri::command]
async fn choose_folder() -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        platform::choose_folder()
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn list_projects(state: tauri::State<'_, Registry>) -> Result<Vec<Project>, String> {
    let store = state.0.lock().map_err(|error| error.to_string())?.clone();
    tauri::async_runtime::spawn_blocking(move || {
        projects::list_projects(&store).map(projects::refresh_providers)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn scan_repositories(
    app: tauri::AppHandle,
    folder: PathBuf,
) -> Result<Vec<Candidate>, String> {
    let store = app
        .state::<Registry>()
        .0
        .lock()
        .map_err(|error| error.to_string())?
        .clone();
    tauri::async_runtime::spawn_blocking(move || projects::scan_repositories(&store, &folder))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
fn import_repositories(
    state: tauri::State<'_, Registry>,
    paths: Vec<PathBuf>,
    group: String,
) -> Result<Vec<Project>, String> {
    let projects = projects::import_projects(
        &state.0.lock().map_err(|error| error.to_string())?,
        paths,
        &group,
    )?;
    Ok(projects::refresh_providers(projects))
}

#[tauri::command]
fn move_project(
    state: tauri::State<'_, Registry>,
    path: PathBuf,
    group: String,
) -> Result<Vec<Project>, String> {
    let projects = projects::move_project(
        &state.0.lock().map_err(|error| error.to_string())?,
        &path,
        &group,
    )?;
    Ok(projects::refresh_providers(projects))
}

#[tauri::command]
async fn clone_repository(
    app: tauri::AppHandle,
    url: String,
    destination: PathBuf,
    group: String,
) -> Result<Vec<Project>, String> {
    if !destination.is_absolute() || destination.exists() {
        return Err("Indica un percorso assoluto per una nuova cartella.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let result = Command::new("git")
            .args(["clone", "--", &url])
            .arg(&destination)
            .output()
            .map_err(|error| error.to_string())?;
        if !result.status.success() {
            return Err(String::from_utf8_lossy(&result.stderr).into_owned());
        }
        import_repositories(app.state(), vec![destination], group)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn initialize_repository(
    app: tauri::AppHandle,
    destination: PathBuf,
    group: String,
) -> Result<(Vec<Project>, PathBuf), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = projects::initialize(&destination)?;
        let entries = import_repositories(app.state(), vec![path.clone()], group)?;
        Ok((entries, path))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn read_graph(path: PathBuf, offset: usize) -> Result<history::GraphPage, String> {
    tauri::async_runtime::spawn_blocking(move || history::graph(&path, offset))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn read_commit_parents(path: PathBuf, sha: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || history::parents(&path, &sha))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn read_commit_files(
    path: PathBuf,
    sha: String,
    parent: Option<usize>,
) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(number) = parent {
            let base = history::parent(&path, &sha, number)?;
            let output = history::run_git(&path, &["diff", "--name-only", "-z", &base, &sha])?;
            Ok(output.split_terminator('\0').map(str::to_owned).collect())
        } else {
            history::commit_files(&path, &sha)
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn read_patch(
    path: PathBuf,
    sha: String,
    file: String,
    parent: Option<usize>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(number) = parent {
            let base = history::parent(&path, &sha, number)?;
            history::run_git(
                &path,
                &[
                    "diff",
                    "--no-color",
                    "--no-ext-diff",
                    "--no-textconv",
                    &base,
                    &sha,
                    "--",
                    &file,
                ],
            )
        } else {
            history::patch(&path, &sha, &file)
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

type Terminals = Mutex<HashMap<String, terminal::Session>>;

#[tauri::command]
fn open_terminal(
    state: tauri::State<'_, Terminals>,
    path: PathBuf,
    id: String,
    program: terminal::Program,
    output: Channel<Option<Vec<u8>>>,
    status: Channel<agent_status::Status>,
) -> Result<(), String> {
    let session = terminal::Session::open_program(
        &path,
        program,
        move |bytes| output.send(bytes).is_ok(),
        move |value| status.send(value).is_ok(),
    )?;
    state
        .lock()
        .map_err(|error| error.to_string())?
        .insert(id, session);
    Ok(())
}

#[tauri::command]
fn write_terminal(
    state: tauri::State<'_, Terminals>,
    id: String,
    data: String,
) -> Result<(), String> {
    state
        .lock()
        .map_err(|error| error.to_string())?
        .get_mut(&id)
        .ok_or("Terminale chiuso")?
        .write(&data)
}

#[tauri::command]
fn resize_terminal(
    state: tauri::State<'_, Terminals>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    state
        .lock()
        .map_err(|error| error.to_string())?
        .get(&id)
        .ok_or("Terminale chiuso")?
        .resize(cols, rows)
}

#[tauri::command]
fn close_terminal(state: tauri::State<'_, Terminals>, id: String) -> Result<(), String> {
    state.lock().map_err(|error| error.to_string())?.remove(&id);
    Ok(())
}

#[tauri::command]
fn list_branches(path: PathBuf) -> Result<Vec<String>, String> {
    merge::branches(&path)
}

#[tauri::command]
fn preview_merge(path: PathBuf, source: String) -> Result<merge::MergePreview, String> {
    merge::preview(&path, &source)
}

#[tauri::command]
fn read_merge_state(path: PathBuf) -> Result<merge::MergeState, String> {
    merge::state(&path)
}

#[derive(Default)]
struct GitLocks(Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>);

async fn mutate<T: Send + 'static>(
    app: tauri::AppHandle,
    path: PathBuf,
    operation: impl FnOnce(&std::path::Path) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let lock = app
        .state::<GitLocks>()
        .0
        .lock()
        .map_err(|error| error.to_string())?
        .entry(path.clone())
        .or_default()
        .clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock.lock().map_err(|error| error.to_string())?;
        operation(&path)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn start_merge(
    app: tauri::AppHandle,
    path: PathBuf,
    preview: merge::MergePreview,
) -> Result<merge::MergeState, String> {
    mutate(app, path, move |path| merge::start(path, &preview)).await
}

#[tauri::command]
fn read_conflict(path: PathBuf, file: String) -> Result<merge::Versions, String> {
    merge::versions(&path, &file)
}

#[tauri::command]
async fn resolve_conflict(
    app: tauri::AppHandle,
    path: PathBuf,
    file: String,
    expected: Option<String>,
    result: Option<String>,
) -> Result<merge::MergeState, String> {
    mutate(app, path, move |path| {
        merge::resolve(path, &file, expected.as_deref(), result.as_deref())
    })
    .await
}

#[tauri::command]
async fn start_cherry_pick(
    app: tauri::AppHandle,
    path: PathBuf,
    sha: String,
    target: String,
    mainline: Option<usize>,
) -> Result<merge::MergeState, String> {
    mutate(app, path, move |path| {
        merge::apply_commit(path, "cherry-pick", &sha, &target, mainline)
    })
    .await
}

#[tauri::command]
async fn start_revert(
    app: tauri::AppHandle,
    path: PathBuf,
    sha: String,
    target: String,
    mainline: Option<usize>,
) -> Result<merge::MergeState, String> {
    mutate(app, path, move |path| {
        merge::apply_commit(path, "revert", &sha, &target, mainline)
    })
    .await
}

#[tauri::command]
async fn start_rebase(
    app: tauri::AppHandle,
    path: PathBuf,
    preview: merge::MergePreview,
) -> Result<merge::MergeState, String> {
    mutate(app, path, move |path| merge::rebase(path, &preview)).await
}

#[tauri::command]
async fn finish_merge(
    app: tauri::AppHandle,
    path: PathBuf,
    operation: Option<merge::Operation>,
) -> Result<merge::MergeState, String> {
    mutate(app, path, move |path| merge::finish(path, operation)).await
}

#[tauri::command]
async fn abort_merge(
    app: tauri::AppHandle,
    path: PathBuf,
    operation: Option<merge::Operation>,
) -> Result<merge::MergeState, String> {
    mutate(app, path, move |path| merge::abort(path, operation)).await
}

#[tauri::command]
fn compare_patch(path: PathBuf, source: String, file: Option<String>) -> Result<String, String> {
    let preview = merge::preview(&path, &source)?;
    if let Some(file) = file {
        history::run_git(
            &path,
            &[
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                &preview.base,
                &preview.incoming,
                "--",
                &file,
            ],
        )
    } else {
        history::run_git(
            &path,
            &[
                "diff",
                "--name-only",
                "-z",
                &preview.base,
                &preview.incoming,
            ],
        )
    }
}

#[tauri::command]
fn read_changes(path: PathBuf) -> Result<worktree::Changes, String> {
    worktree::changes(&path)
}

#[tauri::command]
fn read_worktree_diff(path: PathBuf, file: String, staged: bool) -> Result<String, String> {
    worktree::diff(&path, &file, staged)
}

#[tauri::command]
async fn stage_hunk(
    app: tauri::AppHandle,
    path: PathBuf,
    file: String,
    expected: String,
    hunk: usize,
) -> Result<(), String> {
    mutate(app, path, move |path| {
        worktree::stage_hunk(path, &file, &expected, hunk)
    })
    .await
}

#[tauri::command]
async fn git_action(
    app: tauri::AppHandle,
    path: PathBuf,
    action: String,
    value: String,
) -> Result<String, String> {
    mutate(app, path, move |path| {
        worktree::action(path, &action, &value)
    })
    .await
}

#[tauri::command]
fn read_sync_summary(path: PathBuf, action: String) -> Result<String, String> {
    worktree::sync_summary(&path, &action)
}

#[tauri::command]
async fn list_worktrees(path: PathBuf) -> Result<Vec<linked_worktrees::LinkedWorktree>, String> {
    tauri::async_runtime::spawn_blocking(move || linked_worktrees::list(&path))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn add_worktree(
    app: tauri::AppHandle,
    path: PathBuf,
    destination: PathBuf,
    branch: String,
) -> Result<String, String> {
    mutate(app, path, move |path| {
        linked_worktrees::add(path, &destination, &branch)
    })
    .await
}

#[tauri::command]
async fn list_stashes(path: PathBuf) -> Result<Vec<stash::Entry>, String> {
    tauri::async_runtime::spawn_blocking(move || stash::list(&path))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn preview_stash(path: PathBuf, sha: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || stash::preview(&path, &sha))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn save_stash(
    app: tauri::AppHandle,
    path: PathBuf,
    message: String,
    include_untracked: bool,
) -> Result<String, String> {
    mutate(app, path, move |path| {
        stash::save(path, &message, include_untracked)
    })
    .await
}

#[tauri::command]
async fn apply_stash(app: tauri::AppHandle, path: PathBuf, sha: String) -> Result<String, String> {
    mutate(app, path, move |path| stash::apply(path, &sha)).await
}

#[tauri::command]
async fn read_commit_tags(path: PathBuf, sha: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || history::tags_at(&path, &sha))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn create_tag(
    app: tauri::AppHandle,
    path: PathBuf,
    sha: String,
    name: String,
    message: String,
) -> Result<String, String> {
    mutate(app, path, move |path| {
        history::create_tag(path, &sha, &name, &message)
    })
    .await
}

#[tauri::command]
async fn list_checkpoints(path: PathBuf) -> Result<Vec<recovery::Checkpoint>, String> {
    tauri::async_runtime::spawn_blocking(move || recovery::list(&path))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn restore_checkpoint(
    app: tauri::AppHandle,
    path: PathBuf,
    reference: String,
    branch: String,
) -> Result<String, String> {
    mutate(app, path, move |path| {
        recovery::restore_branch(path, &reference, &branch)
    })
    .await
}

#[tauri::command]
async fn preview_squash(path: PathBuf, first: String) -> Result<recovery::SquashPreview, String> {
    tauri::async_runtime::spawn_blocking(move || recovery::preview_squash(&path, &first))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn squash_commits(
    app: tauri::AppHandle,
    path: PathBuf,
    first: String,
    head: String,
    branch: String,
    message: String,
) -> Result<String, String> {
    mutate(app, path, move |path| {
        recovery::squash(path, &first, &head, &branch, &message)
    })
    .await
}

#[tauri::command]
async fn minimal_summary(path: PathBuf) -> Result<minimal_sync::Summary, String> {
    tauri::async_runtime::spawn_blocking(move || minimal_sync::summary(&path))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn minimal_pull(app: tauri::AppHandle, path: PathBuf) -> Result<(), String> {
    mutate(app, path, minimal_sync::pull).await
}

#[tauri::command]
async fn minimal_push(
    app: tauri::AppHandle,
    path: PathBuf,
    selected: Vec<String>,
    message: String,
) -> Result<String, String> {
    mutate(app, path, move |path| {
        minimal_sync::push(path, &selected, &message)
    })
    .await
}

#[tauri::command]
async fn minimal_identity(
    app: tauri::AppHandle,
    path: PathBuf,
    name: String,
    email: String,
) -> Result<(), String> {
    mutate(app, path, move |path| {
        minimal_sync::save_identity(path, &name, &email)
    })
    .await
}

#[tauri::command]
fn remove_project(
    state: tauri::State<'_, Registry>,
    path: PathBuf,
) -> Result<Vec<Project>, String> {
    let projects = projects::remove_project(&state.0.lock().map_err(|error| error.to_string())?, &path)?;
    Ok(projects::refresh_providers(projects))
}

#[tauri::command]
async fn demo_ci_commit(path: PathBuf) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let output = Command::new("git")
            .args(["config", "--local", "--get", "progressive-delivery.demo-ci-commit"])
            .current_dir(path)
            .output()
            .map_err(|error| error.to_string())?;
        if !output.status.success() {
            return Ok(None);
        }
        let sha = String::from_utf8_lossy(&output.stdout);
        let sha = sha.trim();
        Ok((matches!(sha.len(), 40 | 64) && sha.bytes().all(|byte| byte.is_ascii_hexdigit()))
            .then(|| sha.to_owned()))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn collaboration_remotes(path: PathBuf) -> Result<Vec<collaboration::Repository>, String> {
    tauri::async_runtime::spawn_blocking(move || collaboration::remotes(&path))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn collaboration_runs(
    path: PathBuf,
    remote: String,
    commit: Option<String>,
) -> Result<Vec<collaboration::Item>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        collaboration::runs(
            &collaboration::repository(&path, &remote)?,
            commit.as_deref(),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn collaboration_pulls(
    path: PathBuf,
    remote: String,
) -> Result<Vec<collaboration::Item>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        collaboration::pull_requests(&collaboration::repository(&path, &remote)?)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn collaboration_jobs(
    path: PathBuf,
    remote: String,
    run: String,
) -> Result<Vec<collaboration::Item>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        collaboration::jobs(&collaboration::repository(&path, &remote)?, &run)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn collaboration_artifacts(
    path: PathBuf,
    remote: String,
    run: String,
) -> Result<Vec<collaboration::Item>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        collaboration::artifacts(&collaboration::repository(&path, &remote)?, &run)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn collaboration_logs(
    path: PathBuf,
    remote: String,
    run: String,
    job: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        collaboration::logs(&collaboration::repository(&path, &remote)?, &run, &job)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn collaboration_control(
    path: PathBuf,
    remote: String,
    run: String,
    action: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        collaboration::control_run(&collaboration::repository(&path, &remote)?, &run, &action)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
fn open_collaboration_link(link: String) -> Result<(), String> {
    let url = url::Url::parse(&link).map_err(|error| error.to_string())?;
    if url.scheme() != "https"
        || !matches!(
            url.host_str(),
            Some("github.com" | "bitbucket.org" | "gitlab.com")
        )
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
    {
        return Err("Collegamento al provider non valido.".into());
    }
    platform::open_url(url.as_str())
}

pub fn run() {
    tauri::Builder::default()
        .manage(Terminals::default())
        .manage(GitLocks::default())
        .setup(|app| {
            app.manage(Registry(Mutex::new(
                app.path().app_data_dir()?.join("projects.json"),
            )));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            choose_folder,
            list_projects,
            remove_project,
            minimal_summary,
            minimal_pull,
            minimal_push,
            minimal_identity,
            scan_repositories,
            import_repositories,
            move_project,
            clone_repository,
            initialize_repository,
            read_graph,
            demo_ci_commit,
            collaboration_remotes,
            rollout::demo_rollout,
            collaboration_runs,
            collaboration_pulls,
            collaboration_jobs,
            collaboration_artifacts,
            collaboration_logs,
            collaboration_control,
            open_collaboration_link,
            read_commit_tags,
            list_checkpoints,
            restore_checkpoint,
            preview_squash,
            squash_commits,
            create_tag,
            read_commit_parents,
            read_commit_files,
            list_stashes,
            preview_stash,
            save_stash,
            apply_stash,
            read_changes,
            read_worktree_diff,
            stage_hunk,
            git_action,
            read_sync_summary,
            compare_patch,
            list_branches,
            list_worktrees,
            add_worktree,
            preview_merge,
            read_merge_state,
            start_merge,
            start_rebase,
            start_cherry_pick,
            start_revert,
            read_conflict,
            resolve_conflict,
            finish_merge,
            abort_merge,
            open_terminal,
            write_terminal,
            resize_terminal,
            close_terminal,
            read_patch
        ])
        .run(tauri::generate_context!())
        .expect("desktop startup failed");
}
