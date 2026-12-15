use progressive_delivery_desktop::history::{GraphFilter, commit_files, graph, patch};
use std::{fs, path::Path, process::Command};

fn git(path: &Path, args: &[&str]) {
    assert!(
        Command::new("git")
            .current_dir(path)
            .args(args)
            .status()
            .unwrap()
            .success()
    );
}

#[test]
fn history_keeps_file_names_and_reads_the_selected_patch() {
    let path = std::env::temp_dir().join(format!("pd-history-{}", std::process::id()));
    fs::create_dir_all(&path).unwrap();
    git(&path, &["init", "-q", "-b", "main"]);
    fs::write(path.join("space [file].txt"), "test content\n").unwrap();
    git(&path, &["add", "."]);
    git(
        &path,
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "-qm",
            "First change",
        ],
    );
    fs::write(path.join("space [file].txt"), "local edit\n").unwrap();
    fs::write(path.join("untracked.txt"), "local file\n").unwrap();
    git(
        &path,
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "stash",
            "push",
            "--quiet",
            "--include-untracked",
        ],
    );
    let page = graph(&path, 0, &GraphFilter::default()).unwrap();
    assert_eq!(page.lines.len(), 1);
    assert!(page.lines[0].parents.is_empty());
    assert_eq!(page.head.as_deref(), Some(page.lines[0].sha.as_str()));
    let sha = &page.lines[0].sha;
    assert_eq!(commit_files(&path, sha).unwrap(), ["space [file].txt"]);
    assert!(
        patch(&path, sha, "space [file].txt")
            .unwrap()
            .contains("+test content")
    );
    assert!(patch(&path, "HEAD", "space [file].txt").is_err());
    fs::remove_dir_all(path).unwrap();
}

fn commit(path: &Path, file: &str, author: &str, message: &str) {
    fs::write(path.join(file), message).unwrap();
    git(path, &["add", "."]);
    let name = format!("user.name={author}");
    git(
        path,
        &[
            "-c",
            &name,
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "-qm",
            message,
        ],
    );
}

#[test]
fn filters_reconnect_matches_to_their_nearest_visible_ancestor() {
    let path = std::env::temp_dir().join(format!("pd-history-filter-{}", std::process::id()));
    let _ = fs::remove_dir_all(&path);
    fs::create_dir_all(&path).unwrap();
    git(&path, &["init", "-q", "-b", "main"]);
    commit(&path, "Tokeniser.swift", "Ada", "Add the tokeniser");
    commit(&path, "readme.md", "Grace", "Write the readme");
    commit(&path, "Tokeniser.swift", "Ada", "Expose the TOKENISER");

    let by_message = GraphFilter {
        message: Some("tokeniser".into()),
        ..Default::default()
    };
    let page = graph(&path, 0, &by_message).unwrap();
    assert_eq!(page.total, Some(2));
    let subjects: Vec<_> = page
        .lines
        .iter()
        .map(|line| line.subject.as_str())
        .collect();
    assert_eq!(subjects, ["Expose the TOKENISER", "Add the tokeniser"]);
    assert_eq!(page.lines[0].parents, [page.lines[1].sha.clone()]);
    assert!(page.lines[1].parents.is_empty());

    let by_file = GraphFilter {
        file: Some("tokenis".into()),
        ..Default::default()
    };
    assert_eq!(graph(&path, 0, &by_file).unwrap().total, Some(2));

    let combined = GraphFilter {
        author: Some("grace".into()),
        message: Some("tokeniser".into()),
        ..Default::default()
    };
    assert_eq!(graph(&path, 0, &combined).unwrap().total, Some(0));

    let missing = GraphFilter {
        file: Some("nothing-like-this".into()),
        ..Default::default()
    };
    assert_eq!(graph(&path, 0, &missing).unwrap().total, Some(0));

    let bad_date = GraphFilter {
        since: Some("2026-1-1".into()),
        ..Default::default()
    };
    assert!(graph(&path, 0, &bad_date).is_err());
    fs::remove_dir_all(path).unwrap();
}

#[test]
fn history_marks_commits_to_pull_and_to_push() {
    let base = std::env::temp_dir().join(format!("pd-history-sync-{}", std::process::id()));
    let project = base.join("repo");
    fs::create_dir_all(&project).unwrap();
    let record = |message: &str| {
        git(&project, &["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-qm", message]);
        let head = Command::new("git").current_dir(&project).args(["rev-parse", "HEAD"]).output().unwrap();
        String::from_utf8_lossy(&head.stdout).trim().to_owned()
    };
    git(&project, &["init", "-q", "-b", "main"]);
    record("Shared");
    let page = graph(&project, 0, &GraphFilter::default()).unwrap();
    assert!(page.incoming.is_empty() && page.outgoing.is_empty());

    git(&project, &["switch", "-qc", "upstream"]);
    let remote_only = record("Remote");
    git(&project, &["switch", "-q", "main"]);
    let local_only = record("Local");
    git(&project, &["branch", "-q", "--set-upstream-to=upstream"]);

    let page = graph(&project, 0, &GraphFilter::default()).unwrap();
    assert_eq!(page.incoming, [remote_only]);
    assert_eq!(page.outgoing, [local_only]);
    fs::remove_dir_all(base).unwrap();
}

#[test]
fn graph_snapshot_detects_ref_changes_but_keeps_live_worktree_status() {
    let path = tempfile::tempdir().unwrap();
    let path = path.path();
    git(path, &["init", "-q", "-b", "main"]);
    commit(path, "example.txt", "Ada", "Add example");
    let filter = GraphFilter { message: Some("example".into()), ..Default::default() };
    let first = graph(path, 0, &filter).unwrap();
    assert!(!first.dirty);

    fs::write(path.join("example.txt"), "local change").unwrap();
    let changed = graph(path, 0, &filter).unwrap();
    assert_eq!(changed.snapshot, first.snapshot);
    assert!(changed.dirty);

    git(path, &["branch", "new-reference"]);
    let relabelled = graph(path, 0, &filter).unwrap();
    assert_ne!(relabelled.snapshot, first.snapshot);
    assert!(relabelled.lines[0].refs.contains("new-reference"));
}
