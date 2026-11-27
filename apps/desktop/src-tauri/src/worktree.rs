use crate::history::{run_git, run_git_write};
use serde::Serialize;
use std::{
    io::Write,
    path::Path,
    process::{Command, Stdio},
};

#[derive(Serialize)]
pub struct Changes {
    pub unstaged: Vec<String>,
    pub staged: Vec<String>,
    pub untracked: Vec<String>,
}

pub fn changes(path: &Path) -> Result<Changes, String> {
    fn names(path: &Path, args: &[&str]) -> Result<Vec<String>, String> {
        Ok(run_git(path, args)?
            .split_terminator('\0')
            .map(str::to_owned)
            .collect())
    }
    Ok(Changes {
        unstaged: names(path, &["diff", "--name-only", "-z"])?,
        staged: names(path, &["diff", "--cached", "--name-only", "-z"])?,
        untracked: names(path, &["ls-files", "--others", "--exclude-standard", "-z"])?,
    })
}

pub fn diff(path: &Path, file: &str, staged: bool) -> Result<String, String> {
    let mut args = vec!["diff", "--no-color", "--no-ext-diff", "--no-textconv"];
    if staged {
        args.push("--cached");
    }
    args.extend(["--", file]);
    run_git(path, &args)
}

pub fn stage_hunk(path: &Path, file: &str, expected: &str, hunk: usize) -> Result<(), String> {
    let live = diff(path, file, false)?;
    if live != expected {
        return Err("Il diff è cambiato. Riapri il file prima di aggiungere il blocco.".into());
    }
    let offsets = live
        .match_indices("\n@@ ")
        .map(|(offset, _)| offset + 1)
        .collect::<Vec<_>>();
    let start = *offsets.get(hunk).ok_or("Blocco non disponibile.")?;
    let end = offsets.get(hunk + 1).copied().unwrap_or(live.len());
    let patch = format!("{}{}", &live[..offsets[0]], &live[start..end]);
    let mut child = Command::new("git")
        .args(["apply", "--cached", "-"])
        .current_dir(path)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| error.to_string())?;
    let write_result = child
        .stdin
        .take()
        .ok_or("Input Git non disponibile.")?
        .write_all(patch.as_bytes());
    let output = child
        .wait_with_output()
        .map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_owned());
    }
    write_result.map_err(|error| error.to_string())
}

pub fn action(path: &Path, action: &str, value: &str) -> Result<String, String> {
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
        "create_branch" if !value.starts_with('-') => &["switch", "-c", value],
        "switch_branch"
            if crate::merge::branches(path)?
                .iter()
                .any(|name| name.strip_prefix("refs/heads/") == Some(value)) =>
        {
            &["switch", "--", value]
        }
        "fetch" => &["fetch"],
        "pull" => &["pull", "--ff-only"],
        "push" => &["push"],
        _ => return Err("Operazione Git non valida.".into()),
    };
    run_git_write(path, args)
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
        return Ok(format!(
            "{head}\nNessun riferimento remoto locale disponibile per l’anteprima."
        ));
    };
    let destination = destination.trim();
    let range = if action == "push" {
        format!("{tracking}..HEAD")
    } else {
        format!("HEAD..{tracking}")
    };
    let commits = run_git(path, &["log", "-n", "12", "--format=%h %s", &range]).unwrap_or_default();
    let commits = if commits.is_empty() {
        "Nessun commit da mostrare in base allo stato locale."
    } else {
        commits.trim()
    };
    Ok(format!(
        "{head}\n{destination}\n\n{commits}\n\nAnteprima basata sui riferimenti locali."
    ))
}
