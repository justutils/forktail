use progressive_delivery_desktop::minimal_sync;
use std::{fs, path::Path, process::Command};

fn git(path: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .current_dir(path)
        .args(args)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().into()
}

#[test]
fn selected_commit_preserves_unselected_staging_and_can_push_later() {
    let fixture = tempfile::tempdir().unwrap();
    let path = fixture.path();
    git(path, &["init", "-qb", "main"]);
    minimal_sync::save_identity(path, "Demo", "demo@example.invalid").unwrap();
    fs::write(path.join("base"), "base").unwrap();
    git(path, &["add", "base"]);
    git(path, &["commit", "-qm", "Base"]);
    fs::write(path.join("new file"), "selected").unwrap();
    fs::write(path.join("staged"), "keep staged").unwrap();
    git(path, &["add", "staged"]);
    let status = minimal_sync::summary(path).unwrap();
    assert!(!status.remote);
    assert_eq!(status.files.len(), 2);
    assert!(minimal_sync::pull(path).is_err());
    minimal_sync::push(path, &["new file".into()], "Selected").unwrap();
    assert_eq!(
        git(path, &["show", "--name-only", "--format=", "HEAD"]),
        "new file"
    );
    assert_eq!(git(path, &["diff", "--cached", "--name-only"]), "staged");
    assert_eq!(
        fs::read_to_string(path.join("staged")).unwrap(),
        "keep staged"
    );

    let remote = path.join("remote.git");
    let remote = remote.to_str().unwrap();
    git(path, &["init", "-q", "--bare", remote]);
    git(path, &["remote", "add", "origin", remote]);
    assert!(minimal_sync::summary(path).unwrap().outgoing);
    minimal_sync::push(path, &[], "").unwrap();
    assert_eq!(
        git(Path::new(remote), &["rev-parse", "refs/heads/main"]),
        git(path, &["rev-parse", "HEAD"])
    );
    assert_eq!(git(path, &["diff", "--cached", "--name-only"]), "staged");
}

#[test]
fn divergence_refuses_to_rewrite_the_branch_or_create_a_commit() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path();
    let remote = root.join("remote.git");
    let primary = root.join("primary");
    let peer = root.join("peer");
    git(
        root,
        &[
            "init",
            "-q",
            "--bare",
            "-b",
            "main",
            remote.to_str().unwrap(),
        ],
    );
    git(
        root,
        &[
            "clone",
            "-q",
            remote.to_str().unwrap(),
            primary.to_str().unwrap(),
        ],
    );
    minimal_sync::save_identity(&primary, "Demo", "demo@example.invalid").unwrap();
    fs::write(primary.join("base"), "base").unwrap();
    minimal_sync::push(&primary, &["base".into()], "Base").unwrap();
    git(
        root,
        &[
            "clone",
            "-q",
            remote.to_str().unwrap(),
            peer.to_str().unwrap(),
        ],
    );
    minimal_sync::save_identity(&peer, "Demo", "demo@example.invalid").unwrap();

    fs::write(primary.join("local"), "local").unwrap();
    git(&primary, &["add", "local"]);
    git(&primary, &["commit", "-qm", "Local"]);
    fs::write(peer.join("remote"), "remote").unwrap();
    minimal_sync::push(&peer, &["remote".into()], "Remote").unwrap();

    let head = git(&primary, &["rev-parse", "HEAD"]);
    fs::write(primary.join("draft"), "draft").unwrap();
    assert!(minimal_sync::pull(&primary).is_err());
    assert!(minimal_sync::push(&primary, &["draft".into()], "Draft").is_err());
    assert_eq!(git(&primary, &["rev-parse", "HEAD"]), head);
    assert_eq!(git(&primary, &["status", "--short"]), "?? draft");
}
