use crate::history::{run_git, run_git_write};
use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Serialize)]
pub struct LinkedWorktree {
    pub path: PathBuf,
    pub branch: Option<String>,
    pub available: bool,
}

pub fn list(project: &Path) -> Result<Vec<LinkedWorktree>, String> {
    let output = run_git(project, &["worktree", "list", "--porcelain", "-z"])?;
    let mut trees = Vec::<LinkedWorktree>::new();
    for field in output.split('\0') {
        if let Some(path) = field.strip_prefix("worktree ") {
            let path = PathBuf::from(path);
            trees.push(LinkedWorktree {
                available: path.is_dir() && path.join(".git").exists(),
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
