//! Interactive history editing: reorder, combine, drop and reword the
//! unpublished commits of the current branch through `git rebase -i`.

use crate::i18n::message;
use crate::history::{check_sha, run_git};
use crate::merge::{self, MergeState};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, fs, path::Path};

const MAX_COMMITS: usize = 300;

#[derive(Serialize)]
pub struct EditableCommit {
    pub sha: String,
    pub subject: String,
    pub message: String,
    pub author: String,
    pub date: i64,
}

#[derive(Serialize)]
pub struct EditPreview {
    /// Full reference of the branch being edited.
    pub branch: String,
    pub name: String,
    pub head: String,
    /// The commit below the edited range; it stays as it is.
    pub base: EditableCommit,
    /// Editable commits, newest first.
    pub commits: Vec<EditableCommit>,
    /// Tracked files have uncommitted changes, which block applying.
    pub dirty: bool,
}

#[derive(Deserialize)]
pub struct EditStep {
    pub sha: String,
    /// Commits folded into this one, applied after it in this order.
    #[serde(default)]
    pub combined: Vec<String>,
    /// Replacement message, when edited.
    #[serde(default)]
    pub message: Option<String>,
}

#[derive(Deserialize)]
pub struct EditPlan {
    pub branch: String,
    pub head: String,
    pub base: String,
    /// Resulting commits, oldest first. Original commits missing here are dropped.
    pub steps: Vec<EditStep>,
}

fn commits(path: &Path, revisions: &[&str]) -> Result<Vec<EditableCommit>, String> {
    let mut args = vec!["log", "--no-color", "--format=%H%x1f%an%x1f%at%x1f%B%x1e"];
    args.extend_from_slice(revisions);
    args.push("--");
    Ok(run_git(path, &args)?
        .split('\x1e')
        .map(|record| record.trim_start_matches('\n'))
        .filter(|record| !record.is_empty())
        .filter_map(|record| {
            let mut parts = record.splitn(4, '\x1f');
            let sha = parts.next()?.to_owned();
            let author = parts.next()?.to_owned();
            let date = parts.next()?.parse().unwrap_or(0);
            let message = parts.next()?.trim_end().to_owned();
            let subject = message.lines().next().unwrap_or("").to_owned();
            Some(EditableCommit { sha, subject, message, author, date })
        })
        .collect())
}

/// Lists the commits from `first` to HEAD that the editor may rewrite.
pub fn preview(path: &Path, first: &str) -> Result<EditPreview, String> {
    check_sha(first)?;
    if merge::state(path)?.operation.is_some() {
        return Err(message("git_operation_finish_first").into());
    }
    let branch = run_git(path, &["symbolic-ref", "--quiet", "HEAD"])
        .map_err(|_| message("history_edit_branch_needed"))?
        .trim()
        .to_owned();
    let name = branch.trim_start_matches("refs/heads/").to_owned();
    let head = run_git(path, &["rev-parse", "--verify", "HEAD"])?.trim().to_owned();
    if run_git(path, &["merge-base", "--is-ancestor", first, &head]).is_err() {
        return Err(message("history_edit_not_in_branch").param("name", &name).into());
    }
    let base = run_git(path, &["rev-parse", "--verify", "--quiet", &format!("{first}^")])
        .map_err(|_| message("history_edit_root_commit"))?
        .trim()
        .to_owned();
    let range = format!("{base}..{head}");
    if !run_git(path, &["rev-list", "--merges", &range, "--"])?.trim().is_empty() {
        return Err(message("history_edit_has_merges").into());
    }
    let published = run_git(path, &["for-each-ref", "--contains", first, "--format=%(refname:short)", "refs/remotes"])?;
    if let Some(remote) = published.lines().next() {
        return Err(message("history_edit_already_pushed").param("remote", remote).into());
    }
    let list = commits(path, &[&range])?;
    if list.len() > MAX_COMMITS {
        return Err(message("history_edit_too_many").param("max", MAX_COMMITS).into());
    }
    let base = commits(path, &["-1", &base])?.pop().ok_or(message("history_edit_base_missing"))?;
    let dirty = !run_git(path, &["status", "--porcelain", "--untracked-files=no"])?.is_empty();
    Ok(EditPreview { branch, name, head, base, commits: list, dirty })
}

fn quote(path: &Path) -> Result<String, String> {
    let text = path.to_str().ok_or(message("path_invalid"))?;
    if text.contains('\'') {
        return Err(message("history_edit_quote_in_path").into());
    }
    Ok(format!("'{text}'"))
}

/// Rewrites the branch according to `plan`. Returns the Git state, which is a
/// paused rebase when a step stops on a conflict.
pub fn apply(path: &Path, plan: &EditPlan) -> Result<MergeState, String> {
    check_sha(&plan.base)?;
    let original: Vec<String> = run_git(path, &["rev-list", "--reverse", &format!("{}..{}", plan.base, plan.head), "--"])?
        .lines()
        .map(str::to_owned)
        .collect();
    let first = original.first().ok_or(message("history_edit_nothing"))?;
    let live = preview(path, first)?;
    if live.head != plan.head || live.branch != plan.branch || live.base.sha != plan.base {
        return Err(message("history_edit_branch_changed").into());
    }
    if live.dirty {
        return Err(message("save_or_stash_local_changes").into());
    }
    let known: HashSet<&str> = original.iter().map(String::as_str).collect();
    let mut seen = HashSet::new();
    for sha in plan.steps.iter().flat_map(|step| std::iter::once(&step.sha).chain(&step.combined)) {
        if !known.contains(sha.as_str()) || !seen.insert(sha.as_str()) {
            return Err(message("history_edit_plan_invalid").into());
        }
    }
    if plan.steps.iter().any(|step| step.message.as_deref().is_some_and(|m| m.trim().is_empty())) {
        return Err(message("history_edit_message_empty").into());
    }
    let unchanged = plan.steps.len() == original.len()
        && plan.steps.iter().zip(&original).all(|(step, sha)| &step.sha == sha && step.combined.is_empty() && step.message.is_none());
    if unchanged {
        return Err(message("history_edit_no_changes").into());
    }

    let folder = run_git(path, &["rev-parse", "--path-format=absolute", "--git-path", "progressive-delivery-edit"])?;
    let folder = Path::new(folder.trim_end_matches('\n'));
    let _ = fs::remove_dir_all(folder);
    fs::create_dir_all(folder).map_err(|error| error.to_string())?;
    let mut todo = String::new();
    for (index, step) in plan.steps.iter().enumerate() {
        todo.push_str(&format!("pick {}\n", step.sha));
        for sha in &step.combined {
            todo.push_str(&format!("fixup {sha}\n"));
        }
        if let Some(message) = &step.message {
            let file = folder.join(format!("message-{index}.txt"));
            fs::write(&file, message.trim()).map_err(|error| error.to_string())?;
            todo.push_str(&format!(
                "exec git commit --amend --allow-empty --no-verify --cleanup=strip -F {}\n",
                quote(&file)?
            ));
        }
    }
    if plan.steps.is_empty() {
        todo.push_str("noop\n");
    }
    let todo_file = folder.join("todo");
    fs::write(&todo_file, todo).map_err(|error| error.to_string())?;
    let editor = format!("sequence.editor=cp {}", quote(&todo_file)?);

    crate::recovery::save(path, "edit", &live.head)?;
    merge::run_operation(
        path,
        &[
            "-c",
            &editor,
            "-c",
            "core.editor=true",
            "-c",
            "rebase.updateRefs=false",
            "rebase",
            "--interactive",
            "--no-autostash",
            "--no-autosquash",
            "--empty=keep",
            &plan.base,
        ],
    )
}
