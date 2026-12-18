use crate::i18n::message;
use crate::history::{run_git, run_git_write};
use serde::Serialize;
use std::path::Path;

#[derive(Serialize)]
pub struct Entry {
    pub sha: String,
    pub reference: String,
    pub message: String,
}

pub fn list(path: &Path) -> Result<Vec<Entry>, String> {
    let output = run_git(path, &["stash", "list", "-z", "--format=%H%x00%gd%x00%gs"])?;
    let fields = output.split_terminator('\0').collect::<Vec<_>>();
    Ok(fields
        .chunks_exact(3)
        .map(|entry| Entry {
            sha: entry[0].into(),
            reference: entry[1].into(),
            message: entry[2].into(),
        })
        .collect())
}

fn verify(path: &Path, sha: &str) -> Result<(), String> {
    if list(path)?.iter().any(|entry| entry.sha == sha) {
        Ok(())
    } else {
        Err(message("stash_unavailable").into())
    }
}

pub fn preview(path: &Path, sha: &str) -> Result<String, String> {
    verify(path, sha)?;
    run_git(
        path,
        &[
            "stash",
            "show",
            "--patch",
            "--include-untracked",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            sha,
        ],
    )
}

pub fn save(path: &Path, message: &str, include_untracked: bool) -> Result<String, String> {
    let mut args = vec!["stash", "push"];
    if include_untracked {
        args.push("--include-untracked");
    }
    if !message.trim().is_empty() {
        args.extend(["--message", message.trim()]);
    }
    run_git_write(path, &args)
}

pub fn apply(path: &Path, sha: &str) -> Result<String, String> {
    verify(path, sha)?;
    run_git_write(path, &["stash", "apply", sha])
}
