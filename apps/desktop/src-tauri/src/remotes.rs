//! Remotes of one repository: list, add, edit, remove and the one the current branch follows.
use crate::i18n::message;
use crate::history::{run_git, run_git_write};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Serialize, Debug, PartialEq)]
pub struct Remote {
    pub name: String,
    pub url: String,
    /// Only when pushes go somewhere else.
    pub push_url: Option<String>,
}

#[derive(Serialize)]
pub struct Remotes {
    pub remotes: Vec<Remote>,
    /// Current branch; `None` with a detached HEAD.
    pub branch: Option<String>,
    /// Remote the current branch follows.
    pub upstream: Option<String>,
}

/// Fields of the add and edit forms.
#[derive(Deserialize, Default)]
pub struct RemoteFields {
    pub name: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub push_url: String,
}

pub(crate) fn config(path: &Path, key: &str) -> Option<String> {
    run_git(path, &["config", "--get", key])
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

pub(crate) fn names(path: &Path) -> Result<Vec<String>, String> {
    Ok(run_git(path, &["remote"])?.lines().map(str::to_owned).collect())
}

fn current_branch(path: &Path) -> Option<String> {
    run_git(path, &["symbolic-ref", "--quiet", "--short", "HEAD"])
        .ok()
        .map(|name| name.trim().to_owned())
}

pub fn list(path: &Path) -> Result<Remotes, String> {
    let remotes = names(path)?
        .into_iter()
        .map(|name| Remote {
            // The configured value, not the one rewritten by `url.*.insteadOf`.
            url: config(path, &format!("remote.{name}.url")).unwrap_or_default(),
            push_url: config(path, &format!("remote.{name}.pushurl")),
            name,
        })
        .collect();
    let branch = current_branch(path);
    let upstream = branch
        .as_ref()
        .and_then(|branch| config(path, &format!("branch.{branch}.remote")));
    Ok(Remotes { remotes, branch, upstream })
}

fn existing(path: &Path, name: &str) -> Result<(), String> {
    if names(path)?.iter().any(|known| known == name) {
        Ok(())
    } else {
        Err(message("remote_missing").param("name", name).into())
    }
}

fn check_name(path: &Path, name: &str) -> Result<(), String> {
    let valid = !name.starts_with('-')
        && run_git(path, &["check-ref-format", &format!("refs/remotes/{name}/head")]).is_ok();
    if valid { Ok(()) } else { Err(message("remote_name_invalid").into()) }
}

fn check_url(url: &str) -> Result<(), String> {
    if url.is_empty() || url.starts_with('-') || url.contains(['\n', '\r']) {
        Err(message("remote_url_invalid").into())
    } else {
        Ok(())
    }
}

pub fn add(path: &Path, fields: &RemoteFields) -> Result<String, String> {
    let (name, url) = (fields.name.trim(), fields.url.trim());
    check_name(path, name)?;
    check_url(url)?;
    if names(path)?.iter().any(|known| known == name) {
        return Err(message("remote_exists").param("name", name).into());
    }
    run_git_write(path, &["remote", "add", name, url])
}

/// Applies the edit form to the remote called `current`: new name, URL and push URL.
pub fn update(path: &Path, current: &str, fields: &RemoteFields) -> Result<String, String> {
    let (name, url, push_url) = (fields.name.trim(), fields.url.trim(), fields.push_url.trim());
    existing(path, current)?;
    check_url(url)?;
    if !push_url.is_empty() {
        check_url(push_url)?;
    }
    if name != current {
        check_name(path, name)?;
        run_git_write(path, &["remote", "rename", current, name])?;
    }
    run_git_write(path, &["remote", "set-url", name, url])?;
    let key = format!("remote.{name}.pushurl");
    if !push_url.is_empty() && push_url != url {
        run_git_write(path, &["config", "--replace-all", &key, push_url])?;
    } else if config(path, &key).is_some() {
        run_git_write(path, &["config", "--unset-all", &key])?;
    }
    Ok(String::new())
}

/// Forgets the remote and its tracking branches. Nothing changes on the server.
pub fn remove(path: &Path, name: &str) -> Result<String, String> {
    existing(path, name)?;
    run_git_write(path, &["remote", "remove", name])
}

pub fn fetch(path: &Path, name: &str) -> Result<String, String> {
    existing(path, name)?;
    run_git_write(path, &["fetch", name])
}

/// Makes the current branch follow `name`, keeping the branch name it already follows.
pub fn set_upstream(path: &Path, name: &str) -> Result<String, String> {
    existing(path, name)?;
    let branch = current_branch(path).ok_or(message("branch_detached_switch"))?;
    let followed = config(path, &format!("branch.{branch}.merge"))
        .and_then(|merge| merge.strip_prefix("refs/heads/").map(str::to_owned))
        .unwrap_or_else(|| branch.clone());
    let target = format!("{name}/{followed}");
    run_git(path, &["rev-parse", "--verify", "--quiet", &format!("refs/remotes/{target}")])
        .map_err(|_| message("remote_branch_not_on_remote").param("name", name).param("followed", &followed))?;
    run_git_write(path, &["branch", &format!("--set-upstream-to={target}")])
}
