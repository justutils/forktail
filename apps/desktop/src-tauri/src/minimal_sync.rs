use crate::history::{run_git, run_git_write};
use serde::Serialize;
use std::path::Path;

#[derive(Serialize)]
pub struct ChangedFile {
    pub path: String,
    pub status: &'static str,
}

#[derive(Serialize)]
pub struct Summary {
    pub files: Vec<ChangedFile>,
    pub remote: bool,
    pub outgoing: bool,
    pub identity: bool,
}

struct Destination {
    remote: String,
    reference: String,
    tracking: String,
}

fn destination(path: &Path) -> Result<Option<Destination>, String> {
    let branch = run_git(path, &["symbolic-ref", "--quiet", "--short", "HEAD"])
        .map_err(|_| "Seleziona un branch nella vista completa.")?;
    let branch = branch.trim();
    let configured = run_git(
        path,
        &["config", "--get", &format!("branch.{branch}.remote")],
    );
    let remotes = run_git(path, &["remote"])?;
    let remote = match configured.as_deref().map(str::trim) {
        Ok(".") => return Ok(None),
        Ok(remote) => remote.to_owned(),
        Err(_) if remotes.lines().any(|remote| remote == "origin") => "origin".into(),
        Err(_) if remotes.lines().count() == 1 => remotes.trim().into(),
        Err(_) if remotes.is_empty() => return Ok(None),
        _ => return Err("Configura il remoto del branch nella vista completa.".into()),
    };
    if !remotes.lines().any(|name| name == remote) {
        return Ok(None);
    }
    let reference = run_git(
        path,
        &["config", "--get", &format!("branch.{branch}.merge")],
    )
    .map(|value| value.trim().to_owned())
    .unwrap_or_else(|_| format!("refs/heads/{branch}"));
    let name = reference
        .strip_prefix("refs/heads/")
        .ok_or("Il riferimento remoto non è un branch.")?;
    let tracking = format!("refs/remotes/{remote}/{name}");
    Ok(Some(Destination {
        remote,
        reference,
        tracking,
    }))
}

fn files(path: &Path) -> Result<Vec<ChangedFile>, String> {
    let output = run_git(
        path,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--no-renames",
            "--untracked-files=all",
        ],
    )?;
    Ok(output
        .split_terminator('\0')
        .filter_map(|entry| {
            let status = entry.get(..2)?;
            let path = entry.get(3..)?.to_owned();
            let status = if status.contains('D') {
                "Eliminato"
            } else if status == "??" || status.contains('A') {
                "Nuovo"
            } else {
                "Modificato"
            };
            Some(ChangedFile { path, status })
        })
        .collect())
}

fn contains(path: &Path, ancestor: &str, tip: &str) -> bool {
    run_git(path, &["merge-base", "--is-ancestor", ancestor, tip]).is_ok()
}

fn exists(path: &Path, reference: &str) -> bool {
    run_git(path, &["rev-parse", "--verify", reference]).is_ok()
}

pub fn summary(path: &Path) -> Result<Summary, String> {
    let dest = destination(path)?;
    let outgoing = dest.as_ref().is_some_and(|dest| {
        exists(path, "HEAD")
            && (!exists(path, &dest.tracking) || !contains(path, "HEAD", &dest.tracking))
    });
    Ok(Summary {
        files: files(path)?,
        remote: dest.is_some(),
        outgoing,
        identity: run_git(path, &["var", "GIT_AUTHOR_IDENT"]).is_ok()
            && run_git(path, &["var", "GIT_COMMITTER_IDENT"]).is_ok(),
    })
}

fn idle(path: &Path) -> Result<(), String> {
    if crate::merge::state(path)?.operation.is_some()
        || !run_git(path, &["ls-files", "--unmerged", "-z"])?.is_empty()
    {
        return Err("Completa l’operazione o risolvi i conflitti nella vista completa.".into());
    }
    Ok(())
}

fn fetch(path: &Path, dest: &Destination) -> Result<(), String> {
    run_git_write(path, &["fetch", "--", &dest.remote]).map(|_| ())
}

pub fn pull(path: &Path) -> Result<(), String> {
    idle(path)?;
    if !files(path)?.is_empty() {
        return Err("Ci sono modifiche locali. Fai prima Push.".into());
    }
    let dest = destination(path)?.ok_or("Nessun remoto collegato.")?;
    fetch(path, &dest)?;
    if !exists(path, &dest.tracking) {
        return Err("Il branch remoto non esiste ancora. Fai prima Push.".into());
    }
    if exists(path, "HEAD") && !contains(path, "HEAD", &dest.tracking) {
        return Err("Il branch contiene commit locali. Fai prima Push.".into());
    }
    run_git_write(
        path,
        &["merge", "--ff-only", "--no-autostash", "--", &dest.tracking],
    )
    .map(|_| ())
}

pub fn save_identity(path: &Path, name: &str, email: &str) -> Result<(), String> {
    if name.trim().is_empty()
        || !email.contains('@')
        || name.contains(['\r', '\n'])
        || email.contains(['\r', '\n'])
    {
        return Err("Inserisci un nome e un indirizzo email validi.".into());
    }
    run_git_write(path, &["config", "--local", "user.name", name.trim()])?;
    run_git_write(path, &["config", "--local", "user.email", email.trim()])?;
    Ok(())
}

pub fn push(path: &Path, selected: &[String], message: &str) -> Result<String, String> {
    idle(path)?;
    let snapshot = summary(path)?;
    if selected
        .iter()
        .any(|name| !snapshot.files.iter().any(|entry| &entry.path == name))
    {
        return Err("I file sono cambiati. Riapri la finestra di Push.".into());
    }
    if !selected.is_empty() && (message.trim().is_empty() || !snapshot.identity) {
        return Err("Inserisci un messaggio e configura l’identità Git.".into());
    }
    let dest = destination(path)?;
    if let Some(dest) = &dest {
        fetch(path, dest)?;
        if exists(path, &dest.tracking) && !contains(path, &dest.tracking, "HEAD") {
            run_git_write(path, &["merge", "--ff-only", "--no-autostash", "--", &dest.tracking])
                .map_err(|error| format!("Non ho potuto integrare le modifiche del remoto. Apri la vista completa.\n{error}"))?;
        }
    }
    if !selected.is_empty() {
        commit_selected(path, selected, message.trim())?;
    }
    let Some(dest) = dest else {
        let status = if selected.is_empty() {
            "Nessuna modifica da inviare."
        } else {
            "Commit salvato su questo computer."
        };
        return Ok(status.into());
    };
    if selected.is_empty() && !snapshot.outgoing {
        return Ok("Nessuna modifica da inviare.".into());
    }
    let refspec = format!("HEAD:{}", dest.reference);
    run_git_write(
        path,
        &[
            "push",
            "--recurse-submodules=check",
            "--no-follow-tags",
            "--set-upstream",
            "--",
            &dest.remote,
            &refspec,
        ],
    )
    .map_err(|error| {
        let branch = dest.reference.strip_prefix("refs/heads/").unwrap_or(&dest.reference);
        let target = format!("{}/{}", dest.remote, branch);
        let reason = crate::worktree::explain_push_error(error, Some(&target));
        format!("Invio non riuscito. I commit locali sono ancora disponibili.\n{reason}")
    })?;
    Ok("Modifiche inviate.".into())
}

fn commit_selected(path: &Path, selected: &[String], message: &str) -> Result<(), String> {
    // Git's path-limited commit preserves the index entries for every other file.
    // Register newly created files just long enough for Git to recognize the explicit paths.
    let untracked = run_git(path, &["ls-files", "--others", "--exclude-standard", "-z"])?;
    let new = selected
        .iter()
        .filter(|file| {
            untracked
                .split_terminator('\0')
                .any(|entry| entry == file.as_str())
        })
        .map(String::as_str)
        .collect::<Vec<_>>();
    if !new.is_empty() {
        let mut add = vec!["add", "--intent-to-add", "--"];
        add.extend(new.iter().copied());
        run_git_write(path, &add)?;
    }
    let mut commit = vec!["commit", "--only", "-m", message, "--"];
    commit.extend(selected.iter().map(String::as_str));
    if let Err(error) = run_git_write(path, &commit) {
        if !new.is_empty() {
            let mut undo = vec!["rm", "--cached", "-f", "--"];
            undo.extend(new);
            if let Err(rollback) = run_git_write(path, &undo) {
                return Err(format!(
                    "{error}\nControlla lo staging nella vista completa: {rollback}"
                ));
            }
        }
        return Err(error);
    }
    Ok(())
}
