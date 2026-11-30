use progressive_delivery_desktop::history::{create_tag, tags_at};
use std::process::Command;

#[test]
fn creates_annotated_tag_at_selected_commit_without_overwriting() {
    let repo = tempfile::tempdir().unwrap();
    let git = |args: &[&str]| {
        let out = Command::new("git")
            .current_dir(repo.path())
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout).unwrap().trim().to_owned()
    };
    git(&["init", "-q"]);
    git(&["config", "user.name", "Demo"]);
    git(&["config", "user.email", "demo@example.invalid"]);
    git(&["commit", "--allow-empty", "-qm", "First"]);
    let first = git(&["rev-parse", "HEAD"]);
    git(&["commit", "--allow-empty", "-qm", "Second"]);
    create_tag(repo.path(), &first, "v1.0.0", "Release").unwrap();
    assert_eq!(tags_at(repo.path(), &first).unwrap(), ["v1.0.0"]);
    assert_eq!(git(&["cat-file", "-t", "refs/tags/v1.0.0"]), "tag");
    assert!(create_tag(repo.path(), &git(&["rev-parse", "HEAD"]), "v1.0.0", "").is_err());
}
