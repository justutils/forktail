use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, hash_map::DefaultHasher};
use std::hash::{Hash, Hasher};
use std::sync::{Arc, Mutex};
use std::{path::{Path, PathBuf}, process::Command};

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
    pub snapshot: String,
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
        Err(crate::i18n::message("filter_date_invalid").into())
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

// Keep only the most recent query. Small unfiltered blocks avoid retaining long histories.
const BLOCK_SIZE: usize = 500;
const CACHE_BYTES: usize = 24 * 1024 * 1024;

#[derive(PartialEq, Eq, Hash)]
struct GraphSnapshot {
    path: PathBuf,
    refs: String,
    shallow: Option<Vec<u8>>,
    head: Option<String>,
    upstream: Option<String>,
    branch: String,
    revs: Vec<String>,
    limits: Vec<String>,
    paths: Vec<String>,
}

impl GraphSnapshot {
    fn token(&self) -> String {
        let mut hash = DefaultHasher::new();
        self.hash(&mut hash);
        format!("{:016x}", hash.finish())
    }
}

struct CachedGraph {
    snapshot: GraphSnapshot,
    start: usize,
    lines: Arc<Vec<GraphLine>>,
}

static GRAPH_CACHE: Mutex<Option<CachedGraph>> = Mutex::new(None);

fn read_refs(path: &Path) -> Result<String, String> {
    run_git(
        path,
        &[
            "for-each-ref",
            "--format=%(objectname) %(refname) %(symref)",
        ],
    )
}

fn cached_lines(snapshot: &GraphSnapshot, start: usize) -> Option<Arc<Vec<GraphLine>>> {
    let cache = GRAPH_CACHE.lock().ok()?;
    let entry = cache.as_ref()?;
    (&entry.snapshot == snapshot && entry.start == start).then(|| entry.lines.clone())
}

fn remember_lines(snapshot: GraphSnapshot, start: usize, lines: Arc<Vec<GraphLine>>) {
    let estimated_bytes = lines
        .iter()
        .map(|line| {
            std::mem::size_of::<GraphLine>()
                + line.sha.len()
                + line.subject.len()
                + line.refs.len()
                + line.author.len()
                + line
                    .parents
                    .iter()
                    .map(|parent| std::mem::size_of::<String>() + parent.len())
                    .sum::<usize>()
        })
        .sum::<usize>();
    if estimated_bytes <= CACHE_BYTES
        && let Ok(mut cache) = GRAPH_CACHE.lock()
    {
        *cache = Some(CachedGraph {
            snapshot,
            start,
            lines,
        });
    }
}

/// Splits only the shown commits into incoming/outgoing, keeping working-tree state fresh.
fn unsynced(
    path: &Path,
    snapshot: &GraphSnapshot,
    lines: &[GraphLine],
) -> (Vec<String>, Vec<String>) {
    let (Some(head), Some(upstream)) = (&snapshot.head, &snapshot.upstream) else {
        return (Vec::new(), Vec::new());
    };
    if head == upstream || lines.is_empty() {
        return (Vec::new(), Vec::new());
    }
    let list = run_git(
        path,
        &["rev-list", "--left-right", &format!("{head}...{upstream}")],
    )
    .unwrap_or_default();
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

fn graph_branch(path: &Path) -> String {
    run_git(path, &["symbolic-ref", "--quiet", "--short", "HEAD"])
        .map(|name| name.trim().to_owned())
        .unwrap_or_else(|_| crate::i18n::message("head_detached").into())
}

fn graph_tip(path: &Path, reference: &str) -> Option<String> {
    run_git(path, &["rev-parse", "--verify", "--quiet", reference])
        .ok()
        .map(|sha| sha.trim().to_owned())
}

fn shallow_boundary(path: &Path) -> Option<Vec<u8>> {
    run_git(
        path,
        &[
            "rev-parse",
            "--path-format=absolute",
            "--git-path",
            "shallow",
        ],
    )
    .ok()
    .and_then(|filename| std::fs::read(filename.trim_end_matches(['\r', '\n'])).ok())
}

pub fn graph(path: &Path, offset: usize, filter: &GraphFilter) -> Result<GraphPage, String> {
    for _ in 0..2 {
        if let Some(page) = graph_once(path, offset, filter)? {
            return Ok(page);
        }
    }
    Err(crate::i18n::message("refs_changed_while_reading").into())
}

fn graph_once(
    path: &Path,
    offset: usize,
    filter: &GraphFilter,
) -> Result<Option<GraphPage>, String> {
    let refs = read_refs(path)?;
    let branch = graph_branch(path);
    let dirty = !run_git(
        path,
        &["--no-optional-locks", "status", "--porcelain", "-z"],
    )?
    .is_empty();
    let head = graph_tip(path, "HEAD");

    let mut revs: Vec<String> = Vec::new();
    if let Some(reference) = present(&filter.reference) {
        if reference.starts_with('-') {
            return Err(crate::i18n::message("reference_invalid").into());
        }
        let sha = run_git(
            path,
            &[
                "rev-parse",
                "--verify",
                "--quiet",
                "--end-of-options",
                &format!("{reference}^{{commit}}"),
            ],
        )
        .map_err(|_| crate::i18n::message("reference_not_found").param("reference", reference))?;
        revs.push(sha.trim().into());
    } else {
        revs.extend(
            [
                "--exclude=refs/stash",
                "--exclude=refs/forktail/recovery/*",
                "--exclude=refs/progressive-delivery/recovery/*",
                "--all",
            ]
            .map(String::from),
        );
        if let Some(head) = &head {
            revs.push(head.clone());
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
            return Ok(Some(GraphPage {
                lines: Vec::new(),
                branch,
                head,
                dirty,
                snapshot: String::new(),
                next: None,
                total: Some(0),
                incoming: Vec::new(),
                outgoing: Vec::new(),
            }));
        }
    }

    let snapshot = GraphSnapshot {
        path: path.to_owned(),
        refs,
        shallow: shallow_boundary(path),
        head: head.clone(),
        upstream: graph_tip(path, "@{upstream}"),
        branch: branch.clone(),
        revs,
        limits,
        paths,
    };
    let token = snapshot.token();
    let filtered = !snapshot.limits.is_empty() || !snapshot.paths.is_empty();
    let start = if filtered {
        0
    } else {
        (offset / BLOCK_SIZE) * BLOCK_SIZE
    };
    let cached = cached_lines(&snapshot, start);
    let cache_hit = cached.is_some();
    let lines = match cached {
        Some(lines) => lines,
        None if filtered => Arc::new(filtered_graph(path, &snapshot)?),
        None => {
            let skip = format!("--skip={start}");
            let max = format!("--max-count={}", BLOCK_SIZE + 1);
            let mut args = vec![
                "log",
                "--date-order",
                "--no-color",
                GRAPH_FORMAT,
                &skip,
                &max,
            ];
            args.extend(snapshot.revs.iter().map(String::as_str));
            Arc::new(parse_lines(&run_git(path, &args)?))
        }
    };
    let skip = offset - start;
    let page: Vec<_> = lines.iter().skip(skip).take(PAGE_SIZE).cloned().collect();
    let next = (lines.len().saturating_sub(skip) > PAGE_SIZE).then(|| offset + PAGE_SIZE);
    let (incoming, outgoing) = unsynced(path, &snapshot, &page);
    // A fetch or checkout can run between the ref snapshot and git log.
    // Retry rather than attaching the old snapshot token to a different graph.
    if !cache_hit {
        if read_refs(path)? != snapshot.refs
            || graph_tip(path, "HEAD") != snapshot.head
            || graph_branch(path) != snapshot.branch
            || shallow_boundary(path) != snapshot.shallow
        {
            return Ok(None);
        }
        remember_lines(snapshot, start, lines.clone());
    }
    Ok(Some(GraphPage {
        lines: page,
        branch,
        head,
        dirty,
        snapshot: token,
        next,
        total: filtered.then_some(lines.len()),
        incoming,
        outgoing,
    }))
}

fn filtered_graph(path: &Path, snapshot: &GraphSnapshot) -> Result<Vec<GraphLine>, String> {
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
    args.extend(snapshot.limits.iter().map(String::as_str));
    args.extend(snapshot.revs.iter().map(String::as_str));
    if !snapshot.paths.is_empty() {
        args.push("--");
        args.extend(snapshot.paths.iter().map(String::as_str));
    }
    let matches = parse_lines(&run_git(path, &args)?);
    if matches.is_empty() {
        return Ok(matches);
    }

    let mut args: Vec<&str> = vec!["rev-list", "--date-order", "--parents"];
    args.extend(snapshot.revs.iter().map(String::as_str));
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
    Ok(matches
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
        .collect())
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
        Err(crate::i18n::message("commit_id_invalid").into())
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
        return Err(crate::i18n::message("tag_name_invalid").into());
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
        .ok_or(crate::i18n::message("commit_parent_invalid").into())
}
