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
    refs::delete_branch(&path, "renamed", false, false).unwrap();
    git(&path, &["switch", "-q", "-c", "unmerged"]);
    let lost = commit(&path, "b.txt", "unmerged work");
    assert!(refs::delete_branch(&path, "unmerged", true, false).unwrap_err().contains("corrente"));
    git(&path, &["switch", "-q", "main"]);
    let info = refs::branch_info(&path, "unmerged").unwrap();
    assert_eq!((info.unique_commits, info.current, info.remote), (1, false, None));
    assert!(refs::delete_branch(&path, "unmerged", false, false).is_err(), "unmerged branches need force");
    assert!(refs::delete_branch(&path, "unmerged", false, true).is_err(), "no remote to delete");
    refs::delete_branch(&path, "unmerged", true, false).unwrap();
    assert!(recovery::list(&path).unwrap().iter().any(|entry| entry.sha == lost), "the tip stays in Recovery");

    // Local and remote deletion together.
    git(&path, &["push", "-q", "origin", "main:shared"]);
    git(&path, &["fetch", "-q", "origin"]);
    git(&path, &["branch", "shared", "origin/shared"]);
    assert_eq!(refs::branch_info(&path, "shared").unwrap().remote.as_deref(), Some("origin/shared"));
    refs::delete_branch(&path, "shared", false, true).unwrap();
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
