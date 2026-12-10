use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::{path::Path, process::Command};

#[derive(Serialize, Clone)]
pub struct GraphLine {
    pub sha: String,
    pub parents: Vec<String>,
    pub subject: String,
    pub refs: String,
    pub author: String,
    pub date: i64,
}

#[derive(Serialize)]
pub struct GraphPage {
    pub lines: Vec<GraphLine>,
    pub branch: String,
    pub head: Option<String>,
    pub dirty: bool,
    pub next: Option<usize>,
    /// Number of matching commits when a filter is active.
    pub total: Option<usize>,
    /// Commits of this page that are on the current branch's upstream but not yet pulled.
    pub incoming: Vec<String>,
    /// Commits of this page that are on the current branch but not yet pushed.
    pub outgoing: Vec<String>,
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

const GRAPH_FORMAT: &str = "--format=%H%x1f%P%x1f%D%x1f%an%x1f%at%x1f%s%x1e";
const PAGE_SIZE: usize = 100;
/// Each commit hidden by a filter forwards at most this many visible ancestors.
const MAX_REWRITTEN_PARENTS: usize = 4;
/// File-name filters expand to at most this many matching paths.
const MAX_FILE_MATCHES: usize = 400;

#[derive(Deserialize, Default)]
pub struct GraphFilter {
    #[serde(default)]
    pub message: Option<String>,
    #[serde(default)]
    pub author: Option<String>,
    /// Case-insensitive substring of a tracked file path.
    #[serde(default)]
    pub file: Option<String>,
    /// A branch or tag; history then starts from it instead of every reference.
    #[serde(default)]
    pub reference: Option<String>,
    /// Inclusive start date, `YYYY-MM-DD`.
    #[serde(default)]
    pub since: Option<String>,
    /// Exclusive end date, `YYYY-MM-DD`.
    #[serde(default)]
    pub until: Option<String>,
}

fn present(value: &Option<String>) -> Option<&str> {
    value
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
}

fn check_date(value: &str) -> Result<(), String> {
    let bytes = value.as_bytes();
    let digits = [0, 1, 2, 3, 5, 6, 8, 9];
    if bytes.len() == 10
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && digits.iter().all(|&i| bytes[i].is_ascii_digit())
    {
        Ok(())
    } else {
        Err("Data del filtro non valida.".into())
    }
}

fn parse_lines(output: &str) -> Vec<GraphLine> {
    output
        .split('\x1e')
        .map(|record| record.trim_start_matches('\n'))
        .filter(|record| !record.is_empty())
        .map(|record| {
            let mut parts = record.splitn(6, '\x1f');
            let mut field = || parts.next().unwrap_or("").to_owned();
            let sha = field();
            let parents = field().split_whitespace().map(str::to_owned).collect();
            let refs = field();
            let author = field();
            let date = field().parse().unwrap_or(0);
            let subject = field();
            GraphLine {
                sha,
                parents,
                subject,
                refs,
                author,
                date,
            }
        })
        .collect()
}

/// Splits the page's commits that differ between HEAD and its upstream into
/// (incoming, outgoing). Both are empty without an upstream.
fn unsynced(path: &Path, lines: &[GraphLine]) -> (Vec<String>, Vec<String>) {
    let list = run_git(path, &["rev-list", "--left-right", "HEAD...@{upstream}"]).unwrap_or_default();
    let shown: HashSet<&str> = lines.iter().map(|line| line.sha.as_str()).collect();
    let side = |mark: char| -> Vec<String> {
        list.lines()
            .filter_map(|line| line.strip_prefix(mark))
            .filter(|sha| shown.contains(sha))
            .map(str::to_owned)
            .collect()
    };
    (side('>'), side('<'))
}

pub fn graph(path: &Path, offset: usize, filter: &GraphFilter) -> Result<GraphPage, String> {
    let branch = run_git(path, &["symbolic-ref", "--quiet", "--short", "HEAD"])
        .map(|name| name.trim().to_owned())
        .unwrap_or_else(|_| "HEAD scollegato".into());
    let dirty = !run_git(path, &["status", "--porcelain", "-z"])?.is_empty();
    let head = run_git(path, &["rev-parse", "--verify", "--quiet", "HEAD"])
        .ok()
        .map(|sha| sha.trim().to_owned());

    let mut revs: Vec<String> = Vec::new();
    if let Some(reference) = present(&filter.reference) {
        if reference.starts_with('-') {
            return Err("Riferimento non valido.".into());
        }
        run_git(
            path,
            &[
                "rev-parse",
                "--verify",
                "--quiet",
                "--end-of-options",
                &format!("{reference}^{{commit}}"),
            ],
        )
        .map_err(|_| format!("Riferimento «{reference}» non trovato."))?;
        revs.push(reference.to_owned());
    } else {
        revs.extend(
            [
                "--exclude=refs/stash",
                "--exclude=refs/progressive-delivery/recovery/*",
                "--all",
            ]
            .map(String::from),
        );
        if head.is_some() {
            revs.push("HEAD".into());
        }
    }

    let mut limits: Vec<String> = Vec::new();
    if let Some(message) = present(&filter.message) {
        limits.push(format!("--grep={message}"));
    }
    if let Some(author) = present(&filter.author) {
        limits.push(format!("--author={author}"));
    }
    if let Some(since) = present(&filter.since) {
        check_date(since)?;
        limits.push(format!("--since={since} 00:00"));
    }
    if let Some(until) = present(&filter.until) {
        check_date(until)?;
        limits.push(format!("--until={until} 00:00"));
    }
    let mut paths: Vec<String> = Vec::new();
    if let Some(needle) = present(&filter.file) {
        let needle = needle.to_lowercase();
        paths = run_git(path, &["ls-files", "-z"])?
            .split_terminator('\0')
            .filter(|file| file.to_lowercase().contains(&needle))
            .take(MAX_FILE_MATCHES)
            .map(str::to_owned)
            .collect();
        if paths.is_empty() {
            return Ok(GraphPage {
                lines: Vec::new(),
                branch,
                head,
                dirty,
                next: None,
                total: Some(0),
                incoming: Vec::new(),
                outgoing: Vec::new(),
            });
        }
    }

    if limits.is_empty() && paths.is_empty() {
        let skip = format!("--skip={offset}");
        let max = format!("--max-count={}", PAGE_SIZE + 1);
        let mut args: Vec<&str> = vec![
            "log",
            "--date-order",
            "--no-color",
            GRAPH_FORMAT,
            &skip,
            &max,
        ];
        args.extend(revs.iter().map(String::as_str));
        let mut lines = parse_lines(&run_git(path, &args)?);
        let next = (lines.len() > PAGE_SIZE).then(|| offset + PAGE_SIZE);
        lines.truncate(PAGE_SIZE);
        let (incoming, outgoing) = unsynced(path, &lines);
        return Ok(GraphPage {
            incoming,
            outgoing,
            lines,
            branch,
            head,
            dirty,
            next,
            total: None,
        });
    }

    // Filtered history: list every match, then reconnect each match to its
    // nearest visible ancestors so the graph keeps its shape.
    let mut args: Vec<&str> = vec![
        "log",
        "--date-order",
        "--no-color",
        "--fixed-strings",
        "--regexp-ignore-case",
        "--all-match",
        GRAPH_FORMAT,
    ];
    args.extend(limits.iter().map(String::as_str));
    args.extend(revs.iter().map(String::as_str));
    if !paths.is_empty() {
        args.push("--");
        args.extend(paths.iter().map(String::as_str));
    }
    let matches = parse_lines(&run_git(path, &args)?);
    let total = matches.len();
    let page: Vec<GraphLine> = matches
        .iter()
        .skip(offset)
        .take(PAGE_SIZE)
        .cloned()
        .collect();
    let next = (offset + PAGE_SIZE < total).then(|| offset + PAGE_SIZE);

    let mut args: Vec<&str> = vec!["rev-list", "--date-order", "--parents"];
    args.extend(revs.iter().map(String::as_str));
    let full = run_git(path, &args)?;
    let rows: Vec<Vec<&str>> = full
        .lines()
        .map(|line| line.split_whitespace().collect())
        .collect();
    let index: HashMap<&str, usize> = rows
        .iter()
        .enumerate()
        .filter_map(|(i, row)| row.first().map(|sha| (*sha, i)))
        .collect();
    let visible: HashSet<&str> = matches.iter().map(|line| line.sha.as_str()).collect();
    // Children come before parents in topological order, so walking backwards
    // resolves every parent before the commits that point to it.
    let mut nearest: Vec<Vec<usize>> = vec![Vec::new(); rows.len()];
    for i in (0..rows.len()).rev() {
        if visible.contains(rows[i][0]) {
            nearest[i] = vec![i];
            continue;
        }
        let mut found = Vec::new();
        for parent in &rows[i][1..] {
            if let Some(&p) = index.get(parent) {
                for &candidate in &nearest[p] {
                    if !found.contains(&candidate) && found.len() < MAX_REWRITTEN_PARENTS {
                        found.push(candidate);
                    }
                }
            }
        }
        nearest[i] = found;
    }
    let lines: Vec<GraphLine> = page
        .into_iter()
        .map(|mut line| {
            let mut parents: Vec<String> = Vec::new();
            if let Some(&i) = index.get(line.sha.as_str()) {
                for parent in &rows[i][1..] {
                    if let Some(&p) = index.get(parent) {
                        for &candidate in &nearest[p] {
                            let sha = rows[candidate][0];
                            if !parents.iter().any(|known| known == sha) {
                                parents.push(sha.to_owned());
                            }
                        }
                    }
                }
            }
            line.parents = parents;
            line
        })
        .collect();
    let (incoming, outgoing) = unsynced(path, &lines);
    Ok(GraphPage {
        incoming,
        outgoing,
        lines,
        branch,
        head,
        dirty,
        next,
        total: Some(total),
    })
}

pub fn authors(path: &Path) -> Result<Vec<String>, String> {
    let output = run_git(
        path,
        &["log", "--exclude=refs/stash", "--all", "--format=%an"],
    )?;
    let mut names: Vec<String> = output
        .lines()
        .map(str::to_owned)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    names.sort_by_key(|name| name.to_lowercase());
    Ok(names)
}

pub fn tracked_files(path: &Path) -> Result<Vec<String>, String> {
    Ok(run_git(path, &["ls-files", "-z"])?
        .split_terminator('\0')
        .map(str::to_owned)
        .collect())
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
