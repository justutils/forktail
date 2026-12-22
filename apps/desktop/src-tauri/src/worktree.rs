use crate::i18n::message;
use crate::history::{combined_output, git_output, run_git, run_git_write};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    io::Write,
    path::Path,
    process::Stdio,
};

#[derive(Default, Serialize)]
pub struct Changes {
    pub unstaged: Vec<String>,
    pub staged: Vec<String>,
    pub untracked: Vec<String>,
    /// Files with unresolved conflicts; they are left out of the other lists.
    pub conflicted: Vec<String>,
    /// Two-letter `git status` code for every changed path (index, worktree).
    pub codes: BTreeMap<String, String>,
}

pub fn changes(path: &Path) -> Result<Changes, String> {
    // Keep rename sources and destinations as separate paths so each index entry
    // can be staged or unstaged independently.
    let status = run_git(path, &[
        "--no-optional-locks", "status", "--porcelain=v1", "-z", "--no-renames",
        "--untracked-files=all",
    ])?;
    let mut changes = Changes::default();
    for entry in status.split_terminator('\0') {
        let (Some(code), Some(file)) = (entry.get(..2), entry.get(3..)) else { continue };
        match code {
            "??" => changes.untracked.push(file.to_owned()),
            "DD" | "AU" | "UD" | "UA" | "DU" | "AA" | "UU" => changes.conflicted.push(file.to_owned()),
            _ => {
                let [index, worktree] = [code.as_bytes()[0], code.as_bytes()[1]];
                if index != b' ' {
                    changes.staged.push(file.to_owned());
                }
                if worktree != b' ' {
                    changes.unstaged.push(file.to_owned());
                }
            }
        }
        changes.codes.insert(file.to_owned(), code.to_owned());
    }
    Ok(changes)
}

#[derive(Serialize)]
pub struct WorktreeDiff {
    pub patch: String,
    pub hunks: usize,
    pub snapshot: [u8; 32],
}

fn diff_bytes(path: &Path, file: &str, staged: bool) -> Result<Vec<u8>, String> {
    let mut args = vec!["diff", "--no-color", "--no-ext-diff", "--no-textconv",
        "--no-renames", "--src-prefix=a/", "--dst-prefix=b/",
    ];
    if staged {
        args.push("--cached");
    }
    args.extend(["--", file]);
    let output = git_output(path, &args)?;
    if output.status.success() {
        Ok(output.stdout)
    } else {
        Err(combined_output(&output))
    }
}

fn hunk_offsets(patch: &[u8]) -> impl Iterator<Item = usize> {
    patch.windows(4)
        .enumerate()
        .filter_map(|(offset, line)| (line == b"\n@@ ").then_some(offset + 1))
}

pub fn diff(path: &Path, file: &str, staged: bool) -> Result<WorktreeDiff, String> {
    let patch = diff_bytes(path, file, staged)?;
    Ok(WorktreeDiff {
        patch: String::from_utf8_lossy(&patch).into_owned(),
        hunks: if staged { 0 } else { hunk_offsets(&patch).count() },
        snapshot: Sha256::digest(&patch).into(),
    })
}

pub fn stage_hunk(path: &Path, file: &str, expected: &[u8; 32], hunk: usize) -> Result<(), String> {
    let live = diff_bytes(path, file, false)?;
    if &Sha256::digest(&live)[..] != expected {
        return Err(message("diff_changed_reopen_file").into());
    }
    let offsets = hunk_offsets(&live).collect::<Vec<_>>();
    let start = *offsets.get(hunk).ok_or(message("hunk_unavailable"))?;
    let end = offsets.get(hunk + 1).copied().unwrap_or(live.len());
    let mut child = crate::system_env::command("git")
        .args(["apply", "--cached", "--whitespace=nowarn", "-"])
        .current_dir(path)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| error.to_string())?;
    let write_result = {
        let mut input = child.stdin.take().ok_or(message("git_input_unavailable"))?;
        input.write_all(&live[..offsets[0]]).and_then(|_| input.write_all(&live[start..end]))
    };
    let output = child
        .wait_with_output()
        .map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_owned());
    }
    write_result.map_err(|error| error.to_string())
}

pub fn action(path: &Path, action: &str, value: &str) -> Result<String, String> {
    if action == "publish" {
        return publish(path, value);
    }
    let args: &[&str] = match action {
        "stage" => &["add", "--", value],
        "unstage" => {
            if run_git(path, &["rev-parse", "--verify", "HEAD"]).is_ok() {
                &["restore", "--staged", "--", value]
            } else {
                &["rm", "--cached", "--", value]
            }
        }
        "commit" if !value.trim().is_empty() => &["commit", "-m", value],
        "commit_signed" if !value.trim().is_empty() => &["commit", "-S", "-m", value],
        "create_branch" if !value.starts_with('-') => &["switch", "-c", value],
        "switch_branch"
            if crate::merge::branches(path)?
                .iter()
                .any(|name| name.strip_prefix("refs/heads/") == Some(value)) =>
        {
            &["switch", "--", value]
        }
        "fetch" if value.is_empty() => &["fetch"],
        "fetch" if value == "prune" => &["fetch", "--prune"],
        // Also every initialized submodule, used when a repository is selected.
        "fetch" if value == "all" => &["fetch", "--recurse-submodules=yes", "--jobs=4"],
        "fetch" if value == "all-prune" => &["fetch", "--recurse-submodules=yes", "--jobs=4", "--prune"],
        "pull" if value.is_empty() || value == "ff" => &["pull", "--ff-only"],
        "pull" if value == "ff-autostash" => &["pull", "--ff-only", "--autostash"],
        "pull" if value == "rebase" => &["pull", "--rebase"],
        "pull" if value == "rebase-autostash" => &["pull", "--rebase", "--autostash"],
        "pull" if value == "merge" => &["pull", "--no-rebase", "--no-edit"],
        "pull" if value == "merge-autostash" => &["pull", "--no-rebase", "--no-edit", "--autostash"],
        "push" => &["push", "--recurse-submodules=check"],
        _ => return Err(message("git_operation_invalid").into()),
    };
    run_git_write(path, args).map_err(|error| {
        if action != "push" {
            return error;
        }
        let target = run_git(path, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{push}"]).ok();
        explain_push_error(error, target.as_deref().map(str::trim))
    })
}

/// Pushes the current branch to `remote` under the same name and makes it follow the new remote branch.
fn publish(path: &Path, remote: &str) -> Result<String, String> {
    let branch = run_git(path, &["symbolic-ref", "--quiet", "--short", "HEAD"])
        .map(|name| name.trim().to_owned())
        .map_err(|_| message("branch_detached_switch"))?;
    if !crate::remotes::names(path)?.iter().any(|known| known == remote) {
        return Err(message("remote_missing").param("name", remote).into());
    }
    let refspec = format!("refs/heads/{branch}:refs/heads/{branch}");
    run_git_write(
        path,
        &["push", "--recurse-submodules=check", "--set-upstream", "--", remote, &refspec],
    )
    .map_err(|error| explain_push_error(error, Some(&format!("{remote}/{branch}"))))
}

/// Remote a branch with no upstream is offered for publication on: the one it or the repository
/// already pushes to, else `origin`, else the first one.
fn default_publish_remote(path: &Path, branch: &str, remotes: &[String]) -> String {
    [
        format!("branch.{branch}.pushRemote"),
        "remote.pushDefault".to_owned(),
        format!("branch.{branch}.remote"),
    ]
    .iter()
    .filter_map(|key| crate::remotes::config(path, key))
    .chain(["origin".to_owned()])
    .find(|name| remotes.contains(name))
    .unwrap_or_else(|| remotes[0].clone())
}

/// The guidance for a push Git refused, when the failure is a recognizable one.
pub(crate) fn push_hint(error: &str) -> Option<PushHint> {
    let details = error.to_ascii_lowercase();
    if details.contains("changes must be made through a pull request")
        || details.contains("protected branch hook declined")
        || details.contains("not allowed to push code to protected branches")
        || details.contains("do not have permission to push to this branch")
    {
        Some(PushHint::ProtectedBranch)
    } else if details.contains("(non-fast-forward)") || details.contains("(fetch first)") {
        Some(PushHint::RemoteAhead)
    } else if details.contains("has no upstream branch") {
        Some(PushHint::NoUpstream)
    } else if details.contains("authentication failed") || details.contains("permission denied (publickey)") {
        Some(PushHint::AuthFailed)
    } else {
        None
    }
}

#[derive(Clone, Copy)]
pub(crate) enum PushHint {
    ProtectedBranch,
    RemoteAhead,
    NoUpstream,
    AuthFailed,
}

/// Keep Git's diagnostic and prepend guidance only for recognizable failures.
pub(crate) fn explain_push_error(error: String, target: Option<&str>) -> String {
    let target = target.filter(|name| !name.is_empty());
    let hint = match (push_hint(&error), target) {
        (None, _) => return error,
        (Some(PushHint::ProtectedBranch), Some(target)) => message("push_protected_branch").param("target", target),
        (Some(PushHint::ProtectedBranch), None) => message("push_protected_branch_untargeted"),
        (Some(PushHint::RemoteAhead), Some(target)) => message("push_remote_ahead").param("target", target),
        (Some(PushHint::RemoteAhead), None) => message("push_remote_ahead_untargeted"),
        (Some(PushHint::NoUpstream), _) => message("push_no_upstream"),
        (Some(PushHint::AuthFailed), _) => message("push_auth_failed"),
    };
    hint.detail(error).into()
}

/// The message for a push that failed after the local commits were saved, with the guidance for the target.
pub(crate) fn push_failed_kept(error: String, target: &str) -> String {
    match push_hint(&error) {
        Some(PushHint::ProtectedBranch) => message("push_failed_kept_protected_branch").param("target", target),
        Some(PushHint::RemoteAhead) => message("push_failed_kept_remote_ahead").param("target", target),
        Some(PushHint::NoUpstream) => message("push_failed_kept_no_upstream"),
        Some(PushHint::AuthFailed) => message("push_failed_kept_auth_failed"),
        None => message("push_failed_kept"),
    }
    .detail(error)
    .into()
}

pub fn sync_summary(path: &Path, action: &str) -> Result<String, String> {
    let branch = run_git(path, &["status", "--short", "--branch"])?;
    let head = branch.lines().next().unwrap_or("");
    let tracking = if action == "push" {
        "@{push}"
    } else {
        "@{upstream}"
    };
    let Ok(destination) = run_git(
        path,
        &[
            "rev-parse",
            "--abbrev-ref",
            "--symbolic-full-name",
            tracking,
        ],
    ) else {
        return Ok(message("sync_preview_no_remote_refs").param("head", head).into());
    };
    let destination = destination.trim();
    let range = if action == "push" {
        format!("{tracking}..HEAD")
    } else {
        format!("HEAD..{tracking}")
    };
    let commits = run_git(path, &["log", "-n", "12", "--format=%h %s", &range]).unwrap_or_default();
    if commits.is_empty() {
        return Ok(message("sync_preview_no_commits").param("head", head).param("destination", destination).into());
    }
    Ok(message("sync_preview")
        .param("head", head)
        .param("destination", destination)
        .param("commits", commits.trim())
        .into())
}

#[derive(Serialize)]
pub struct SyncCommit {
    pub sha: String,
    pub subject: String,
}

#[derive(Serialize)]
pub struct SyncFile {
    pub path: String,
    /// `added`, `modified` or `deleted`.
    pub status: &'static str,
    /// `None` for binary files.
    pub additions: Option<u32>,
    pub deletions: Option<u32>,
}

#[derive(Serialize)]
pub struct SyncPreview {
    pub branch: String,
    /// Remote-tracking branch the action talks to, when configured.
    pub destination: Option<String>,
    pub commits: Vec<SyncCommit>,
    pub files: Vec<SyncFile>,
    /// A push of a branch with no remote branch: where it can be published.
    pub publish: Option<PublishPlan>,
}

#[derive(Serialize)]
pub struct PublishPlan {
    pub remotes: Vec<String>,
    /// Remote proposed first.
    pub remote: String,
}

/// Commits of the current branch that no remote has yet, newest first, and the files they change.
fn unpublished(path: &Path) -> Result<(Vec<SyncCommit>, Vec<SyncFile>), String> {
    let commits: Vec<SyncCommit> = run_git(
        path,
        &["log", "-n", "200", "--format=%H%x1f%s", "HEAD", "--not", "--remotes", "--"],
    )?
    .lines()
    .filter_map(|line| line.split_once('\x1f'))
    .map(|(sha, subject)| SyncCommit { sha: sha.to_owned(), subject: subject.to_owned() })
    .collect();
    let files = match commits.last() {
        Some(oldest) if commits.len() < 200 => {
            let parent = format!("{}^", oldest.sha);
            if run_git(path, &["rev-parse", "--verify", "--quiet", &parent]).is_ok() {
                file_changes(path, &[&format!("{parent}...HEAD")])?
            } else {
                Vec::new()
            }
        }
        _ => Vec::new(),
    };
    Ok((commits, files))
}

/// Lists the commits and files a push or pull would move, from local references.
pub fn sync_preview(path: &Path, action: &str) -> Result<SyncPreview, String> {
    let tracking = match action {
        "push" => "@{push}",
        "pull" => "@{upstream}",
        _ => return Err(message("git_operation_invalid").into()),
    };
    let branch = run_git(path, &["symbolic-ref", "--quiet", "--short", "HEAD"])
        .map(|name| name.trim().to_owned())
        .unwrap_or_else(|_| message("head_detached").into());
    let destination = run_git(
        path,
        &["rev-parse", "--abbrev-ref", "--symbolic-full-name", tracking],
    )
    .ok()
    .map(|name| name.trim().to_owned())
    .filter(|name| !name.is_empty());
    let Some(target) = destination.as_deref() else {
        let on_branch = run_git(path, &["symbolic-ref", "--quiet", "HEAD"]).is_ok();
        let remotes = crate::remotes::names(path).unwrap_or_default();
        if action == "push" && on_branch && !remotes.is_empty() {
            let (commits, files) = unpublished(path)?;
            let remote = default_publish_remote(path, &branch, &remotes);
            return Ok(SyncPreview { branch, destination, commits, files, publish: Some(PublishPlan { remotes, remote }) });
        }
        return Ok(SyncPreview { branch, destination, commits: Vec::new(), files: Vec::new(), publish: None });
    };
    let (commit_range, diff_range) = if action == "push" {
        (format!("{target}..HEAD"), format!("{target}...HEAD"))
    } else {
        (format!("HEAD..{target}"), format!("HEAD...{target}"))
    };
    let commits = run_git(
        path,
        &["log", "-n", "200", "--format=%H%x1f%s", &commit_range, "--"],
    )?
    .lines()
    .filter_map(|line| line.split_once('\x1f'))
    .map(|(sha, subject)| SyncCommit { sha: sha.to_owned(), subject: subject.to_owned() })
    .collect();
    let files = file_changes(path, &[&diff_range])?;
    Ok(SyncPreview { branch, destination, commits, files, publish: None })
}

#[derive(Serialize)]
pub struct SyncStatus {
    pub branch: Option<String>,
    pub upstream: Option<String>,
    /// Local commits missing from the upstream.
    pub ahead: usize,
    /// Upstream commits missing locally, as of the last fetch.
    pub behind: usize,
    pub dirty: bool,
}

pub fn sync_status(path: &Path) -> Result<SyncStatus, String> {
    let dirty = !run_git(
        path,
        &["--no-optional-locks", "status", "--porcelain=v1", "-z", "--untracked-files=normal"],
    )?.is_empty();
    let branch = run_git(path, &["symbolic-ref", "--quiet", "--short", "HEAD"])
        .ok()
        .map(|name| name.trim().to_owned());
    let upstream = run_git(
        path,
        &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"],
    )
    .ok()
    .map(|name| name.trim().to_owned())
    .filter(|name| !name.is_empty());
    let (mut ahead, mut behind) = (0, 0);
    if upstream.is_some() {
        let counts = run_git(path, &["rev-list", "--left-right", "--count", "@{upstream}...HEAD", "--"])?;
        let mut numbers = counts.split_whitespace().map(|value| value.parse().unwrap_or(0));
        behind = numbers.next().unwrap_or(0);
        ahead = numbers.next().unwrap_or(0);
    }
    Ok(SyncStatus { branch, upstream, ahead, behind, dirty })
}

/// Files changed between the given revisions (`diff <revisions> --`), with line counts.
pub fn file_changes(path: &Path, revisions: &[&str]) -> Result<Vec<SyncFile>, String> {
    let run = |format: &str| {
        let mut args = vec!["diff", format, "-z", "--no-renames"];
        args.extend_from_slice(revisions);
        args.push("--");
        run_git(path, &args)
    };
    let statuses = run("--name-status")?;
    let numbers = run("--numstat")?;
    let mut counts = std::collections::HashMap::new();
    for entry in numbers.split_terminator('\0') {
        let mut parts = entry.splitn(3, '\t');
        let (Some(added), Some(removed), Some(file)) = (parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        counts.insert(file.to_owned(), (added.parse().ok(), removed.parse().ok()));
    }
    let mut files = Vec::new();
    let mut entries = statuses.split_terminator('\0');
    while let (Some(code), Some(file)) = (entries.next(), entries.next()) {
        let status = match code.chars().next() {
            Some('A') => "added",
            Some('D') => "deleted",
            _ => "modified",
        };
        let (additions, deletions) = counts.get(file).copied().unwrap_or((None, None));
        files.push(SyncFile {
            path: file.to_owned(),
            status,
            additions,
            deletions,
        });
    }
    Ok(files)
}

/// Creates a local branch pointing at `sha` without switching to it.
pub fn create_branch_at(path: &Path, name: &str, sha: &str) -> Result<String, String> {
    crate::history::check_sha(sha)?;
    let name = name.trim();
    if name.is_empty() || name.starts_with('-') {
        return Err(message("branch_name_invalid").into());
    }
    run_git(path, &["check-ref-format", &format!("refs/heads/{name}")])
        .map_err(|_| message("branch_name_not_valid_named").param("name", name))?;
    if run_git(path, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{name}")]).is_ok() {
        return Err(message("branch_exists").param("name", name).into());
    }
    run_git_write(path, &["branch", "--", name, sha])
}

#[derive(Serialize)]
pub struct SubmoduleChanges {
    /// Absolute path of the submodule's working tree.
    pub directory: String,
    pub changed: usize,
}

#[derive(Serialize)]
pub struct ChangeCounts {
    /// Changed files of the repository itself; submodules are not counted here.
    pub changed: usize,
    /// Changed files of every initialized submodule, at any depth.
    pub submodules: Vec<SubmoduleChanges>,
}

/// Files with local changes (including untracked ones), ignoring submodule entries
/// so a change inside a submodule is not counted again in its parent.
pub fn changed_files(path: &Path) -> Result<usize, String> {
    Ok(run_git(path, &["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=all", "--no-renames"])?
        .split_terminator('\0')
        .filter(|entry| !entry.is_empty())
        .count())
}

pub fn change_counts(path: &Path) -> Result<ChangeCounts, String> {
    let changed = changed_files(path)?;
    let mut submodules = Vec::new();
    // `git submodule status --recursive`: "<flag><sha> <path> (<describe>)", '-' = not initialized.
    let listing = run_git(path, &["submodule", "status", "--recursive"]).unwrap_or_default();
    for line in listing.lines() {
        if line.starts_with('-') || line.len() < 42 {
            continue;
        }
        let rest = &line[42..];
        let relative = rest.rsplit_once(" (").map(|(name, _)| name).unwrap_or(rest).trim();
        if relative.is_empty() {
            continue;
        }
        let directory = crate::paths::join_git(path, relative);
        if let Ok(count) = changed_files(&directory) {
            submodules.push(SubmoduleChanges { directory: directory.display().to_string(), changed: count });
        }
    }
    Ok(ChangeCounts { changed, submodules })
}

#[cfg(test)]
mod push_feedback_tests {
    use super::explain_push_error;

    #[test]
    fn protected_branch_error_suggests_a_pull_request_and_keeps_git_output() {
        let diagnostic = "remote: Changes must be made through a pull request.";
        let message = explain_push_error(diagnostic.into(), Some("origin/master"));
        assert_eq!(crate::i18n::code_of(&message).as_deref(), Some("push_protected_branch"));
        assert_eq!(crate::i18n::param_of(&message, "target").as_deref(), Some("origin/master"));
        assert!(message.contains(diagnostic));
    }

    #[test]
    fn generic_hook_failure_does_not_claim_branch_protection() {
        let diagnostic = "remote rejected (pre-receive hook declined)";
        assert_eq!(explain_push_error(diagnostic.into(), None), diagnostic);
    }
}

#[cfg(test)]
mod publish_tests {
    use super::{action, sync_preview};
    use crate::history::run_git;
    use std::path::Path;

    fn commit(path: &Path, message: &str) {
        run_git(
            path,
            &["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", message],
        )
        .unwrap();
    }

    #[test]
    fn a_branch_without_a_remote_branch_is_offered_for_publication_and_then_follows_it() {
        let fixture = tempfile::tempdir().unwrap();
        let working = fixture.path();
        let remote = working.join("remote.git");
        let remote = remote.to_str().unwrap();
        run_git(working, &["init", "--bare", "--initial-branch=main", remote]).unwrap();
        run_git(working, &["init", "--initial-branch=main", "."]).unwrap();
        run_git(working, &["remote", "add", "origin", remote]).unwrap();
        commit(working, "Initial");
        run_git(working, &["push", "origin", "main"]).unwrap();
        run_git(working, &["switch", "-c", "feature"]).unwrap();
        commit(working, "Add feature");

        let preview = sync_preview(working, "push").unwrap();
        let plan = preview.publish.expect("publication is offered");
        assert_eq!((plan.remote.as_str(), plan.remotes.len()), ("origin", 1));
        assert!(preview.destination.is_none());
        assert_eq!(preview.commits.iter().map(|commit| commit.subject.as_str()).collect::<Vec<_>>(), ["Add feature"]);

        action(working, "publish", "origin").unwrap();
        let upstream = run_git(working, &["rev-parse", "--abbrev-ref", "feature@{upstream}"]).unwrap();
        assert_eq!(upstream.trim(), "origin/feature");
        let preview = sync_preview(working, "push").unwrap();
        assert!(preview.publish.is_none() && preview.commits.is_empty());
        let missing = action(working, "publish", "nowhere").unwrap_err();
        assert_eq!(crate::i18n::code_of(&missing).as_deref(), Some("remote_missing"));
        assert_eq!(crate::i18n::param_of(&missing, "name").as_deref(), Some("nowhere"));
    }

    #[test]
    fn nothing_is_offered_without_a_remote() {
        let fixture = tempfile::tempdir().unwrap();
        let working = fixture.path();
        run_git(working, &["init", "--initial-branch=main", "."]).unwrap();
        commit(working, "Initial");
        assert!(sync_preview(working, "push").unwrap().publish.is_none());
        assert!(action(working, "publish", "origin").is_err());
    }
}
