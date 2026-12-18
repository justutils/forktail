//! Branch, tag and HEAD actions offered by the history context menus.

use crate::i18n::message;
use crate::history::{check_sha, run_git, run_git_write};
use std::path::Path;

fn check_branch_name(path: &Path, name: &str) -> Result<(), String> {
    if name.is_empty() || name.starts_with('-') {
        return Err(message("branch_name_invalid").into());
    }
    run_git(path, &["check-ref-format", &format!("refs/heads/{name}")])
        .map(|_| ())
        .map_err(|_| message("branch_name_not_valid_named").param("name", name).into())
}

fn exists(path: &Path, reference: &str) -> bool {
    run_git(path, &["rev-parse", "--verify", "--quiet", reference]).is_ok()
}

fn idle(path: &Path) -> Result<(), String> {
    if crate::merge::state(path)?.operation.is_some() {
        return Err(message("git_operation_finish_first").into());
    }
    Ok(())
}

/// Creates and checks out a local branch tracking `remote` (e.g. `origin/feature`).
pub fn checkout_remote(path: &Path, remote: &str) -> Result<String, String> {
    idle(path)?;
    if remote.starts_with('-') || !exists(path, &format!("refs/remotes/{remote}")) {
        return Err(message("remote_branch_unavailable").into());
    }
    let local = remote.split_once('/').map(|(_, name)| name).ok_or(message("remote_branch_invalid"))?;
    if exists(path, &format!("refs/heads/{local}")) {
        return Err(message("branch_exists_locally_switch").param("name", local).into());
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
        return Err(message("branch_unavailable").into());
    }
    check_branch_name(path, to)?;
    if exists(path, &format!("refs/heads/{to}")) {
        return Err(message("branch_exists").param("name", to).into());
    }
    run_git_write(path, &["branch", "-m", "--", from, to])
}

#[derive(serde::Serialize)]
pub struct BranchInfo {
    pub name: String,
    pub current: bool,
    /// Commits of the branch that no other branch or tag contains.
    pub unique_commits: usize,
    /// Remote branch matching this one (`origin/name`), with its previewed tip.
    pub remote: Option<RemoteBranch>,
}

#[derive(serde::Deserialize, serde::Serialize)]
pub struct RemoteBranch {
    pub name: String,
    pub sha: String,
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
        return Err(message("branch_unavailable").into());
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
    let remote = remote_of(path, name).and_then(|name| {
        remote_tip(path, &name).ok().map(|sha| RemoteBranch { name, sha })
    });
    Ok(BranchInfo { name: name.to_owned(), current, unique_commits, remote })
}

#[derive(Debug, serde::Serialize)]
pub struct BranchDeletion {
    pub status: &'static str,
    pub output: String,
}

/// Deletes the local branch and, if requested, attempts to delete the confirmed remote tip.
pub fn delete_branch(
    path: &Path,
    name: &str,
    force: bool,
    remote: Option<&RemoteBranch>,
) -> Result<BranchDeletion, String> {
    check_branch_name(path, name)?;
    let reference = format!("refs/heads/{name}");
    if run_git(path, &["symbolic-ref", "--quiet", "HEAD"]).is_ok_and(|head| head.trim() == reference) {
        return Err(message("branch_delete_current").into());
    }
    let remote_branch = if let Some(remote) = remote {
        if remote_of(path, name).as_deref() != Some(remote.name.as_str()) {
            return Err(message("branch_delete_remote_changed").into());
        }
        let (server, reference) = prepare_remote_delete(path, &remote.name, &remote.sha)?;
        Some((remote, server, reference))
    } else {
        None
    };
    let sha = run_git(path, &["rev-parse", "--verify", &reference])?;
    crate::recovery::save(path, "delete-branch", sha.trim())?;
    let mut output = run_git_write(path, &["branch", if force { "-D" } else { "-d" }, "--", name])?;
    if let Some((remote, server, reference)) = remote_branch {
        match push_remote_delete(path, server, &reference, &remote.sha) {
            Ok(remote_output) => {
                output.push('\n');
                output.push_str(&remote_output);
            }
            Err(error) => return Ok(BranchDeletion {
                status: "partial",
                output: message("branch_delete_partial")
                    .param("name", name)
                    .param("remote", &remote.name)
                    .detail(format!("{output}\n{error}"))
                    .into(),
            }),
        }
    }
    Ok(BranchDeletion { status: "completed", output })
}

fn remote_tip(path: &Path, remote_branch: &str) -> Result<String, String> {
    run_git(path, &["show-ref", "--hash", "--verify", &format!("refs/remotes/{remote_branch}")])
        .map(|sha| sha.trim().to_owned())
        .map_err(|_| message("remote_branch_unavailable").into())
}

fn prepare_remote_delete<'a>(
    path: &Path,
    remote_branch: &'a str,
    expected: &str,
) -> Result<(&'a str, String), String> {
    check_sha(expected)?;
    if remote_tip(path, remote_branch)? != expected {
        return Err(message("remote_branch_deletion_changed").into());
    }
    let (remote, branch) = remote_branch.split_once('/').ok_or(message("remote_branch_invalid"))?;
    if remote.starts_with('-') || !run_git(path, &["remote"])?.lines().any(|name| name == remote) {
        return Err(message("remote_not_configured").into());
    }
    let reference = format!("refs/heads/{branch}");
    run_git(path, &["check-ref-format", &reference]).map_err(|_| message("remote_branch_invalid"))?;
    Ok((remote, reference))
}

fn push_remote_delete(path: &Path, remote: &str, reference: &str, expected: &str) -> Result<String, String> {
    crate::recovery::save(path, "delete-remote-branch", expected)?;
    let lease = format!("--force-with-lease={reference}:{expected}");
    let deletion = format!(":{reference}");
    run_git_write(path, &[
        "push", "--no-follow-tags", "--recurse-submodules=no", &lease, "--", remote, &deletion,
    ])
}

/// Deletes `remote/branch` on the server only at the confirmed tip.
pub fn delete_remote_branch(path: &Path, remote_branch: &str, expected: &str) -> Result<String, String> {
    let (remote, reference) = prepare_remote_delete(path, remote_branch, expected)?;
    push_remote_delete(path, remote, &reference, expected).map_err(|error| {
        if error.contains("(stale info)") {
            message("remote_branch_changed_fetch").detail(error).into()
        } else {
            error
        }
    })
}

pub fn delete_tag(path: &Path, name: &str) -> Result<String, String> {
    if name.starts_with('-') || !exists(path, &format!("refs/tags/{name}")) {
        return Err(message("tag_unavailable").into());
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
        _ => return Err(message("reset_type_invalid").into()),
    };
    run_git(path, &["symbolic-ref", "--quiet", "HEAD"]).map_err(|_| message("reset_switch_to_branch"))?;
    let head = run_git(path, &["rev-parse", "--verify", "HEAD"])?.trim().to_owned();
    crate::recovery::save(path, "reset", &head)?;
    run_git_write(path, &["reset", flag, sha, "--"])
}
