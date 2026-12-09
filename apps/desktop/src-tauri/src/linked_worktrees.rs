use crate::history::{run_git, run_git_write};
use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Serialize)]
pub struct LinkedWorktree {
    pub path: PathBuf,
    pub branch: Option<String>,
    pub available: bool,
    /// Submodules declared by the worktree but not checked out yet.
    pub missing_submodules: usize,
}

pub fn list(project: &Path) -> Result<Vec<LinkedWorktree>, String> {
    let output = run_git(project, &["worktree", "list", "--porcelain", "-z"])?;
    let mut trees = Vec::<LinkedWorktree>::new();
    for field in output.split('\0') {
        if let Some(path) = field.strip_prefix("worktree ") {
            let path = PathBuf::from(path);
            let available = path.is_dir() && path.join(".git").exists();
            trees.push(LinkedWorktree {
                missing_submodules: if available { missing_submodules(&path) } else { 0 },
                available,
                path,
                branch: None,
            });
        } else if let Some(branch) = field.strip_prefix("branch refs/heads/")
            && let Some(tree) = trees.last_mut()
        {
            tree.branch = Some(branch.into());
        }
    }
    Ok(trees)
}

pub fn add(project: &Path, destination: &Path, branch: &str) -> Result<String, String> {
    if !destination.is_absolute() || destination.symlink_metadata().is_ok() {
        return Err("Indica un percorso assoluto per una nuova cartella.".into());
    }
    if branch.starts_with('-') {
        return Err("Nome del branch non valido.".into());
    }
    run_git(
        project,
        &["check-ref-format", &format!("refs/heads/{branch}")],
    )?;
    let path = destination
        .to_str()
        .ok_or("Percorso del worktree non valido.")?;
    run_git_write(
        project,
        &["worktree", "add", "-b", branch, "--", path, "HEAD"],
    )
}

/// Removes a linked worktree. The main one cannot be removed, and git itself refuses
/// a worktree with changes or locked, so nothing is lost.
pub fn remove(project: &Path, target: &Path) -> Result<String, String> {
    let trees = list(project)?;
    let main = trees.first().ok_or("Nessun worktree trovato.")?;
    if target == main.path {
        return Err("Il worktree principale non si può rimuovere.".into());
    }
    if !trees.iter().any(|tree| tree.path == target) {
        return Err("Worktree sconosciuto.".into());
    }
    let path = target.to_str().ok_or("Percorso del worktree non valido.")?;
    run_git_write(project, &["worktree", "remove", "--", path])
}

/// Top-level submodules that are not initialized (`git submodule status` marks them with `-`).
fn missing_submodules(path: &Path) -> usize {
    run_git(path, &["submodule", "status"])
        .map(|status| status.lines().filter(|line| line.starts_with('-')).count())
        .unwrap_or(0)
}

/// Checks out every submodule of the worktree, recursively. A new worktree starts with them empty.
pub fn init_submodules(path: &Path) -> Result<String, String> {
    run_git_write(path, &["submodule", "update", "--init", "--recursive"])
}
