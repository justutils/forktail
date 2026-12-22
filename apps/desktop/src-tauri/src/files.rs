//! Reads one file of a repository, as it is in a commit or in the worktree. Nothing here writes.

use crate::history::{check_sha, combined_output, git_output};
use crate::i18n::message;
use crate::paths;
use serde::Serialize;
use std::fs;
use std::path::{Component, Path, PathBuf};

/// Larger files are not sent to the interface.
pub const MAX_SIZE: u64 = 5 * 1024 * 1024;

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Text,
    Binary,
    TooLarge,
}

#[derive(Serialize)]
pub struct FileContent {
    pub kind: Kind,
    /// Empty unless `kind` is `Text`.
    pub text: String,
    pub size: u64,
}

impl FileContent {
    fn too_large(size: u64) -> Self {
        Self { kind: Kind::TooLarge, text: String::new(), size }
    }

    fn new(bytes: &[u8]) -> Self {
        let size = bytes.len() as u64;
        // Same rule as Git: a NUL near the start means binary.
        if bytes.iter().take(8000).any(|byte| *byte == 0) {
            return Self { kind: Kind::Binary, text: String::new(), size };
        }
        Self { kind: Kind::Text, text: String::from_utf8_lossy(bytes).into_owned(), size }
    }
}

/// The file at `sha`, or the one in the worktree without it. A link reads as its target, as Git stores it.
pub fn read(repo: &Path, file: &str, sha: Option<&str>) -> Result<FileContent, String> {
    match sha {
        Some(sha) => committed(repo, file, sha),
        None => working(repo, file),
    }
}

fn committed(repo: &Path, file: &str, sha: &str) -> Result<FileContent, String> {
    check_sha(sha)?;
    let object = format!("{sha}:{file}");
    let kind = git_output(repo, &["cat-file", "-t", &object])?;
    if !kind.status.success() {
        return Err(message("file_missing_in_commit").into());
    }
    if kind.stdout.trim_ascii() != b"blob" {
        return Err(message("file_not_regular").into());
    }
    let size = git_output(repo, &["cat-file", "-s", &object])?;
    let size: u64 = String::from_utf8_lossy(&size.stdout).trim().parse().map_err(|_| combined_output(&size))?;
    if size > MAX_SIZE {
        return Ok(FileContent::too_large(size));
    }
    let output = git_output(repo, &["cat-file", "blob", &object])?;
    if output.status.success() { Ok(FileContent::new(&output.stdout)) } else { Err(combined_output(&output)) }
}

/// Path of a repository file whose folder really is inside the repository. The file itself may be missing or a link.
fn inside(repo: &Path, file: &str) -> Result<PathBuf, String> {
    let outside = || String::from(message("file_outside_repository"));
    let relative = Path::new(file);
    let plain = relative.components().all(|part| matches!(part, Component::Normal(_)));
    let private = relative.components().next().is_none_or(|first| first.as_os_str().eq_ignore_ascii_case(".git"));
    if !plain || private {
        return Err(outside());
    }
    let path = paths::join_git(repo, file);
    let folder = path.parent().ok_or_else(outside)?;
    if folder.exists() && !paths::canonical(folder)?.starts_with(paths::canonical(repo)?) {
        return Err(outside());
    }
    Ok(path)
}

fn working(repo: &Path, file: &str) -> Result<FileContent, String> {
    let path = inside(repo, file)?;
    let metadata = path.symlink_metadata().map_err(|_| message("file_missing_in_worktree"))?;
    if metadata.is_symlink() {
        let target = fs::read_link(&path).map_err(|error| error.to_string())?;
        return Ok(FileContent::new(target.to_string_lossy().as_bytes()));
    }
    if !metadata.is_file() {
        return Err(message("file_not_regular").into());
    }
    if metadata.len() > MAX_SIZE {
        return Ok(FileContent::too_large(metadata.len()));
    }
    Ok(FileContent::new(&fs::read(&path).map_err(|error| error.to_string())?))
}

/// Real path of a worktree file to hand to another program: links are followed, but only within the repository.
pub fn locate(repo: &Path, file: &str) -> Result<PathBuf, String> {
    let path = inside(repo, file)?;
    if !path.exists() {
        return Err(message("file_missing_in_worktree").into());
    }
    let real = paths::canonical(&path)?;
    if !real.starts_with(paths::canonical(repo)?) {
        return Err(message("file_outside_repository").into());
    }
    if !real.is_file() {
        return Err(message("file_not_regular").into());
    }
    Ok(real)
}
