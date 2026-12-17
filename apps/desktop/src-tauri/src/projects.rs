use serde::Serialize;
use std::{
    collections::{BTreeSet, HashSet},
    fs,
    path::{Path, PathBuf},
    process::Command,
};

#[derive(Clone, serde::Deserialize, Serialize)]
pub struct Project {
    pub path: PathBuf,
    pub name: String,
    pub provider: String,
    pub group: String,
}

#[derive(Serialize)]
pub struct Candidate {
    #[serde(flatten)]
    pub project: Project,
    pub imported: bool,
    pub relative_path: PathBuf,
}

pub fn list_projects(store: &Path) -> Result<Vec<Project>, String> {
    match fs::read(store) {
        // Lists saved by earlier versions hold Windows paths as `\\?\C:\dir`.
        Ok(bytes) => serde_json::from_slice::<Vec<Project>>(&bytes)
            .map(|projects| {
                projects
                    .into_iter()
                    .map(|project| Project { path: crate::paths::simplified(&project.path), ..project })
                    .collect()
            })
            .map_err(|error| error.to_string()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(error.to_string()),
    }
}

pub(crate) fn detect_provider(path: &Path) -> &'static str {
    use crate::collaboration::Provider;

    let remotes = crate::collaboration::remotes(path).unwrap_or_default();
    let remote = remotes
        .iter()
        .find(|remote| remote.remote == "origin")
        .or_else(|| remotes.first());
    match remote.map(|remote| remote.provider) {
        Some(Provider::GitHub) => "GitHub",
        Some(Provider::Bitbucket) => "Bitbucket",
        Some(Provider::GitLab) => "GitLab",
        None => "Git",
    }
}

/// Folders that are gone or no longer a Git repository. They stay registered: a disk may come back.
/// Repositories registered without a clone have no folder and are never missing.
pub fn missing(paths: Vec<PathBuf>) -> Vec<PathBuf> {
    paths
        .into_iter()
        .filter(|path| crate::collaboration::remote_project(path).is_none() && !path.join(".git").exists())
        .collect()
}

/// Registers provider repositories without cloning them. `urls` are their https addresses.
pub fn add_remote_projects(store: &Path, urls: Vec<String>, group: &str) -> Result<Vec<Project>, String> {
    use crate::collaboration::Provider;

    let mut projects = list_projects(store)?;
    for url in urls {
        let (path, repo) = crate::collaboration::remote_path(&url)
            .ok_or_else(|| format!("Indirizzo non valido: {url}"))?;
        let known = projects
            .iter()
            .any(|project| project.path.to_string_lossy().eq_ignore_ascii_case(&path.to_string_lossy()));
        if known {
            continue;
        }
        let provider = match repo.provider {
            Provider::GitHub => "GitHub",
            Provider::Bitbucket => "Bitbucket",
            Provider::GitLab => "GitLab",
        };
        projects.push(Project { path, name: repo.name, provider: provider.into(), group: group.trim().into() });
    }
    persist(store, &projects)?;
    Ok(projects)
}

pub fn refresh_providers(mut projects: Vec<Project>) -> Vec<Project> {
    for project in &mut projects {
        if project.path.join(".git").exists() {
            project.provider = detect_provider(&project.path).into();
        }
    }
    projects
}

fn project(path: &Path, group: &str) -> Result<Project, String> {
    let path = crate::paths::canonical(path)?;
    let valid = path.join(".git").exists()
        && Command::new("git")
            .current_dir(&path)
            .args(["rev-parse", "--is-inside-work-tree"])
            .output()
            .map(|result| result.status.success() && result.stdout == b"true\n")
            .unwrap_or(false);
    if !valid {
        return Err(format!("Repository Git non valido: {}", path.display()));
    }
    let provider = detect_provider(&path);
    let name = path.file_name().map_or_else(
        || path.display().to_string(),
        |name| name.to_string_lossy().into_owned(),
    );
    Ok(Project {
        path,
        name,
        provider: provider.into(),
        group: group.trim().into(),
    })
}

pub fn scan_repositories(store: &Path, folder: &Path) -> Result<Vec<Candidate>, String> {
    let root = crate::paths::canonical(folder)?;
    let mut pending = vec![root.clone()];
    fs::read_dir(&pending[0]).map_err(|error| error.to_string())?;
    let imported: HashSet<_> = list_projects(store)?
        .into_iter()
        .map(|project| project.path)
        .collect();
    let mut found = Vec::new();
    while let Some(path) = pending.pop() {
        if path.join(".git").exists()
            && let Ok(project) = project(&path, "")
        {
            found.push(Candidate {
                imported: imported.contains(&project.path),
                relative_path: path.strip_prefix(&root).unwrap_or(&path).to_path_buf(),
                project,
            });
            continue;
        }
        if let Ok(entries) = fs::read_dir(path) {
            for entry in entries.flatten() {
                if entry.file_name() != ".git" && entry.file_type().is_ok_and(|kind| kind.is_dir())
                {
                    pending.push(entry.path());
                }
            }
        }
    }
    found.sort_by(|a, b| a.project.path.cmp(&b.project.path));
    Ok(found)
}

pub fn import_projects(
    store: &Path,
    paths: Vec<PathBuf>,
    group: &str,
) -> Result<Vec<Project>, String> {
    let mut projects = list_projects(store)?;
    let mut existing: BTreeSet<_> = projects
        .iter()
        .map(|project| project.path.clone())
        .collect();
    for path in paths {
        let project = project(&path, group)?;
        if existing.insert(project.path.clone()) {
            projects.push(project);
        }
    }
    persist(store, &projects)?;
    Ok(projects)
}

/// Points a registered repository to the folder it was moved to, keeping its group and place.
/// Returns the list and the new path.
pub fn relocate_project(store: &Path, from: &Path, to: &Path) -> Result<(Vec<Project>, PathBuf), String> {
    let mut projects = list_projects(store)?;
    let index = projects
        .iter()
        .position(|project| project.path == from)
        .ok_or("Progetto non trovato")?;
    let found = project(to, &projects[index].group)?;
    if projects.iter().enumerate().any(|(other, project)| other != index && project.path == found.path) {
        return Err("Quella cartella è già nell'elenco.".into());
    }
    let path = found.path.clone();
    projects[index] = found;
    persist(store, &projects)?;
    Ok((projects, path))
}

pub fn move_project(store: &Path, path: &Path, group: &str) -> Result<Vec<Project>, String> {
    let mut projects = list_projects(store)?;
    let project = projects
        .iter_mut()
        .find(|project| project.path == path)
        .ok_or("Progetto non trovato")?;
    project.group = group.trim().into();
    persist(store, &projects)?;
    Ok(projects)
}

/// Saves the list in the given order. `order` must contain exactly the registered paths.
pub fn reorder_projects(store: &Path, order: &[PathBuf]) -> Result<Vec<Project>, String> {
    let projects = list_projects(store)?;
    if order.len() != projects.len() {
        return Err("L'ordine non corrisponde ai progetti registrati.".into());
    }
    let mut remaining = projects;
    let mut sorted = Vec::with_capacity(order.len());
    for path in order {
        let index = remaining
            .iter()
            .position(|project| &project.path == path)
            .ok_or("L'ordine contiene un progetto sconosciuto o ripetuto.")?;
        sorted.push(remaining.remove(index));
    }
    persist(store, &sorted)?;
    Ok(sorted)
}

fn persist(store: &Path, projects: &[Project]) -> Result<(), String> {
    let parent = store.parent().ok_or("Percorso del registro non valido")?;
    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let temporary = store.with_extension("tmp");
    let data = serde_json::to_vec_pretty(projects).map_err(|error| error.to_string())?;
    fs::write(&temporary, data).map_err(|error| error.to_string())?;
    fs::rename(temporary, store).map_err(|error| error.to_string())
}

pub fn initialize(destination: &Path) -> Result<PathBuf, String> {
    if !destination.is_absolute() {
        return Err("Indica un percorso assoluto.".into());
    }
    let probe = if destination.exists() {
        destination
    } else {
        destination
            .parent()
            .ok_or("Cartella di destinazione non valida.")?
    };
    if !probe.is_dir() {
        return Err("La cartella o il suo percorso padre non esistono.".into());
    }
    if destination.join(".git").exists()
        || crate::history::run_git(probe, &["rev-parse", "--git-dir"]).is_ok()
    {
        return Err("Scegli una cartella esterna a un repository Git esistente.".into());
    }
    let target = destination.to_str().ok_or("Percorso non valido.")?;
    crate::history::run_git_write(probe, &["init", "-b", "main", "--", target])?;
    crate::paths::canonical(destination)
}

pub fn remove_project(store: &Path, path: &Path) -> Result<Vec<Project>, String> {
    let mut projects = list_projects(store)?;
    projects.retain(|project| project.path != path);
    persist(store, &projects)?;
    Ok(projects)
}
