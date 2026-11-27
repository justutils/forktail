use progressive_delivery_desktop::worktree::{self, action, changes, stage_hunk};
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
fn staging_one_hunk_leaves_the_other_in_the_worktree() {
    let path = std::env::temp_dir().join(format!("pd-worktree-{}", std::process::id()));
    fs::create_dir_all(&path).unwrap();
    git(&path, &["init", "-q"]);
    git(&path, &["config", "user.name", "Test"]);
    git(&path, &["config", "user.email", "test@example.invalid"]);
    let file = "name [with spaces].txt";
    let lines = (0..24)
        .map(|index| format!("row {index}\n"))
        .collect::<String>();
    fs::write(path.join(file), &lines).unwrap();
    action(&path, "stage", file).unwrap();
    action(&path, "commit", "Base").unwrap();
    fs::write(
        path.join(file),
        lines
            .replace("row 2\n", "first\n")
            .replace("row 21\n", "second\n"),
    )
    .unwrap();
    let diff = worktree::diff(&path, file, false).unwrap();
    assert!(stage_hunk(&path, file, "stale", 0).is_err());
    stage_hunk(&path, file, &diff, 0).unwrap();
    assert!(
        worktree::diff(&path, file, true)
            .unwrap()
            .contains("+first")
    );
    assert!(
        worktree::diff(&path, file, false)
            .unwrap()
            .contains("+second")
    );
    let status = changes(&path).unwrap();
    assert_eq!(status.unstaged, [file]);
    assert_eq!(status.staged, [file]);
    fs::remove_dir_all(path).unwrap();
}

#[test]
fn push_reports_remote_rejection() {
    let base = std::env::temp_dir().join(format!("pd-sync-{}", std::process::id()));
    let path = base.join("working");
    let remote = base.join("remote.git");
    fs::create_dir_all(&path).unwrap();
    fs::create_dir_all(&remote).unwrap();
    git(&path, &["init", "-q", "-b", "main"]);
    git(&remote, &["init", "-q", "--bare"]);
    git(&path, &["config", "user.name", "Test"]);
    git(&path, &["config", "user.email", "test@example.invalid"]);
    git(
        &path,
        &["remote", "add", "origin", remote.to_str().unwrap()],
    );
    git(&path, &["commit", "--allow-empty", "-qm", "Base"]);
    git(&path, &["push", "-u", "origin", "main"]);
    git(&path, &["commit", "--allow-empty", "-qm", "Local change"]);
    assert!(
        worktree::sync_summary(&path, "push")
            .unwrap()
            .contains("Local change")
    );
    git(&path, &["remote", "set-url", "origin", "./missing"]);
    assert!(action(&path, "push", "").is_err());
    fs::remove_dir_all(base).unwrap();
}
