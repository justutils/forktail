use progressive_delivery_desktop::linked_worktrees::{add, list};
use std::{fs, process::Command};

#[test]
fn creates_and_lists_worktree_with_spaces() {
    let base = std::env::temp_dir().join(format!("pd-linked-{}", std::process::id()));
    let project = base.join("repo");
    let linked = base.join("linked tree");
    fs::create_dir_all(&project).unwrap();
    for args in [
        vec!["init", "-q", "-b", "main"],
        vec![
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "--allow-empty",
            "-qm",
            "Base",
        ],
    ] {
        assert!(
            Command::new("git")
                .current_dir(&project)
                .args(args)
                .status()
                .unwrap()
                .success()
        );
    }
    assert_eq!(list(&project).unwrap().len(), 1);
    add(&project, &linked, "agent/example").unwrap();
    let trees = list(&project).unwrap();
    assert_eq!(trees.len(), 2);
    assert_eq!(trees[1].path, linked.canonicalize().unwrap());
    assert_eq!(trees[1].branch.as_deref(), Some("agent/example"));
    assert!(add(&project, &linked, "another").is_err());
    fs::remove_dir_all(base).unwrap();
}
