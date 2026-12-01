//! Branch, tag and HEAD actions offered by the history context menus.

use crate::history::{check_sha, run_git, run_git_write};
use std::path::Path;

fn check_branch_name(path: &Path, name: &str) -> Result<(), String> {
    if name.is_empty() || name.starts_with('-') {
        return Err("Nome del branch non valido.".into());
    }
    run_git(path, &["check-ref-format", &format!("refs/heads/{name}")])
        .map(|_| ())
        .map_err(|_| format!("«{name}» non è un nome di branch valido."))
}

fn exists(path: &Path, reference: &str) -> bool {
    run_git(path, &["rev-parse", "--verify", "--quiet", reference]).is_ok()
}

fn idle(path: &Path) -> Result<(), String> {
    if crate::merge::state(path)?.operation.is_some() {
        return Err("Completa prima l’operazione Git in corso.".into());
    }
    Ok(())
}

/// Creates and checks out a local branch tracking `remote` (e.g. `origin/feature`).
pub fn checkout_remote(path: &Path, remote: &str) -> Result<String, String> {
    idle(path)?;
    if remote.starts_with('-') || !exists(path, &format!("refs/remotes/{remote}")) {
        return Err("Branch remoto non disponibile.".into());
    }
    let local = remote.split_once('/').map(|(_, name)| name).ok_or("Branch remoto non valido.")?;
    if exists(path, &format!("refs/heads/{local}")) {
        return Err(format!("Esiste già un branch locale «{local}». Passa a quello."));
    }
    run_git_write(path, &["switch", "--track", &format!("refs/remotes/{remote}")])
        .or_else(|_| run_git_write(path, &["switch", "-c", local, "--track", remote]))
}

/// Checks out a commit without a branch (detached HEAD).
pub fn checkout_detached(path: &Path, sha: &str) -> Result<String, String> {
    check_sha(sha)?;
    idle(path)?;
    run_git_write(path, &["switch", "--detach", sha])
}

pub fn rename_branch(path: &Path, from: &str, to: &str) -> Result<String, String> {
    let to = to.trim();
    if from.starts_with('-') || !exists(path, &format!("refs/heads/{from}")) {
        return Err("Branch non disponibile.".into());
    }
    check_branch_name(path, to)?;
    if exists(path, &format!("refs/heads/{to}")) {
        return Err(format!("Il branch «{to}» esiste già."));
    }
    run_git_write(path, &["branch", "-m", "--", from, to])
}

#[derive(serde::Serialize)]
pub struct BranchInfo {
    pub name: String,
    pub current: bool,
    /// Commits of the branch that no other branch or tag contains.
    pub unique_commits: usize,
    /// Remote branch matching this one (`origin/name`), if any.
    pub remote: Option<String>,
}

/// Remote branch for `name`: its upstream if set, otherwise `origin/name` when it exists.
fn remote_of(path: &Path, name: &str) -> Option<String> {
    let upstream = run_git(path, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", &format!("{name}@{{upstream}}")])
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty() && exists(path, &format!("refs/remotes/{value}")));
    upstream.or_else(|| {
        let candidate = format!("origin/{name}");
        exists(path, &format!("refs/remotes/{candidate}")).then_some(candidate)
    })
}

/// What deleting `name` would lose, shown before asking for confirmation.
pub fn branch_info(path: &Path, name: &str) -> Result<BranchInfo, String> {
    if name.starts_with('-') || !exists(path, &format!("refs/heads/{name}")) {
        return Err("Branch non disponibile.".into());
    }
    let current = run_git(path, &["symbolic-ref", "--quiet", "--short", "HEAD"]).is_ok_and(|head| head.trim() == name);
    let own = format!("refs/heads/{name}");
    let others: Vec<String> = run_git(path, &["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes", "refs/tags"])?
        .lines()
        .filter(|reference| *reference != own && !reference.ends_with("/HEAD"))
        .map(|reference| format!("^{reference}"))
        .collect();
    let mut args = vec!["rev-list", "--count", own.as_str()];
    args.extend(others.iter().map(String::as_str));
    args.push("--");
    let unique_commits = run_git(path, &args)?.trim().parse().unwrap_or(0);
    Ok(BranchInfo { name: name.to_owned(), current, unique_commits, remote: remote_of(path, name) })
}

/// Deletes a local branch. Unmerged branches need `force`; the tip is kept in
/// Recovery either way. With `remote`, the matching remote branch is deleted too.
pub fn delete_branch(path: &Path, name: &str, force: bool, remote: bool) -> Result<String, String> {
    let info = branch_info(path, name)?;
    if info.current {
        return Err("Non puoi eliminare il branch corrente: passa prima a un altro branch.".into());
    }
    let remote_branch = if remote { Some(info.remote.clone().ok_or("Questo branch non esiste sul remoto.")?) } else { None };
    let sha = run_git(path, &["rev-parse", "--verify", &format!("refs/heads/{name}")])?;
    crate::recovery::save(path, "delete-branch", sha.trim())?;
    let mut output = run_git_write(path, &["branch", if force { "-D" } else { "-d" }, "--", name])?;
    if let Some(remote_branch) = remote_branch {
        output.push('\n');
        output.push_str(&delete_remote_branch(path, &remote_branch)?);
    }
    Ok(output)
}

/// Deletes `remote/branch` on the server (`git push remote --delete branch`).
pub fn delete_remote_branch(path: &Path, remote_branch: &str) -> Result<String, String> {
    if remote_branch.starts_with('-') || !exists(path, &format!("refs/remotes/{remote_branch}")) {
        return Err("Branch remoto non disponibile.".into());
    }
    let (remote, branch) = remote_branch.split_once('/').ok_or("Branch remoto non valido.")?;
    if !run_git(path, &["remote"])?.lines().any(|name| name == remote) {
        return Err("Remoto non configurato.".into());
    }
    if let Ok(sha) = run_git(path, &["rev-parse", "--verify", &format!("refs/remotes/{remote_branch}")]) {
        crate::recovery::save(path, "delete-remote-branch", sha.trim())?;
    }
    run_git_write(path, &["push", remote, "--delete", "--", branch])
}

pub fn delete_tag(path: &Path, name: &str) -> Result<String, String> {
    if name.starts_with('-') || !exists(path, &format!("refs/tags/{name}")) {
        return Err("Tag non disponibile.".into());
    }
    run_git_write(path, &["tag", "-d", "--", name])
}

/// Moves the current branch to `sha`. `soft` keeps the changes staged, `mixed`
/// keeps them in the files. Hard resets are not offered: nothing is discarded.
pub fn reset_branch(path: &Path, sha: &str, mode: &str) -> Result<String, String> {
    check_sha(sha)?;
    idle(path)?;
    let flag = match mode {
        "soft" => "--soft",
        "mixed" => "--mixed",
        _ => return Err("Tipo di reset non valido.".into()),
    };
    run_git(path, &["symbolic-ref", "--quiet", "HEAD"]).map_err(|_| "Passa a un branch prima del reset.")?;
    let head = run_git(path, &["rev-parse", "--verify", "HEAD"])?.trim().to_owned();
    crate::recovery::save(path, "reset", &head)?;
    run_git_write(path, &["reset", flag, sha, "--"])
}
