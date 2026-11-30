use progressive_delivery_desktop::merge::{self, MergeStatus, Operation};
use std::{fs, process::Command};

#[test]
fn cherry_pick_conflict_can_be_resolved_and_continued() {
    let fixture = tempfile::tempdir().unwrap();
    let path = fixture.path();
    let git = |args: &[&str]| {
        let output = Command::new("git")
            .current_dir(path)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout).unwrap()
    };
    git(&["init", "-qb", "main"]);
    git(&["config", "user.name", "Test"]);
    git(&["config", "user.email", "test@example.invalid"]);
    fs::write(path.join("file.txt"), "base\n").unwrap();
    git(&["add", "."]);
    git(&["commit", "-qm", "Base"]);
    git(&["switch", "-qc", "feature"]);
    fs::write(path.join("file.txt"), "feature\n").unwrap();
    git(&["commit", "-qam", "Feature"]);
    let sha = git(&["rev-parse", "HEAD"]);
    git(&["switch", "-q", "main"]);
    fs::write(path.join("file.txt"), "main\n").unwrap();
    git(&["commit", "-qam", "Main"]);
    assert!(merge::cherry_pick(path, sha.trim(), "feature").is_err());
    let result = merge::cherry_pick(path, sha.trim(), "main").unwrap();
    assert_eq!(result.operation, Some(Operation::CherryPick));
    assert_eq!(result.status, MergeStatus::Conflict);
    let file = "file.txt";
    let versions = merge::versions(path, file).unwrap();
    merge::resolve(path, file, versions.result.as_deref(), Some("resolved\n")).unwrap();
    assert_eq!(
        merge::finish(path, Some(Operation::CherryPick))
            .unwrap()
            .status,
        MergeStatus::Idle
    );
    assert_eq!(git(&["log", "-1", "--format=%s"]).trim(), "Feature");
    assert_eq!(fs::read_to_string(path.join(file)).unwrap(), "resolved\n");
    let applied = git(&["rev-parse", "HEAD"]);
    let reverted = merge::revert(path, applied.trim(), "main").unwrap();
    assert_eq!(reverted.status, MergeStatus::Idle);
    assert_eq!(fs::read_to_string(path.join(file)).unwrap(), "main\n");
    assert!(git(&["log", "-1", "--format=%s"]).starts_with("Revert"));
}

#[test]
fn cherry_pick_of_a_merge_requires_and_respects_the_selected_parent() {
    let fixture = tempfile::tempdir().unwrap();
    let path = fixture.path();
    let git = |args: &[&str]| {
        let output = Command::new("git")
            .current_dir(path)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    };
    git(&["init", "-qb", "main"]);
    git(&["config", "user.name", "Test"]);
    git(&["config", "user.email", "test@example.invalid"]);
    git(&["commit", "--allow-empty", "-qm", "Base"]);
    git(&["branch", "target"]);
    git(&["switch", "-qc", "feature"]);
    fs::write(path.join("feature"), "feature").unwrap();
    git(&["add", "feature"]);
    git(&["commit", "-qm", "Feature"]);
    git(&["switch", "-q", "main"]);
    fs::write(path.join("main"), "main").unwrap();
    git(&["add", "main"]);
    git(&["commit", "-qm", "Main"]);
    git(&["merge", "-q", "--no-edit", "feature"]);
    let sha = git(&["rev-parse", "HEAD"]);
    git(&["switch", "-q", "target"]);
    assert!(merge::cherry_pick(path, &sha, "target").is_err());
    assert!(merge::apply_commit(path, "cherry-pick", &sha, "target", Some(3)).is_err());
    merge::apply_commit(path, "cherry-pick", &sha, "target", Some(2)).unwrap();
    assert!(path.join("main").exists());
    assert!(!path.join("feature").exists());
}
