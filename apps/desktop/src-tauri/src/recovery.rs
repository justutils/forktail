use crate::history::{check_sha, run_git, run_git_write};
use serde::Serialize;
use std::{
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

const PREFIX: &str = "refs/progressive-delivery/recovery/";

#[derive(Serialize)]
pub struct Checkpoint {
    pub reference: String,
    pub sha: String,
}

pub fn save(path: &Path, kind: &str, sha: &str) -> Result<(), String> {
    check_sha(sha)?;
    let time = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?;
    let reference = format!("{PREFIX}{}-{kind}", time.as_nanos());
    let missing = "0".repeat(sha.len());
    run_git_write(path, &["update-ref", &reference, sha, &missing])?;
    Ok(())
}

pub fn list(path: &Path) -> Result<Vec<Checkpoint>, String> {
    let result = run_git(
        path,
        &[
            "for-each-ref",
            "--sort=-refname",
            "--format=%(refname)%09%(objectname)",
            PREFIX,
        ],
    )?;
    Ok(result
        .lines()
        .filter_map(|line| line.split_once('\t'))
        .map(|(reference, sha)| Checkpoint {
            reference: reference.trim_start_matches(PREFIX).into(),
            sha: sha.into(),
        })
        .collect())
}

pub fn restore_branch(path: &Path, reference: &str, branch: &str) -> Result<String, String> {
    let entry = list(path)?
        .into_iter()
        .find(|entry| entry.reference == reference)
        .ok_or("Punto di recupero non disponibile.")?;
    if branch.is_empty() || branch.starts_with('-') {
        return Err("Nome del branch non valido.".into());
    }
    run_git(path, &["check-ref-format", &format!("refs/heads/{branch}")])?;
    run_git_write(path, &["branch", "--", branch, &entry.sha])
}

#[derive(Serialize)]
pub struct SquashPreview {
    pub branch: String,
    pub head: String,
    pub count: usize,
}

pub fn preview_squash(path: &Path, first: &str) -> Result<SquashPreview, String> {
    check_sha(first)?;
    let branch = run_git(path, &["symbolic-ref", "--quiet", "HEAD"])?
        .trim()
        .to_owned();
    let head = run_git(path, &["rev-parse", "--verify", "HEAD"])?
        .trim()
        .to_owned();
    let base = run_git(path, &["rev-parse", "--verify", &format!("{first}^")])
        .map_err(|_| "Lo squash del commit iniziale non è supportato.")?;
    let range = format!("{}..{head}", base.trim());
    let commits = run_git(path, &["rev-list", "--first-parent", &range])?;
    let count = commits.lines().count();
    if count < 2
        || commits.lines().last() != Some(first)
        || !run_git(path, &["rev-list", "--merges", &range])?.is_empty()
    {
        return Err(
            "Scegli il primo di almeno due commit consecutivi e senza merge fino a HEAD.".into(),
        );
    }
    for commit in commits.lines() {
        if !run_git(
            path,
            &[
                "for-each-ref",
                "--contains",
                commit,
                "--format=%(refname)",
                "refs/remotes",
                "refs/tags",
            ],
        )?
        .is_empty()
        {
            return Err(
                "Lo squash è disponibile per commit senza riferimenti remoti o tag locali.".into(),
            );
        }
    }
    Ok(SquashPreview {
        branch,
        head,
        count,
    })
}

pub fn squash(
    path: &Path,
    first: &str,
    expected_head: &str,
    expected_branch: &str,
    message: &str,
) -> Result<String, String> {
    let live = preview_squash(path, first)?;
    if live.head != expected_head || live.branch != expected_branch {
        return Err("Il branch è cambiato. Riapri l’anteprima.".into());
    }
    if message.trim().is_empty()
        || crate::merge::state(path)?.operation.is_some()
        || !run_git(path, &["status", "--porcelain", "--untracked-files=no"])?.is_empty()
    {
        return Err(
            "Completa le operazioni in corso, salva le modifiche e inserisci un messaggio.".into(),
        );
    }
    let base = run_git(path, &["rev-parse", "--verify", &format!("{first}^")])?;
    let tree = format!("{}^{{tree}}", live.head);
    let result = run_git(
        path,
        &[
            "commit-tree",
            &tree,
            "-p",
            base.trim(),
            "-m",
            message.trim(),
        ],
    )?;
    let created = result.trim();
    check_sha(created)?;
    save(path, "squash", &live.head)?;
    run_git_write(
        path,
        &[
            "update-ref",
            "-m",
            "Progressive Delivery: squash",
            &live.branch,
            created,
            &live.head,
        ],
    )?;
    Ok(format!("{} commit accorpati in {created}", live.count))
}
