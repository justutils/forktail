use progressive_delivery_desktop::{submodules, worktree};
use std::{fs, path::Path, process::Command};

fn git(path: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .current_dir(path)
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap().trim().to_owned()
}

fn init(path: &Path) {
    fs::create_dir(path).unwrap();
    git(path, &["init", "-q", "-b", "main"]);
    git(path, &["config", "user.name", "Test"]);
    git(path, &["config", "user.email", "test@example.invalid"]);
}

#[test]
fn lists_aligns_and_stages_submodule_refs_with_local_changes_protected() {
    let fixture = tempfile::tempdir().unwrap();
    let source = fixture.path().join("source");
    init(&source);
    fs::write(source.join("file.txt"), "initial").unwrap();
    git(&source, &["add", "file.txt"]);
    git(&source, &["commit", "-qm", "Initial"]);
    let expected = git(&source, &["rev-parse", "HEAD"]);
    let parent = fixture.path().join("parent");
    init(&parent);
    let path = "deps/library [test]";
    git(
        &parent,
        &[
            "-c",
            "protocol.file.allow=always",
            "submodule",
            "add",
            source.to_str().unwrap(),
            path,
        ],
    );
    git(&parent, &["commit", "-qm", "Add library"]);
    let child = parent.join(path);
    let initial = submodules::list(&parent).unwrap().remove(0);
    assert_eq!(initial.expected.as_deref(), Some(expected.as_str()));
    assert_eq!(initial.current, initial.expected);
    assert!(!initial.dirty);
    assert!(submodules::action(&parent, "deps", "stage").is_err());

    fs::write(child.join("file.txt"), "dirty").unwrap();
    assert!(submodules::list(&parent).unwrap()[0].dirty);
    assert!(submodules::action(&parent, path, "align").is_err());
    git(&child, &["restore", "file.txt"]);
    git(&child, &["switch", "--detach"]);
    fs::write(child.join("file.txt"), "next").unwrap();
    git(&child, &["add", "file.txt"]);
    git(
        &child,
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "-qm",
            "Next",
        ],
    );
    let next = git(&child, &["rev-parse", "HEAD"]);
    assert!(submodules::action(&parent, path, "align").is_err());
    git(&child, &["branch", "feature"]);
    submodules::action(&parent, path, "align").unwrap();
    assert_eq!(git(&child, &["rev-parse", "HEAD"]), expected);

    git(&child, &["switch", "feature"]);
    submodules::action(&parent, path, "stage").unwrap();
    assert_eq!(
        submodules::list(&parent).unwrap()[0].expected.as_deref(),
        Some(next.as_str())
    );
    git(&parent, &["commit", "-qm", "Update library"]);

    let remote = fixture.path().join("remote.git");
    git(
        fixture.path(),
        &["init", "--bare", "-q", remote.to_str().unwrap()],
    );
    git(
        &parent,
        &["remote", "add", "origin", remote.to_str().unwrap()],
    );
    git(&parent, &["config", "push.autoSetupRemote", "true"]);
    let error = worktree::action(&parent, "push", "").unwrap_err();
    assert!(error.contains(path), "{error}");
    git(&child, &["push", "origin", "feature"]);
    worktree::action(&parent, "push", "").unwrap();

    git(&parent, &["submodule", "deinit", "-f", "--", path]);
    let empty = submodules::list(&parent).unwrap().remove(0);
    assert!(!empty.initialized);
    assert!(empty.current.is_none());
    submodules::action(&parent, path, "init").unwrap();
    let initialized = submodules::list(&parent).unwrap().remove(0);
    assert!(initialized.initialized);
    assert_eq!(initialized.current, initialized.expected);
}
