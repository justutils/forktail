//! Filesystem paths in the platform's own form. On Windows that is `C:\dir`: Git reports
//! `C:/dir` and `std::fs::canonicalize` returns `\\?\C:\dir`, so every path the app keeps,
//! compares or shows goes through here.

use std::path::{Path, PathBuf};

/// Absolute path with links resolved, without the `\\?\` prefix on Windows when the plain form is valid.
pub fn canonical(path: &Path) -> Result<PathBuf, String> {
    dunce::canonicalize(path).map_err(|error| error.to_string())
}

/// Drops the `\\?\` prefix on Windows when the plain form means the same path. Elsewhere unchanged.
pub fn simplified(path: &Path) -> PathBuf {
    dunce::simplified(path).to_path_buf()
}

/// A filesystem path printed by Git, which uses forward slashes on every platform.
pub fn from_git(path: &str) -> PathBuf {
    #[cfg(windows)]
    let path = path.replace('/', "\\");
    simplified(Path::new(&path))
}

/// `base` followed by a repository-relative path from Git (`lib/sub`), with native separators.
pub fn join_git(base: &Path, relative: &str) -> PathBuf {
    let mut path = base.to_path_buf();
    path.extend(relative.split('/').filter(|part| !part.is_empty()));
    path
}
