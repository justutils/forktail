use progressive_delivery_desktop::linked_worktrees::{add, init_submodules, list, remove};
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
    assert_eq!(trees[1].path, progressive_delivery_desktop::paths::canonical(&linked).unwrap());
    assert_eq!(trees[1].branch.as_deref(), Some("agent/example"));
    assert!(add(&project, &linked, "another").is_err());
    // The main worktree and unknown folders are refused; a linked one is removed.
    assert!(remove(&project, &trees[0].path).is_err());
    assert!(remove(&project, &base).is_err());
    remove(&project, &trees[1].path).unwrap();
    assert_eq!(list(&project).unwrap().len(), 1);
    fs::remove_dir_all(base).unwrap();
}

#[test]
fn a_new_worktree_starts_without_submodules_until_they_are_initialized() {
    let base = std::env::temp_dir().join(format!("pd-linked-sub-{}", std::process::id()));
    let library = base.join("library");
    let project = base.join("repo");
    let linked = base.join("linked");
    fs::create_dir_all(&library).unwrap();
    fs::create_dir_all(&project).unwrap();
    let git = |dir: &std::path::Path, args: &[&str]| {
        assert!(
            Command::new("git")
                .current_dir(dir)
                .args(["-c", "user.name=Test", "-c", "user.email=test@example.invalid"])
                .args(args)
                .status()
                .unwrap()
                .success(),
            "git {args:?}"
        );
    };
    git(&library, &["init", "-q", "-b", "main"]);
    git(&library, &["commit", "--allow-empty", "-qm", "Library"]);
    git(&project, &["init", "-q", "-b", "main"]);
    // Git only clones a local-path submodule when the file transport is allowed explicitly.
    // SAFETY: set before any git process of this test starts; no other test reads these variables.
    unsafe {
        std::env::set_var("GIT_CONFIG_COUNT", "1");
        std::env::set_var("GIT_CONFIG_KEY_0", "protocol.file.allow");
        std::env::set_var("GIT_CONFIG_VALUE_0", "always");
    }
    git(&project, &["submodule", "add", "-q", library.to_str().unwrap(), "lib"]);
    git(&project, &["commit", "-qm", "Add submodule"]);

    assert_eq!(list(&project).unwrap()[0].missing_submodules, 0);
    add(&project, &linked, "feature").unwrap();
    let trees = list(&project).unwrap();
    assert_eq!(trees[1].missing_submodules, 1);

    init_submodules(&trees[1].path).unwrap();
    assert_eq!(list(&project).unwrap()[1].missing_submodules, 0);
    // Nothing to do on a repository without submodules is not an error either.
    init_submodules(&project).unwrap();
    fs::remove_dir_all(base).unwrap();
}
