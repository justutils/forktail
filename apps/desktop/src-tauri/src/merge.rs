use crate::history::{combined_output, git_output, run_git, run_git_write};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Component, Path},
};

#[derive(Deserialize, Serialize)]
pub struct MergePreview {
    pub source: String,
    pub target: String,
    pub incoming: String,
    pub head: String,
    pub base: String,
    pub commits: Vec<IncomingCommit>,
    pub blockers: Vec<String>,
    pub warnings: Vec<String>,
    pub prediction: String,
    /// Suggested merge commit message; the client sends back the edited text.
    #[serde(default)]
    pub message: String,
    /// The merge only moves the branch forward, so no merge commit is created.
    #[serde(default)]
    pub fast_forward: bool,
}

/// Message in Git's own style: `Merge branch 'x' into main`, omitting the
/// destination for main and master as Git does.
fn suggested_message(source: &str, target: &str) -> String {
    let what = if let Some(name) = source.strip_prefix("refs/heads/") {
        format!("branch '{name}'")
    } else if let Some(name) = source.strip_prefix("refs/remotes/") {
        format!("remote-tracking branch '{name}'")
    } else {
        format!("commit '{}'", &source[..source.len().min(8)])
    };
    let target = target.trim_start_matches("refs/heads/");
    if matches!(target, "main" | "master") {
        format!("Merge {what}")
    } else {
        format!("Merge {what} into {target}")
    }
}

#[derive(Deserialize, Serialize)]
pub struct IncomingCommit {
    pub sha: String,
    pub subject: String,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum MergeStatus {
    Idle,
    Conflict,
    Resolved,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Operation {
    Merge,
    CherryPick,
    Revert,
    Rebase,
}

#[derive(Serialize)]
pub struct MergeState {
    pub status: MergeStatus,
    pub operation: Option<Operation>,
    pub files: Vec<String>,
    pub output: String,
}

#[derive(Serialize)]
pub struct Versions {
    pub current: Option<String>,
    pub incoming: Option<String>,
    pub result: Option<String>,
    pub marker_size: usize,
}

pub fn branches(path: &Path) -> Result<Vec<String>, String> {
    Ok(run_git(
        path,
        &[
            "for-each-ref",
            "--format=%(refname)",
            "refs/heads",
            "refs/remotes",
        ],
    )?
    .lines()
    .filter(|name| !name.ends_with("/HEAD"))
    .map(str::to_owned)
    .collect())
}

pub fn preview(path: &Path, source: &str) -> Result<MergePreview, String> {
    let is_commit = crate::history::check_sha(source).is_ok()
        && run_git(path, &["rev-parse", "--verify", "--quiet", &format!("{source}^{{commit}}")]).is_ok();
    if !is_commit && !branches(path)?.iter().any(|branch| branch == source) {
        return Err("Branch sorgente non disponibile.".into());
    }
    let target = run_git(path, &["symbolic-ref", "--quiet", "HEAD"])?
        .trim()
        .to_owned();
    let head = run_git(path, &["rev-parse", "--verify", "HEAD"])?
        .trim()
        .to_owned();
    let incoming = run_git(path, &["rev-parse", "--verify", source])?
        .trim()
        .to_owned();
    let base = run_git(path, &["merge-base", &head, &incoming])?
        .trim()
        .to_owned();
    let range = format!("{head}..{incoming}");
    let commits = run_git(path, &["log", "--format=%H%x09%s", &range])?
        .lines()
        .filter_map(|line| line.split_once('\t'))
        .map(|(sha, subject)| IncomingCommit {
            sha: sha.into(),
            subject: subject.into(),
        })
        .collect::<Vec<_>>();
    let mut blockers = Vec::new();
    if state(path)?.status != MergeStatus::Idle {
        blockers.push("C'è già un’operazione Git in corso.".into());
    }
    let mut warnings = Vec::new();
    if !run_git(path, &["diff", "--cached", "--name-only", "-z"])?.is_empty() {
        blockers.push("Ci sono modifiche nello staging. Fai un commit o rimuovile dallo staging prima di unire.".into());
    } else if !run_git(path, &["diff", "--name-only", "-z"])?.is_empty() {
        warnings.push(
            "Ci sono modifiche locali. Git interromperà il merge se rischia di sovrascriverle."
                .into(),
        );
    }
    if commits.is_empty() {
        blockers.push("Il branch di destinazione contiene già i commit.".into());
    }
    let fast_forward = base == head;
    let prediction = if fast_forward {
        "Fast-forward"
    } else {
        "Verrà eseguito un merge a tre vie"
    }
    .into();
    let message = suggested_message(source, &target);
    Ok(MergePreview {
        message,
        fast_forward,
        source: source.into(),
        target,
        incoming,
        head,
        base,
        commits,
        blockers,
        warnings,
        prediction,
    })
}

pub fn start(path: &Path, expected: &MergePreview) -> Result<MergeState, String> {
    let live = preview(path, &expected.source)?;
    if live.head != expected.head
        || live.target != expected.target
        || live.incoming != expected.incoming
    {
        return Err("Il repository è cambiato. Riapri il confronto prima di unire.".into());
    }
    if !live.blockers.is_empty() {
        return Err(live.blockers.join("\n"));
    }
    let message = expected.message.trim();
    let message = if message.is_empty() { live.message.as_str() } else { message };
    run_operation(path, &["merge", "--no-edit", "-m", message, "--", &live.incoming])
}

pub fn rebase(path: &Path, expected: &MergePreview) -> Result<MergeState, String> {
    let live = preview(path, &expected.source)?;
    if live.head != expected.head
        || live.target != expected.target
        || live.incoming != expected.incoming
    {
        return Err("Il repository è cambiato. Aggiorna il confronto prima di ribasare.".into());
    }
    if state(path)?.operation.is_some() {
        return Err("Completa prima l’operazione Git in corso.".into());
    }
    if !run_git(path, &["status", "--porcelain", "--untracked-files=no"])?.is_empty() {
        return Err("Salva le modifiche locali prima del rebase.".into());
    }
    crate::recovery::save(path, "rebase", &live.head)?;
    run_operation(
        path,
        &[
            "-c",
            "rebase.updateRefs=false",
            "rebase",
            "--no-autostash",
            "--rebase-merges",
            &live.incoming,
        ],
    )
}

pub fn cherry_pick(path: &Path, sha: &str, target: &str) -> Result<MergeState, String> {
    apply_commit(path, "cherry-pick", sha, target, None)
}

pub fn revert(path: &Path, sha: &str, target: &str) -> Result<MergeState, String> {
    apply_commit(path, "revert", sha, target, None)
}

pub fn apply_commit(
    path: &Path,
    command: &str,
    sha: &str,
    target: &str,
    mainline: Option<usize>,
) -> Result<MergeState, String> {
    crate::history::check_sha(sha)?;
    let branch = run_git(path, &["symbolic-ref", "--quiet", "--short", "HEAD"])
        .map_err(|_| "Seleziona un branch di destinazione prima di continuare.")?;
    if branch.trim() != target {
        return Err(
            "Il branch di destinazione è cambiato. Riapri il commit prima di applicarlo.".into(),
        );
    }
    if state(path)?.operation.is_some() {
        return Err(
            "Completa l’operazione Git in corso prima di applicare un altro commit.".into(),
        );
    }
    let parents = crate::history::parents(path, sha)?;
    if parents.len() > 1 {
        let number = mainline
            .filter(|number| (1..=parents.len()).contains(number))
            .ok_or("Scegli il genitore da usare come base per il commit di merge.")?;
        return run_operation(
            path,
            &[
                command,
                "--no-edit",
                "--mainline",
                &number.to_string(),
                "--",
                sha,
            ],
        );
    }
    if mainline.is_some() {
        return Err("Il commit selezionato non è un commit di merge.".into());
    }
    run_operation(path, &[command, "--no-edit", "--", sha])
}

pub(crate) fn run_operation(path: &Path, args: &[&str]) -> Result<MergeState, String> {
    let result = git_output(path, args)?;
    let mut current = state(path)?;
    current.output = combined_output(&result);
    if current.status == MergeStatus::Idle && !result.status.success() {
        return Err(if current.output.is_empty() {
            result.status.to_string()
        } else {
            current.output
        });
    }
    Ok(current)
}

pub fn state(path: &Path) -> Result<MergeState, String> {
    let rebase_active = ["rebase-merge", "rebase-apply"].iter().any(|name| {
        run_git(
            path,
            &["rev-parse", "--path-format=absolute", "--git-path", name],
        )
        .is_ok_and(|directory| {
            let directory = Path::new(directory.trim_end_matches('\n'));
            directory.is_dir() && (*name != "rebase-apply" || !directory.join("applying").exists())
        })
    });
    let operation = if rebase_active {
        Some(Operation::Rebase)
    } else if run_git(path, &["rev-parse", "--verify", "MERGE_HEAD"]).is_ok() {
        Some(Operation::Merge)
    } else if run_git(path, &["rev-parse", "--verify", "CHERRY_PICK_HEAD"]).is_ok() {
        Some(Operation::CherryPick)
    } else if run_git(path, &["rev-parse", "--verify", "REVERT_HEAD"]).is_ok() {
        Some(Operation::Revert)
    } else {
        None
    };
    if operation.is_none() {
        return Ok(MergeState {
            status: MergeStatus::Idle,
            operation,
            files: Vec::new(),
            output: String::new(),
        });
    }
    let output = run_git(path, &["diff", "--name-only", "--diff-filter=U", "-z"])?;
    let files: Vec<String> = output.split_terminator('\0').map(str::to_owned).collect();
    let status = if files.is_empty() {
        MergeStatus::Resolved
    } else {
        MergeStatus::Conflict
    };
    Ok(MergeState {
        status,
        operation,
        files,
        output: String::new(),
    })
}

fn checked_file(path: &Path, file: &str) -> Result<std::path::PathBuf, String> {
    if !state(path)?.files.iter().any(|name| name == file)
        || !Path::new(file)
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
    {
        return Err("Il file non è tra i conflitti dell’operazione attiva.".into());
    }
    let mut destination = path.to_path_buf();
    for part in Path::new(file).components() {
        destination.push(part.as_os_str());
        if fs::symlink_metadata(&destination).is_ok_and(|metadata| metadata.is_symlink()) {
            return Err("Risolvi il collegamento simbolico da terminale.".into());
        }
    }
    Ok(destination)
}

pub fn versions(path: &Path, file: &str) -> Result<Versions, String> {
    let destination = checked_file(path, file)?;
    let result = match fs::read_to_string(destination) {
        Ok(contents) if !contents.contains('\0') => Some(contents),
        Ok(_) => return Err("Risolvi il file binario da terminale.".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(error.to_string()),
    };
    let stages = run_git(path, &["ls-files", "--unmerged", "-z", "--", file])?;
    let read_stage = |stage: &str| -> Result<Option<String>, String> {
        let stage_exists = stages.split_terminator('\0').any(|entry| {
            entry
                .split_once('\t')
                .and_then(|(metadata, _)| metadata.rsplit_once(' '))
                .is_some_and(|(_, number)| number == stage)
        });
        if !stage_exists {
            return Ok(None);
        }
        let output = git_output(path, &["show", &format!(":{stage}:{file}")])?;
        if !output.status.success() {
            return Err(combined_output(&output));
        }
        let text = String::from_utf8(output.stdout)
            .map_err(|_| "Risolvi il file con codifica diversa da UTF-8 da terminale.")?;
        if text.contains('\0') {
            return Err("Risolvi il file binario da terminale.".into());
        }
        Ok(Some(text))
    };
    Ok(Versions {
        current: read_stage("2")?,
        incoming: read_stage("3")?,
        result,
        marker_size: marker_size(path, file)?,
    })
}

fn marker_size(path: &Path, file: &str) -> Result<usize, String> {
    let attributes = run_git(
        path,
        &["check-attr", "-z", "conflict-marker-size", "--", file],
    )?;
    let size = attributes
        .split('\0')
        .nth(2)
        .and_then(|value| value.parse::<i32>().ok())
        .filter(|&value| value > 0)
        .unwrap_or(7);
    Ok(size as usize)
}

fn has_conflict_markers(text: &str, size: usize) -> bool {
    text.lines().any(|line| {
        let bytes = line.as_bytes();
        let Some((&marker, _)) = bytes.split_first() else {
            return false;
        };
        matches!(marker, b'<' | b'|' | b'=' | b'>')
            && bytes
                .get(..size)
                .is_some_and(|run| run.iter().all(|&byte| byte == marker))
            && matches!(bytes.get(size), None | Some(b' '))
    })
}

pub fn resolve(
    path: &Path,
    file: &str,
    expected: Option<&str>,
    result: Option<&str>,
) -> Result<MergeState, String> {
    let destination = checked_file(path, file)?;
    let live = match fs::read_to_string(&destination) {
        Ok(text) => Some(text),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(error.to_string()),
    };
    if live.as_deref() != expected {
        return Err("Il file è cambiato. Riapri il conflitto prima di salvare.".into());
    }
    let output = if let Some(text) = result {
        if text.contains('\0') {
            return Err("Risolvi il file binario da terminale.".into());
        }
        if has_conflict_markers(text, marker_size(path, file)?) {
            return Err("Rimuovi i marcatori di conflitto prima di salvare.".into());
        }
        fs::write(destination, text).map_err(|error| error.to_string())?;
        run_git_write(path, &["add", "--", file])?
    } else {
        run_git_write(path, &["rm", "-f", "--", file])?
    };
    with_output(path, output)
}

fn with_output(path: &Path, output: String) -> Result<MergeState, String> {
    let mut current = state(path)?;
    current.output = output;
    Ok(current)
}

pub fn finish(path: &Path, expected: Option<Operation>) -> Result<MergeState, String> {
    let current = state(path)?;
    if current.status != MergeStatus::Resolved {
        return Err("Risolvi tutti i conflitti prima di continuare.".into());
    }
    if current.operation != expected {
        return Err("L’operazione Git è cambiata. Riapri il riepilogo.".into());
    }
    let args: &[&str] = match current.operation {
        Some(Operation::Merge) => &["commit", "--no-edit"],
        Some(Operation::CherryPick) => &["-c", "core.editor=true", "cherry-pick", "--continue"],
        Some(Operation::Revert) => &["-c", "core.editor=true", "revert", "--continue"],
        Some(Operation::Rebase) => &["-c", "core.editor=true", "rebase", "--continue"],
        None => return Err("Nessuna operazione in corso.".into()),
    };
    let result = git_output(path, args)?;
    let mut next = state(path)?;
    next.output = combined_output(&result);
    if result.status.success()
        || (next.status == MergeStatus::Conflict && next.operation == expected)
    {
        Ok(next)
    } else if next.output.is_empty() {
        Err(result.status.to_string())
    } else {
        Err(next.output)
    }
}

pub fn abort(path: &Path, expected: Option<Operation>) -> Result<MergeState, String> {
    let current = state(path)?;
    if current.operation != expected {
        return Err("L’operazione Git è cambiata. Riapri il riepilogo.".into());
    }
    let args: &[&str] = match current.operation {
        Some(Operation::Merge) => &["merge", "--abort"],
        Some(Operation::CherryPick) => &["cherry-pick", "--abort"],
        Some(Operation::Revert) => &["revert", "--abort"],
        Some(Operation::Rebase) => &["rebase", "--abort"],
        None => return Err("Nessuna operazione in corso.".into()),
    };
    with_output(path, run_git_write(path, args)?)
}
