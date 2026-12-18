use progressive_delivery_desktop::{merge, recovery, refs};
use std::{fs, path::Path, process::Command};

fn git(path: &Path, args: &[&str]) -> String {
    let output = Command::new("git").current_dir(path).args(args).output().unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    String::from_utf8(output.stdout).unwrap().trim().to_owned()
}

fn commit(path: &Path, file: &str, text: &str) -> String {
    fs::write(path.join(file), text).unwrap();
    git(path, &["add", "."]);
    git(path, &["commit", "-qm", text]);
    git(path, &["rev-parse", "HEAD"])
}

#[test]
fn branch_tag_and_reset_actions_keep_work_recoverable() {
    let base = std::env::temp_dir().join(format!("pd-refs-{}", std::process::id()));
    let _ = fs::remove_dir_all(&base);
    let path = base.join("work");
    let remote = base.join("remote.git");
    fs::create_dir_all(&path).unwrap();
    fs::create_dir_all(&remote).unwrap();
    git(&remote, &["init", "-q", "--bare"]);
    git(&path, &["init", "-q", "-b", "main"]);
    git(&path, &["config", "user.name", "Test"]);
    git(&path, &["config", "user.email", "test@example.invalid"]);
    git(&path, &["remote", "add", "origin", remote.to_str().unwrap()]);
    let first = commit(&path, "a.txt", "one");
    git(&path, &["push", "-q", "origin", "main:feature"]);
    git(&path, &["fetch", "-q", "origin"]);
    let second = commit(&path, "a.txt", "two");

    // Rename and safe delete of a local branch.
    git(&path, &["branch", "topic", &first]);
    refs::rename_branch(&path, "topic", "renamed").unwrap();
    assert!(refs::rename_branch(&path, "renamed", "main").is_err());
    assert!(refs::rename_branch(&path, "renamed", "bad..name").is_err());
    refs::delete_branch(&path, "renamed", false, None).unwrap();
    git(&path, &["switch", "-q", "-c", "unmerged"]);
    let lost = commit(&path, "b.txt", "unmerged work");
    assert_eq!(progressive_delivery_desktop::i18n::code_of(&refs::delete_branch(&path, "unmerged", true, None).unwrap_err()).as_deref(), Some("branch_delete_current"));
    git(&path, &["switch", "-q", "main"]);
    let info = refs::branch_info(&path, "unmerged").unwrap();
    assert_eq!((info.unique_commits, info.current), (1, false));
    assert!(info.remote.is_none());
    assert!(refs::delete_branch(&path, "unmerged", false, None).is_err(), "unmerged branches need force");
    let missing = refs::RemoteBranch { name: "origin/unmerged".into(), sha: lost.clone() };
    assert!(refs::delete_branch(&path, "unmerged", false, Some(&missing)).is_err(), "no remote to delete");
    refs::delete_branch(&path, "unmerged", true, None).unwrap();
    assert!(recovery::list(&path).unwrap().iter().any(|entry| entry.sha == lost), "the tip stays in Recovery");

    // Local and remote deletion together.
    git(&path, &["push", "-q", "origin", "main:shared"]);
    git(&path, &["fetch", "-q", "origin"]);
    git(&path, &["branch", "shared", "origin/shared"]);
    let confirmed = refs::branch_info(&path, "shared").unwrap().remote.unwrap();
    assert_eq!((&*confirmed.name, &*confirmed.sha), ("origin/shared", &*second));
    let result = refs::delete_branch(&path, "shared", false, Some(&confirmed)).unwrap();
    assert_eq!(result.status, "completed");
    git(&path, &["fetch", "-q", "--prune", "origin"]);
    assert!(Command::new("git").current_dir(&remote).args(["rev-parse", "--verify", "-q", "refs/heads/shared"]).status().unwrap().code() != Some(0));

    // Tags.
    git(&path, &["tag", "v1", &first]);
    refs::delete_tag(&path, "v1").unwrap();
    assert!(refs::delete_tag(&path, "v1").is_err());

    // Merge previews accept a commit as source.
    assert_eq!(merge::preview(&path, &second).unwrap().incoming, second);

    // Reset keeps the changes in the files and a recovery point.
    refs::reset_branch(&path, &first, "mixed").unwrap();
    assert_eq!(git(&path, &["rev-parse", "HEAD"]), first);
    assert_eq!(fs::read_to_string(path.join("a.txt")).unwrap(), "two");
    assert!(recovery::list(&path).unwrap().iter().any(|entry| entry.sha == second));
    assert!(refs::reset_branch(&path, &first, "hard").is_err());
    git(&path, &["checkout", "-q", "--", "a.txt"]);

    // Checkout of a remote branch and of a commit.
    refs::checkout_remote(&path, "origin/feature").unwrap();
    assert_eq!(git(&path, &["symbolic-ref", "--short", "HEAD"]), "feature");
    assert!(refs::checkout_remote(&path, "origin/feature").is_err());
    refs::checkout_detached(&path, &first).unwrap();
    assert!(Command::new("git").current_dir(&path).args(["symbolic-ref", "-q", "HEAD"]).status().unwrap().code() != Some(0));
    fs::remove_dir_all(base).unwrap();
}

#[test]
fn remote_deletion_honors_confirmed_tip_and_reports_partial_result() {
    let fixture = tempfile::tempdir().unwrap();
    let repo = fixture.path().join("work");
    let remote = fixture.path().join("remote.git");
    fs::create_dir(&repo).unwrap();
    fs::create_dir(&remote).unwrap();
    git(&remote, &["init", "-q", "--bare"]);
    git(&repo, &["init", "-q", "-b", "main"]);
    git(&repo, &["config", "user.name", "Test"]);
    git(&repo, &["config", "user.email", "test@example.invalid"]);
    git(&repo, &["remote", "add", "origin", remote.to_str().unwrap()]);
    let initial = commit(&repo, "notes.txt", "Initial");
    git(&repo, &["push", "-q", "origin", "main:shared"]);
    git(&repo, &["branch", "shared", "origin/shared"]);
    let confirmed = refs::branch_info(&repo, "shared").unwrap().remote.unwrap();
    assert_eq!(confirmed.sha, initial);

    let peer = fixture.path().join("peer");
    git(fixture.path(), &["clone", "-q", "--branch", "shared", remote.to_str().unwrap(), "peer"]);
    git(&peer, &["config", "user.name", "Peer"]);
    git(&peer, &["config", "user.email", "peer@example.invalid"]);
    let advanced = commit(&peer, "notes.txt", "Advanced");
    git(&peer, &["push", "-q", "origin", "shared"]);
    assert_eq!(git(&repo, &["rev-parse", "refs/remotes/origin/shared"]), initial);
    let stale = refs::delete_remote_branch(&repo, &confirmed.name, &confirmed.sha).unwrap_err();
    assert_eq!(progressive_delivery_desktop::i18n::code_of(&stale).as_deref(), Some("remote_branch_changed_fetch"));
    assert!(stale.contains("stale info"));
    assert_eq!(git(&remote, &["rev-parse", "refs/heads/shared"]), advanced);

    let result = refs::delete_branch(&repo, "shared", false, Some(&confirmed)).unwrap();
    assert_eq!(result.status, "partial");
    assert_eq!(progressive_delivery_desktop::i18n::code_of(&result.output).as_deref(), Some("branch_delete_partial"));
    assert_eq!(progressive_delivery_desktop::i18n::param_of(&result.output, "name").as_deref(), Some("shared"));
    assert_eq!(progressive_delivery_desktop::i18n::param_of(&result.output, "remote").as_deref(), Some("origin/shared"));
    assert!(refs::branch_info(&repo, "shared").is_err());
    assert_eq!(git(&remote, &["rev-parse", "refs/heads/shared"]), advanced);

    git(&repo, &["fetch", "-q", "origin"]);
    assert_eq!(progressive_delivery_desktop::i18n::code_of(&refs::delete_remote_branch(&repo, &confirmed.name, &confirmed.sha).unwrap_err()).as_deref(), Some("remote_branch_deletion_changed"));
    refs::delete_remote_branch(&repo, &confirmed.name, &advanced).unwrap();
    assert!(git(&remote, &["for-each-ref", "refs/heads/shared"]).is_empty());
    assert!(recovery::list(&repo).unwrap().iter().any(|entry| entry.sha == advanced));
}
