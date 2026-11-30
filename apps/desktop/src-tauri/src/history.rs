use serde::Serialize;
use std::{path::Path, process::Command};

#[derive(Serialize)]
pub struct GraphLine {
    pub lanes: String,
    pub sha: Option<String>,
    pub subject: String,
    pub refs: String,
}

#[derive(Serialize)]
pub struct GraphPage {
    pub lines: Vec<GraphLine>,
    pub branch: String,
    pub dirty: bool,
    pub next: Option<usize>,
}

pub fn run_git(path: &Path, args: &[&str]) -> Result<String, String> {
    let result = git_output(path, args)?;
    if result.status.success() {
        Ok(String::from_utf8_lossy(&result.stdout).into_owned())
    } else {
        Err(combined_output(&result))
    }
}

pub fn git_output(path: &Path, args: &[&str]) -> Result<std::process::Output, String> {
    let mut command = Command::new("git");
    // Stash uses Git's own pathspecs internally when removing saved untracked files.
    if args.first() != Some(&"stash") {
        command.arg("--literal-pathspecs");
    }
    command
        .args(args)
        .current_dir(path)
        .env("LC_ALL", "C")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(std::process::Stdio::null())
        .output()
        .map_err(|error| error.to_string())
}

pub fn combined_output(result: &std::process::Output) -> String {
    [&result.stdout, &result.stderr]
        .into_iter()
        .map(|bytes| String::from_utf8_lossy(bytes))
        .filter(|text| !text.trim().is_empty())
        .map(|text| text.trim_end().to_owned())
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn run_git_write(path: &Path, args: &[&str]) -> Result<String, String> {
    let result = git_output(path, args)?;
    let output = combined_output(&result);
    if result.status.success() {
        Ok(output)
    } else if output.is_empty() {
        Err(result.status.to_string())
    } else {
        Err(output)
    }
}

pub fn graph(path: &Path, offset: usize) -> Result<GraphPage, String> {
    const PAGE_SIZE: usize = 100;
    let branch = run_git(path, &["symbolic-ref", "--quiet", "--short", "HEAD"])
        .map(|name| name.trim().to_owned())
        .unwrap_or_else(|_| "HEAD scollegato".into());
    let dirty = !run_git(path, &["status", "--porcelain", "-z"])?.is_empty();
    let skip = format!("--skip={offset}");
    let max = format!("--max-count={}", PAGE_SIZE + 1);
    let mut args = vec![
        "log",
        "--exclude=refs/stash",
        "--exclude=refs/progressive-delivery/recovery/*",
        "--all",
        "--graph",
        "--no-color",
        "--format=%x1f%H%x1f%D%x1f%s",
        &skip,
        &max,
    ];
    if run_git(path, &["rev-parse", "--verify", "HEAD"]).is_ok() {
        args.push("HEAD");
    }
    let output = run_git(path, &args)?;
    let mut lines = Vec::new();
    let mut count = 0;
    let mut next = None;
    for line in output.lines() {
        let mut parts = line.splitn(4, '\x1f');
        let lanes = parts.next().unwrap_or("").to_owned();
        let sha = parts.next().map(str::to_owned);
        if sha.is_some() {
            if count == PAGE_SIZE {
                next = Some(offset + count);
                break;
            }
            count += 1;
        }
        lines.push(GraphLine {
            lanes,
            sha,
            refs: parts.next().unwrap_or("").to_owned(),
            subject: parts.next().unwrap_or("").to_owned(),
        });
    }
    Ok(GraphPage {
        lines,
        branch,
        dirty,
        next,
    })
}

pub(crate) fn check_sha(sha: &str) -> Result<(), String> {
    if matches!(sha.len(), 40 | 64) && sha.bytes().all(|value| value.is_ascii_hexdigit()) {
        Ok(())
    } else {
        Err("Identificatore del commit non valido.".into())
    }
}

pub fn commit_files(path: &Path, sha: &str) -> Result<Vec<String>, String> {
    check_sha(sha)?;
    let output = run_git(
        path,
        &[
            "diff-tree",
            "--root",
            "--diff-merges=first-parent",
            "--no-commit-id",
            "--name-only",
            "-r",
            "-z",
            sha,
            "--",
        ],
    )?;
    Ok(output.split_terminator('\0').map(str::to_owned).collect())
}

pub fn patch(path: &Path, sha: &str, file: &str) -> Result<String, String> {
    check_sha(sha)?;
    run_git(
        path,
        &[
            "show",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--format=",
            "--diff-merges=first-parent",
            sha,
            "--",
            file,
        ],
    )
}

pub fn tags_at(path: &Path, sha: &str) -> Result<Vec<String>, String> {
    check_sha(sha)?;
    Ok(run_git(path, &["tag", "--points-at", sha])?
        .lines()
        .map(str::to_owned)
        .collect())
}

pub fn create_tag(path: &Path, sha: &str, name: &str, message: &str) -> Result<String, String> {
    check_sha(sha)?;
    if name.is_empty() || name.starts_with('-') {
        return Err("Nome del tag non valido.".into());
    }
    run_git(path, &["check-ref-format", &format!("refs/tags/{name}")])?;
    let mut args = vec!["tag"];
    if !message.trim().is_empty() {
        args.extend(["--annotate", "--message", message]);
    }
    args.extend(["--", name, sha]);
    run_git_write(path, &args)
}

pub fn parents(path: &Path, sha: &str) -> Result<Vec<String>, String> {
    check_sha(sha)?;
    Ok(run_git(path, &["show", "-s", "--format=%P", sha])?
        .split_whitespace()
        .map(str::to_owned)
        .collect())
}

pub fn parent(path: &Path, sha: &str, number: usize) -> Result<String, String> {
    number
        .checked_sub(1)
        .and_then(|index| parents(path, sha).ok()?.into_iter().nth(index))
        .ok_or("Genitore del commit non valido.".into())
}
