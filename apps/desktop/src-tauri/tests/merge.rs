use progressive_delivery_desktop::merge::{self, MergeStatus};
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

fn git_output(path: &Path, args: &[&str]) -> String {
    let output = Command::new("git").current_dir(path).args(args).output().unwrap();
    String::from_utf8(output.stdout).unwrap().trim().to_owned()
}

#[test]
fn rejects_stale_preview_and_resumes_an_existing_conflict() {
    let path = std::env::temp_dir().join(format!("pd-merge-{}", std::process::id()));
    fs::create_dir_all(&path).unwrap();
    git(&path, &["init", "-q", "-b", "main"]);
    git(&path, &["config", "user.name", "Test"]);
    git(&path, &["config", "user.email", "test@example.invalid"]);
    fs::write(path.join("conflict.txt"), "base\n").unwrap();
    git(&path, &["add", "."]);
    git(&path, &["commit", "-qm", "Base"]);
    git(&path, &["switch", "-qc", "change"]);
    fs::write(path.join("conflict.txt"), "source\n").unwrap();
    git(&path, &["commit", "-qam", "Source"]);
    git(&path, &["switch", "-q", "main"]);
    let preview = merge::preview(&path, "refs/heads/change").unwrap();
    fs::write(path.join("conflict.txt"), "target\n").unwrap();
    git(&path, &["commit", "-qam", "Target"]);
    assert!(merge::start(&path, &preview).is_err());

    let mut fresh = merge::preview(&path, "refs/heads/change").unwrap();
    assert_eq!(fresh.message, "Merge branch 'change'");
    assert!(!fresh.fast_forward);
    fresh.message = "Unisci change con la risoluzione manuale".into();
    let outcome = merge::start(&path, &fresh).unwrap();
    assert_eq!(outcome.status, MergeStatus::Conflict);
    assert!(outcome.output.contains("CONFLICT"));
    let state = merge::state(&path).unwrap();
    assert_eq!(state.status, MergeStatus::Conflict);
    let changes = progressive_delivery_desktop::worktree::changes(&path).unwrap();
    assert_eq!(changes.conflicted, ["conflict.txt"]);
    assert!(changes.unstaged.is_empty() && changes.staged.is_empty());
    let versions = merge::versions(&path, "conflict.txt").unwrap();
    assert_eq!(versions.current.as_deref(), Some("target\n"));
    assert_eq!(versions.incoming.as_deref(), Some("source\n"));
    fs::write(path.join("conflict.txt"), "external edit\n").unwrap();
    assert!(
        merge::resolve(
            &path,
            "conflict.txt",
            versions.result.as_deref(),
            Some("stale\n")
        )
        .is_err()
    );
    assert_eq!(
        fs::read_to_string(path.join("conflict.txt")).unwrap(),
        "external edit\n"
    );
    merge::resolve(
        &path,
        "conflict.txt",
        Some("external edit\n"),
        Some("resolved\n"),
    )
    .unwrap();
    let finished = merge::finish(&path, Some(merge::Operation::Merge)).unwrap();
    assert_eq!(finished.status, MergeStatus::Idle);
    assert_eq!(git_output(&path, &["log", "-1", "--format=%s"]), "Unisci change con la risoluzione manuale");
    assert!(!finished.output.is_empty());
    assert_eq!(
        fs::read_to_string(path.join("conflict.txt")).unwrap(),
        "resolved\n"
    );
    fs::remove_dir_all(path).unwrap();
}

#[test]
fn linked_worktree_merge_preserves_unrelated_changes() {
    let root = std::env::temp_dir().join(format!("pd-linked-merge-{}", std::process::id()));
    let repo = root.join("repo");
    let linked = root.join("linked");
    fs::create_dir_all(&repo).unwrap();
    git(&repo, &["init", "-q", "-b", "main"]);
    git(&repo, &["config", "user.name", "Test"]);
    git(&repo, &["config", "user.email", "test@example.invalid"]);
    fs::write(repo.join("incoming.txt"), "base\n").unwrap();
    fs::write(repo.join("local.txt"), "base\n").unwrap();
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-qm", "Base"]);
    git(
        &repo,
        &[
            "worktree",
            "add",
            "-qb",
            "destination",
            linked.to_str().unwrap(),
        ],
    );
    git(&repo, &["switch", "-qc", "source"]);
    fs::write(repo.join("incoming.txt"), "incoming\n").unwrap();
    git(&repo, &["commit", "-qam", "Source"]);

    fs::write(linked.join("notes.txt"), "untracked\n").unwrap();
    fs::write(linked.join("local.txt"), "unstaged\n").unwrap();
    let preview = merge::preview(&linked, "refs/heads/source").unwrap();
    assert_eq!(preview.target, "refs/heads/destination");
    assert!(preview.blockers.is_empty());
    assert_eq!(preview.warnings.len(), 1);
    git(&linked, &["add", "--", "local.txt"]);
    assert!(
        !merge::preview(&linked, "refs/heads/source")
            .unwrap()
            .blockers
            .is_empty()
    );
    git(&linked, &["restore", "--staged", "--", "local.txt"]);
    fs::write(linked.join("incoming.txt"), "overlap\n").unwrap();
    assert!(merge::start(&linked, &preview).is_err());
    assert_eq!(
        fs::read_to_string(linked.join("incoming.txt")).unwrap(),
        "overlap\n"
    );

    git(&linked, &["restore", "--", "incoming.txt"]);
    assert_eq!(
        merge::start(&linked, &preview).unwrap().status,
        MergeStatus::Idle
    );
    assert_eq!(
        fs::read_to_string(linked.join("incoming.txt")).unwrap(),
        "incoming\n"
    );
    assert_eq!(
        fs::read_to_string(linked.join("local.txt")).unwrap(),
        "unstaged\n"
    );
    assert_eq!(
        fs::read_to_string(linked.join("notes.txt")).unwrap(),
        "untracked\n"
    );
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn rebase_conflict_is_detected_and_can_be_aborted() {
    let fixture = tempfile::tempdir().unwrap();
    let path = fixture.path();
    git(path, &["init", "-qb", "main"]);
    git(path, &["config", "user.name", "Test"]);
    git(path, &["config", "user.email", "test@example.invalid"]);
    fs::write(path.join("file"), "base").unwrap();
    git(path, &["add", "."]);
    git(path, &["commit", "-qm", "Base"]);
    git(path, &["switch", "-qc", "feature"]);
    fs::write(path.join("file"), "feature").unwrap();
    git(path, &["commit", "-qam", "Feature"]);
    git(path, &["switch", "-q", "main"]);
    fs::write(path.join("file"), "main").unwrap();
    git(path, &["commit", "-qam", "Main"]);
    git(path, &["switch", "-q", "feature"]);
    let preview = merge::preview(path, "refs/heads/main").unwrap();
    let conflict = merge::rebase(path, &preview).unwrap();
    assert_eq!(conflict.operation, Some(merge::Operation::Rebase));
    assert_eq!(conflict.status, MergeStatus::Conflict);
    let result = merge::abort(path, Some(merge::Operation::Rebase)).unwrap();
    assert_eq!(result.status, MergeStatus::Idle);
    assert_eq!(fs::read_to_string(path.join("file")).unwrap(), "feature");
}

#[test]
fn configured_markers_must_be_removed_before_saving_crlf_resolution() {
    let fixture = tempfile::tempdir().unwrap();
    let path = fixture.path();
    git(path, &["init", "-qb", "main"]);
    git(path, &["config", "user.name", "Test"]);
    git(path, &["config", "user.email", "test@example.invalid"]);
    git(path, &["config", "core.autocrlf", "false"]);
    fs::write(
        path.join(".gitattributes"),
        "file conflict-marker-size=12\n",
    )
    .unwrap();
    fs::write(path.join("file"), b"stable\r\nbase\r\n").unwrap();
    git(path, &["add", "."]);
    git(path, &["commit", "-qm", "Base"]);
    git(path, &["switch", "-qc", "feature"]);
    fs::write(path.join("file"), b"stable\r\nfeature\r\n").unwrap();
    git(path, &["commit", "-qam", "Feature"]);
    git(path, &["switch", "-q", "main"]);
    fs::write(path.join("file"), b"stable\r\nmain\r\n").unwrap();
    git(path, &["commit", "-qam", "Main"]);

    let preview = merge::preview(path, "refs/heads/feature").unwrap();
    assert_eq!(
        merge::start(path, &preview).unwrap().status,
        MergeStatus::Conflict
    );
    let versions = merge::versions(path, "file").unwrap();
    assert_eq!(versions.marker_size, 12);
    assert_eq!(versions.current.as_deref(), Some("stable\r\nmain\r\n"));
    let original = versions.result.unwrap();
    assert!(original.contains("<<<<<<<<<<<< HEAD\r\n"));
    let error = merge::resolve(
        path,
        "file",
        Some(&original),
        Some("stable\r\n>>>>>>>>>>>> leftover\r\n"),
    )
    .err()
    .unwrap();
    assert_eq!(progressive_delivery_desktop::i18n::code_of(&error).as_deref(), Some("conflict_markers_remain"));
    assert_eq!(fs::read(path.join("file")).unwrap(), original.as_bytes());
    assert_eq!(merge::state(path).unwrap().status, MergeStatus::Conflict);

    let chosen = versions.incoming.unwrap();
    assert_eq!(
        merge::resolve(path, "file", Some(&original), Some(&chosen))
            .unwrap()
            .status,
        MergeStatus::Resolved
    );
    assert_eq!(fs::read(path.join("file")).unwrap(), chosen.as_bytes());
}

#[test]
fn continuing_rebase_returns_the_next_conflict() {
    let fixture = tempfile::tempdir().unwrap();
    let path = fixture.path();
    git(path, &["init", "-qb", "main"]);
    git(path, &["config", "user.name", "Test"]);
    git(path, &["config", "user.email", "test@example.invalid"]);
    for file in ["first", "second"] {
        fs::write(path.join(file), "base\n").unwrap();
    }
    git(path, &["add", "."]);
    git(path, &["commit", "-qm", "Base"]);
    git(path, &["switch", "-qc", "feature"]);
    fs::write(path.join("first"), "feature first\n").unwrap();
    git(path, &["commit", "-qam", "First feature commit"]);
    fs::write(path.join("second"), "feature second\n").unwrap();
    git(path, &["commit", "-qam", "Second feature commit"]);
    git(path, &["switch", "-q", "main"]);
    for file in ["first", "second"] {
        fs::write(path.join(file), "main\n").unwrap();
    }
    git(path, &["commit", "-qam", "Main"]);
    git(path, &["switch", "-q", "feature"]);

    let preview = merge::preview(path, "refs/heads/main").unwrap();
    let first = merge::rebase(path, &preview).unwrap();
    assert_eq!(first.files, ["first"]);
    let versions = merge::versions(path, "first").unwrap();
    merge::resolve(
        path,
        "first",
        versions.result.as_deref(),
        Some("first resolution\n"),
    )
    .unwrap();

    let second = merge::finish(path, Some(merge::Operation::Rebase)).unwrap();
    assert_eq!(second.operation, Some(merge::Operation::Rebase));
    assert_eq!(second.status, MergeStatus::Conflict);
    assert_eq!(second.files, ["second"]);
    assert!(second.output.contains("CONFLICT"));
    let versions = merge::versions(path, "second").unwrap();
    merge::resolve(
        path,
        "second",
        versions.result.as_deref(),
        Some("second resolution\n"),
    )
    .unwrap();
    assert_eq!(
        merge::finish(path, Some(merge::Operation::Rebase))
            .unwrap()
            .status,
        MergeStatus::Idle
    );
}
