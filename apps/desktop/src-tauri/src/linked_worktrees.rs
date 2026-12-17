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
    Ok(entries(project)?.into_iter().map(|(_, tree)| tree).collect())
}

/// Each worktree with the path as Git reported it, which is the form Git accepts back.
fn entries(project: &Path) -> Result<Vec<(String, LinkedWorktree)>, String> {
    let output = run_git(project, &["worktree", "list", "--porcelain", "-z"])?;
    let mut trees = Vec::<(String, LinkedWorktree)>::new();
    for field in output.split('\0') {
        if let Some(path) = field.strip_prefix("worktree ") {
            // Same form as the registered projects, which are canonical: on Windows Git reports
            // `C:/dir` while canonical paths are `\\?\C:\dir`. A missing folder keeps Git's form.
            let reported = PathBuf::from(path);
            let canonical = reported.canonicalize().unwrap_or(reported);
            let available = canonical.is_dir() && canonical.join(".git").exists();
            trees.push((path.to_owned(), LinkedWorktree {
                missing_submodules: if available { missing_submodules(&canonical) } else { 0 },
                available,
                path: canonical,
                branch: None,
            }));
        } else if let Some(branch) = field.strip_prefix("branch refs/heads/")
            && let Some((_, tree)) = trees.last_mut()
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
    let trees = entries(project)?;
    let (_, main) = trees.first().ok_or("Nessun worktree trovato.")?;
    if target == main.path {
        return Err("Il worktree principale non si può rimuovere.".into());
    }
    let (reported, _) = trees
        .iter()
        .find(|(_, tree)| tree.path == target)
        .ok_or("Worktree sconosciuto.")?;
    run_git_write(project, &["worktree", "remove", "--", reported])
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
