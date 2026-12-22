pub mod i18n;
pub mod submodules;
mod system_env;
mod accounts;
mod agent_status;
pub mod ai;
mod collaboration;
mod editor;
pub mod files;
mod platform;
pub mod history;
pub mod identity;
pub mod history_edit;
pub mod linked_worktrees;
pub mod merge;
pub mod paths;
pub mod minimal_sync;
pub mod projects;
pub mod provider_repos;
pub mod recovery;
pub mod refs;
pub mod remotes;
pub mod stash;
pub mod terminal;
pub mod worktree;

use crate::i18n::message;
use projects::{Candidate, Project};
use std::collections::HashMap;
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tauri::{Manager, ipc::Channel};

struct Registry(Mutex<PathBuf>);

#[tauri::command]
async fn choose_folder(title: Option<String>) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        platform::choose_folder(title.as_deref().unwrap_or_default())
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
fn add_remote_repositories(
    state: tauri::State<'_, Registry>,
    urls: Vec<String>,
    group: String,
) -> Result<Vec<Project>, String> {
    projects::add_remote_projects(&state.0.lock().map_err(|error| error.to_string())?, urls, &group)
}

/// Clones a repository registered without a clone into `folder`; the entry keeps its group and place.
#[tauri::command]
async fn clone_remote_project(
    app: tauri::AppHandle,
    path: PathBuf,
    folder: PathBuf,
    ssh: bool,
) -> Result<(Vec<Project>, PathBuf), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let repo = collaboration::remote_project(&path).ok_or(message("project_not_remote"))?;
        let target = provider_repos::clone(&collaboration::clone_url(&repo, ssh), &folder)?;
        relocate_project(app.state(), path, target)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
fn relocate_project(
    state: tauri::State<'_, Registry>,
    path: PathBuf,
    folder: PathBuf,
) -> Result<(Vec<Project>, PathBuf), String> {
    let (projects, found) = projects::relocate_project(
        &state.0.lock().map_err(|error| error.to_string())?,
        &path,
        &folder,
    )?;
    Ok((projects::refresh_providers(projects), found))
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
fn reorder_projects(
    state: tauri::State<'_, Registry>,
    order: Vec<PathBuf>,
) -> Result<Vec<Project>, String> {
    let projects = projects::reorder_projects(
        &state.0.lock().map_err(|error| error.to_string())?,
        &order,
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
        return Err(message("absolute_path_new_folder").into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let result = crate::system_env::command("git")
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

fn registry(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app.state::<Registry>().0.lock().map_err(|error| error.to_string())?.clone())
}

#[tauri::command]
async fn list_provider_repositories(app: tauri::AppHandle, provider: String) -> Result<provider_repos::Listing, String> {
    let store = registry(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let paths: Vec<PathBuf> = projects::list_projects(&store)?.into_iter().map(|project| project.path).collect();
        provider_repos::list(&provider, &paths)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn publication_destinations(path: PathBuf, provider: String) -> Result<provider_repos::Destinations, String> {
    tauri::async_runtime::spawn_blocking(move || provider_repos::destinations(&path, &provider))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn publication_projects(owner: String) -> Result<Vec<provider_repos::Destination>, String> {
    tauri::async_runtime::spawn_blocking(move || provider_repos::projects(&owner))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn publish_repository(path: PathBuf, draft: provider_repos::Publication) -> Result<provider_repos::PublicationResult, String> {
    tauri::async_runtime::spawn_blocking(move || provider_repos::publish(&path, draft))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn retry_publication_push(path: PathBuf, url: String, branch: String, sha: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || provider_repos::retry_push(&path, &url, &branch, &sha))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn read_provider_repository(path: PathBuf, remote: String) -> Result<provider_repos::RemoteSettings, String> {
    tauri::async_runtime::spawn_blocking(move || provider_repos::settings(&path, &remote))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn manage_provider_repository(
    path: PathBuf,
    remote: String,
    expected: provider_repos::RemoteSettings,
    change: provider_repos::RemoteChange,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || provider_repos::manage(&path, &remote, expected, change))
        .await.map_err(|error| error.to_string())?
}

/// Clones one repository inside `folder` (or reuses it if already there) and registers it.
#[tauri::command]
async fn clone_provider_repository(
    app: tauri::AppHandle,
    url: String,
    folder: PathBuf,
    group: String,
) -> Result<(Vec<Project>, PathBuf), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let target = provider_repos::clone(&url, &folder)?;
        let target = paths::canonical(&target)?;
        let projects = import_repositories(app.state(), vec![target.clone()], group)?;
        Ok((projects, target))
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
async fn read_graph(
    path: PathBuf,
    offset: usize,
    filter: Option<history::GraphFilter>,
) -> Result<history::GraphPage, String> {
    tauri::async_runtime::spawn_blocking(move || {
        history::graph(&path, offset, &filter.unwrap_or_default())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn list_authors(path: PathBuf) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || history::authors(&path))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn list_tracked_files(path: PathBuf) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || history::tracked_files(&path))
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
async fn read_file(path: PathBuf, file: String, sha: Option<String>) -> Result<files::FileContent, String> {
    tauri::async_runtime::spawn_blocking(move || files::read(&path, &file, sha.as_deref()))
        .await
        .map_err(|error| error.to_string())?
}

/// Opens a worktree file in the editor of the settings, or the system one when `command` is empty.
#[tauri::command]
async fn open_in_editor(path: PathBuf, file: String, command: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || editor::open(&files::locate(&path, &file)?, &command))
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
    prompt: Option<String>,
    model: Option<String>,
    effort: Option<String>,
    output: Channel<Option<Vec<u8>>>,
    status: Channel<agent_status::Status>,
) -> Result<(), String> {
    let session = terminal::Session::open_program(
        &path,
        program,
        prompt.as_deref(),
        model.as_deref(),
        effort.as_deref(),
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
        .ok_or(message("terminal_closed"))?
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
        .ok_or(message("terminal_closed"))?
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
async fn list_submodules(path: PathBuf) -> Result<Vec<submodules::Submodule>, String> {
    tauri::async_runtime::spawn_blocking(move || submodules::list(&path))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn submodule_action(
    app: tauri::AppHandle, path: PathBuf, relative: String, action: String,
) -> Result<String, String> {
    mutate(app, path, move |path| submodules::action(path, &relative, &action)).await
}

#[tauri::command]
async fn read_changes(path: PathBuf) -> Result<worktree::Changes, String> {
    tauri::async_runtime::spawn_blocking(move || worktree::changes(&path))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn read_worktree_diff(path: PathBuf, file: String, staged: bool) -> Result<worktree::WorktreeDiff, String> {
    tauri::async_runtime::spawn_blocking(move || worktree::diff(&path, &file, staged))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn stage_hunk(
    app: tauri::AppHandle,
    path: PathBuf,
    file: String,
    expected: [u8; 32],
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
async fn read_sync_summary(path: PathBuf, action: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || worktree::sync_summary(&path, &action))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn read_branch_info(path: PathBuf, name: String) -> Result<refs::BranchInfo, String> {
    tauri::async_runtime::spawn_blocking(move || refs::branch_info(&path, &name))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn delete_branch(
    app: tauri::AppHandle,
    path: PathBuf,
    name: String,
    force: bool,
    remote: Option<refs::RemoteBranch>,
) -> Result<refs::BranchDeletion, String> {
    mutate(app, path, move |path| refs::delete_branch(path, &name, force, remote.as_ref())).await
}

#[tauri::command]
async fn read_identity(app: tauri::AppHandle, path: PathBuf) -> Result<identity::RepositoryIdentity, String> {
    let directory = app.path().app_config_dir().map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || identity::read(&path, &directory))
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn save_identity(app: tauri::AppHandle, path: PathBuf, name: String, email: String) -> Result<(), String> {
    mutate(app, path, move |path| identity::save(path, &name, &email)).await
}

#[tauri::command]
async fn read_provider_identities(app: tauri::AppHandle) -> Result<Vec<identity::ProviderIdentity>, String> {
    let directory = app.path().app_config_dir().map_err(|error| error.to_string())?;
    // Git needs an existing directory to run in.
    std::fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || identity::providers(&directory))
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn save_provider_identity(app: tauri::AppHandle, provider: String, name: String, email: String) -> Result<(), String> {
    let directory = app.path().app_config_dir().map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || identity::save_provider(&directory, &provider, &name, &email))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn read_accounts() -> Result<accounts::Accounts, String> {
    tauri::async_runtime::spawn_blocking(accounts::list)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn save_account(provider: String, token: String, email: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || accounts::save(&provider, &token, &email))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn remove_account(provider: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || accounts::remove(&provider))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn missing_folders(paths: Vec<PathBuf>) -> Result<Vec<PathBuf>, String> {
    tauri::async_runtime::spawn_blocking(move || projects::missing(paths))
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn read_remotes(path: PathBuf) -> Result<remotes::Remotes, String> {
    tauri::async_runtime::spawn_blocking(move || remotes::list(&path))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn remote_action(
    app: tauri::AppHandle,
    path: PathBuf,
    action: String,
    name: String,
    fields: Option<remotes::RemoteFields>,
) -> Result<String, String> {
    mutate(app, path, move |path| {
        let fields = fields.unwrap_or_default();
        match action.as_str() {
            "add" => remotes::add(path, &fields),
            "update" => remotes::update(path, &name, &fields),
            "remove" => remotes::remove(path, &name),
            "fetch" => remotes::fetch(path, &name),
            "set_upstream" => remotes::set_upstream(path, &name),
            _ => Err(message("operation_invalid").into()),
        }
    })
    .await
}

#[tauri::command]
async fn ref_action(
    app: tauri::AppHandle,
    path: PathBuf,
    action: String,
    name: String,
    value: Option<String>,
) -> Result<String, String> {
    mutate(app, path, move |path| {
        let value = value.unwrap_or_default();
        match action.as_str() {
            "checkout_remote" => refs::checkout_remote(path, &name),
            "checkout_detached" => refs::checkout_detached(path, &name),
            "rename_branch" => refs::rename_branch(path, &name, &value),
            "delete_remote_branch" => refs::delete_remote_branch(path, &name, &value),
            "delete_tag" => refs::delete_tag(path, &name),
            "reset_branch" => refs::reset_branch(path, &name, &value),
            _ => Err(message("operation_invalid").into()),
        }
    })
    .await
}

#[tauri::command]
async fn suggest_commit_message(
    path: PathBuf,
    provider: String,
    model: Option<String>,
    effort: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        ai::suggest_commit_message(&path, &provider, &model.unwrap_or_default(), &effort.unwrap_or_default())
    })
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn detect_ai_providers() -> Result<Vec<ai::Provider>, String> {
    tauri::async_runtime::spawn_blocking(ai::detect)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn create_branch_at(
    app: tauri::AppHandle,
    path: PathBuf,
    name: String,
    sha: String,
) -> Result<String, String> {
    mutate(app, path, move |path| worktree::create_branch_at(path, &name, &sha)).await
}

#[tauri::command]
async fn read_change_counts(path: PathBuf) -> Result<worktree::ChangeCounts, String> {
    tauri::async_runtime::spawn_blocking(move || worktree::change_counts(&path))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn read_sync_status(path: PathBuf) -> Result<worktree::SyncStatus, String> {
    tauri::async_runtime::spawn_blocking(move || worktree::sync_status(&path))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn read_sync_preview(path: PathBuf, action: String) -> Result<worktree::SyncPreview, String> {
    tauri::async_runtime::spawn_blocking(move || worktree::sync_preview(&path, &action))
        .await
        .map_err(|error| error.to_string())?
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
async fn init_worktree_submodules(app: tauri::AppHandle, path: PathBuf) -> Result<String, String> {
    mutate(app, path, |path| linked_worktrees::init_submodules(path)).await
}

#[tauri::command]
async fn remove_worktree(
    app: tauri::AppHandle,
    path: PathBuf,
    target: PathBuf,
) -> Result<String, String> {
    mutate(app, path, move |path| linked_worktrees::remove(path, &target)).await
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
async fn preview_history_edit(
    path: PathBuf,
    first: String,
) -> Result<history_edit::EditPreview, String> {
    tauri::async_runtime::spawn_blocking(move || history_edit::preview(&path, &first))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn apply_history_edit(
    app: tauri::AppHandle,
    path: PathBuf,
    plan: history_edit::EditPlan,
) -> Result<merge::MergeState, String> {
    mutate(app, path, move |path| history_edit::apply(path, &plan)).await
}

#[tauri::command]
async fn read_commit_changes(
    path: PathBuf,
    sha: String,
) -> Result<Vec<worktree::SyncFile>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        history::check_sha(&sha)?;
        worktree::file_changes(&path, &[&format!("{sha}^"), &sha])
    })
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
    if collaboration::remote_project(&path).is_some() {
        return Ok(None);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let output = crate::system_env::command("git")
            .args(["config", "--local", "--get", "forktail.demo-ci-commit"])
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
async fn collaboration_prepare_pull(path: PathBuf, remote: String, source: Option<String>) -> Result<collaboration::PullDraft, String> {
    tauri::async_runtime::spawn_blocking(move || collaboration::prepare_pull(&path, &remote, source.as_deref()))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn collaboration_create_pull(
    path: PathBuf, remote: String, draft: collaboration::CreatePull,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || collaboration::create_pull(&path, &remote, draft))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn collaboration_pull_discussion(path: PathBuf, remote: String, pull: String, page: u32, continuation: Option<String>) -> Result<collaboration::PullDiscussion, String> {
    tauri::async_runtime::spawn_blocking(move || {
        collaboration::pull_discussion(&collaboration::repository(&path, &remote)?, &pull, page, continuation.as_deref())
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn collaboration_pull_overview(
    path: PathBuf, remote: String, pull: String,
) -> Result<collaboration::PullOverview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        collaboration::pull_overview(&collaboration::repository(&path, &remote)?, &pull)
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn collaboration_merge_preview(
    path: PathBuf, remote: String, pull: String, sha: String, target: Option<String>,
) -> Result<collaboration::MergePreview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        collaboration::pull_merge_preview(&path, &remote, &pull, &sha, target.as_deref())
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn collaboration_review_pull(
    path: PathBuf,
    remote: String,
    pull: String,
    review: collaboration::PullReview,
) -> Result<collaboration::ReviewOutcome, String> {
    tauri::async_runtime::spawn_blocking(move || {
        collaboration::review_pull(&path, &collaboration::repository(&path, &remote)?, &pull, review)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn collaboration_pull_details(
    path: PathBuf,
    remote: String,
    pull: String,
    sha: String,
    section: String,
    page: u32,
    continuation: Option<String>,
    commit: Option<String>,
) -> Result<collaboration::PullPage, String> {
    tauri::async_runtime::spawn_blocking(move || {
        collaboration::pull_details(
            &collaboration::repository(&path, &remote)?,
            &pull,
            &sha,
            &section,
            page,
            continuation.as_deref(),
            commit.as_deref(),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn collaboration_pull_diff(path: PathBuf, remote: String, pull: String, commit: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        collaboration::pull_diff(&collaboration::repository(&path, &remote)?, &pull, commit.as_deref())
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
async fn collaboration_pipeline_branches(path: PathBuf, remote: String) -> Result<collaboration::PipelineBranches, String> {
    tauri::async_runtime::spawn_blocking(move || collaboration::pipeline_branches(&path, &remote))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn collaboration_start_pipeline(path: PathBuf, remote: String, request: collaboration::PipelineStart) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || collaboration::start_pipeline(&path, &remote, request))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn collaboration_releases(path: PathBuf, remote: String, page: u32, continuation: Option<String>) -> Result<collaboration::releases::ReleasePage, String> {
    tauri::async_runtime::spawn_blocking(move || {
        collaboration::releases::releases(&collaboration::repository(&path, &remote)?, page, continuation.as_deref())
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn collaboration_download_release(app: tauri::AppHandle, path: PathBuf, remote: String, key: String, name: String) -> Result<PathBuf, String> {
    let directory = app.path().download_dir().map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        collaboration::releases::download(&collaboration::repository(&path, &remote)?, &directory, &key, &name)
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
fn open_release_asset(link: String) -> Result<(), String> {
    collaboration::releases::open_asset_link(&link)
}

/// Opens a repository or worktree folder in the file manager. Only git working folders are accepted.
#[tauri::command]
fn open_repository_folder(path: PathBuf) -> Result<(), String> {
    if !path.is_absolute() || !path.is_dir() || !path.join(".git").exists() {
        return Err(message("folder_not_git_repository").into());
    }
    platform::open_folder(&path)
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
        return Err(message("provider_link_invalid").into());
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
            relocate_project,
            add_remote_repositories,
            clone_remote_project,
            reorder_projects,
            clone_repository,
            list_provider_repositories,
            publication_destinations,
            publication_projects,
            publish_repository,
            retry_publication_push,
            read_provider_repository,
            manage_provider_repository,
            clone_provider_repository,
            initialize_repository,
            read_graph,
            list_authors,
            list_tracked_files,
            demo_ci_commit,
            collaboration_remotes,
            collaboration_runs,
            collaboration_pulls,
            collaboration_prepare_pull,
            collaboration_create_pull,
            collaboration_pull_details,
            collaboration_pull_discussion,
            collaboration_review_pull,
            collaboration_merge_preview,
            collaboration_pull_overview,
            collaboration_pull_diff,
            collaboration_jobs,
            collaboration_artifacts,
            collaboration_logs,
            collaboration_control,
            collaboration_pipeline_branches,
            collaboration_start_pipeline,
            collaboration_releases,
            collaboration_download_release,
            open_release_asset,
            open_collaboration_link,
            open_repository_folder,
            read_commit_tags,
            list_checkpoints,
            restore_checkpoint,
            preview_squash,
            squash_commits,
            create_tag,
            read_commit_parents,
            read_commit_files,
            read_file,
            open_in_editor,
            list_stashes,
            preview_stash,
            save_stash,
            apply_stash,
            list_submodules,
            submodule_action,
            read_changes,
            read_worktree_diff,
            stage_hunk,
            git_action,
            read_sync_summary,
            read_sync_preview,
            read_sync_status,
            read_change_counts,
            create_branch_at,
            detect_ai_providers,
            suggest_commit_message,
            ref_action,
            read_remotes,
            missing_folders,
            read_accounts,
            read_identity,
            save_identity,
            read_provider_identities,
            save_provider_identity,
            save_account,
            remove_account,
            remote_action,
            read_branch_info,
            delete_branch,
            preview_history_edit,
            apply_history_edit,
            read_commit_changes,
            compare_patch,
            list_branches,
            list_worktrees,
            add_worktree,
            remove_worktree,
            init_worktree_submodules,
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
