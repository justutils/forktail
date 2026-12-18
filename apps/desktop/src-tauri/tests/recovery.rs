use forktail_lib::recovery;
use std::{fs, process::Command};

#[test]
fn squash_preserves_tree_and_can_recover_original_commit() {
    let repo = tempfile::tempdir().unwrap();
    let path = repo.path();
    let git = |args: &[&str]| {
        let result = Command::new("git")
            .current_dir(path)
            .args(args)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        String::from_utf8_lossy(&result.stdout).trim().to_owned()
    };
    git(&["init", "-qb", "main"]);
    git(&["config", "user.name", "Demo"]);
    git(&["config", "user.email", "demo@example.invalid"]);
    for value in ["base", "first", "second"] {
        fs::write(path.join("data.txt"), value).unwrap();
        git(&["add", "data.txt"]);
        git(&["commit", "-qm", value]);
    }
    let first = git(&["rev-parse", "HEAD^"]);
    let tree = git(&["rev-parse", "HEAD^{tree}"]);
    let preview = recovery::preview_squash(path, &first).unwrap();
    assert_eq!(preview.count, 2);
    git(&["tag", "published", &first]);
    assert!(recovery::preview_squash(path, &first).is_err());
    git(&["tag", "-d", "published"]);
    recovery::squash(path, &first, &preview.head, &preview.branch, "Combined").unwrap();
    assert_eq!(git(&["rev-parse", "HEAD^{tree}"]), tree);
    assert_eq!(git(&["rev-list", "--count", "HEAD"]), "2");
    assert!(git(&["status", "--porcelain"]).is_empty());
    let checkpoints = recovery::list(path).unwrap();
    recovery::restore_branch(path, &checkpoints[0].reference, "recovered").unwrap();
    assert_eq!(git(&["rev-parse", "recovered"]), preview.head);
}

#[test]
fn recovery_points_saved_before_the_rename_stay_listed_newest_first() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path();
    let git = |args: &[&str]| forktail_lib::history::run_git(path, args).unwrap();
    git(&["init", "--initial-branch=main", "."]);
    git(&["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "Initial"]);
    let sha = git(&["rev-parse", "HEAD"]).trim().to_owned();
    git(&["update-ref", "refs/progressive-delivery/recovery/100-squash", &sha]);
    git(&["update-ref", "refs/forktail/recovery/200-delete", &sha]);
    let names: Vec<String> = recovery::list(path).unwrap().into_iter().map(|entry| entry.reference).collect();
    assert_eq!(names, ["200-delete", "100-squash"]);
}
