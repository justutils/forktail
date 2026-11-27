use progressive_delivery_desktop::stash;
use std::{fs, process::Command};

#[test]
fn previews_and_restores_stash_in_linked_worktree_without_dropping_it() {
    let fixture = tempfile::tempdir().unwrap();
    let repo = fixture.path().join("repo");
    let linked = fixture.path().join("linked");
    fs::create_dir(&repo).unwrap();
    let git = |args: &[&str]| {
        assert!(
            Command::new("git")
                .current_dir(&repo)
                .args(args)
                .status()
                .unwrap()
                .success()
        );
    };
    git(&["init", "-qb", "main"]);
    git(&["config", "user.name", "Test"]);
    git(&["config", "user.email", "test@example.invalid"]);
    fs::write(repo.join("local.txt"), "base\n").unwrap();
    git(&["add", "."]);
    git(&["commit", "-qm", "Base"]);
    git(&["worktree", "add", "-qb", "target", linked.to_str().unwrap()]);
    fs::write(repo.join("local.txt"), "modified\n").unwrap();
    fs::write(repo.join("new.txt"), "untracked\n").unwrap();
    stash::save(&repo, "Prova stash", true).unwrap();
    assert_eq!(
        fs::read_to_string(repo.join("local.txt")).unwrap(),
        "base\n"
    );
    assert!(!repo.join("new.txt").exists());
    let entries = stash::list(&linked).unwrap();
    assert_eq!(entries.len(), 1);
    let entry = &entries[0];
    assert!(entry.message.contains("Prova stash"));
    let patch = stash::preview(&linked, &entry.sha).unwrap();
    assert!(patch.contains("+modified"));
    assert!(patch.contains("+untracked"));
    stash::apply(&linked, &entry.sha).unwrap();
    assert_eq!(
        fs::read_to_string(linked.join("new.txt")).unwrap(),
        "untracked\n"
    );
    assert_eq!(stash::list(&linked).unwrap().len(), 1);
}
