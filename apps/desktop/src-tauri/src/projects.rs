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
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|error| error.to_string()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(error.to_string()),
    }
}

fn project(path: &Path, group: &str) -> Result<Project, String> {
    let path = path.canonicalize().map_err(|error| error.to_string())?;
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
    let provider = Command::new("git")
        .current_dir(&path)
        .args(["remote", "get-url", "origin"])
        .output()
        .ok()
        .filter(|output| output.status.success())
        .map(|output| {
            let url = String::from_utf8_lossy(&output.stdout);
            let location = url
                .trim()
                .split_once("://")
                .map_or(url.trim(), |(_, location)| location);
            let host = location.split(['/', ':']).next().unwrap_or_default();
            match host.rsplit('@').next().unwrap_or_default() {
                "github.com" => "GitHub",
                "bitbucket.org" => "Bitbucket",
                "gitlab.com" => "GitLab",
                _ => "Git",
            }
        })
        .unwrap_or("Git");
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
    let root = folder.canonicalize().map_err(|error| error.to_string())?;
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

fn persist(store: &Path, projects: &[Project]) -> Result<(), String> {
    let parent = store.parent().ok_or("Percorso del registro non valido")?;
    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let temporary = store.with_extension("tmp");
    let data = serde_json::to_vec_pretty(projects).map_err(|error| error.to_string())?;
    fs::write(&temporary, data).map_err(|error| error.to_string())?;
    fs::rename(temporary, store).map_err(|error| error.to_string())
}
