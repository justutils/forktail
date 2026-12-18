use progressive_delivery_desktop::history_edit::{EditPlan, EditStep, apply, preview};
use progressive_delivery_desktop::recovery;
use std::{fs, path::Path, process::Command};

fn git(path: &Path, args: &[&str]) -> String {
    let output = Command::new("git").current_dir(path).args(args).output().unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    String::from_utf8(output.stdout).unwrap()
}

fn commit(path: &Path, file: &str, message: &str) -> String {
    fs::write(path.join(file), message).unwrap();
    git(path, &["add", "."]);
    git(path, &["commit", "-qm", message]);
    git(path, &["rev-parse", "HEAD"]).trim().to_owned()
}

fn repository(name: &str) -> std::path::PathBuf {
    let path = std::env::temp_dir().join(format!("pd-edit-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&path);
    fs::create_dir_all(&path).unwrap();
    git(&path, &["init", "-q", "-b", "main"]);
    git(&path, &["config", "user.name", "Test"]);
    git(&path, &["config", "user.email", "test@example.invalid"]);
    path
}

fn step(sha: &str, combined: &[&str], message: Option<&str>) -> EditStep {
    EditStep { sha: sha.into(), combined: combined.iter().map(|s| s.to_string()).collect(), message: message.map(str::to_owned) }
}

#[test]
fn reorders_combines_drops_and_rewords_unpublished_commits() {
    let path = repository("plan");
    let base = commit(&path, "base.txt", "Base");
    let feature = commit(&path, "feature.txt", "Add feature");
    let wip = commit(&path, "feature.txt", "wip");
    let scratch = commit(&path, "scratch.txt", "Add a scratch file");
    let docs = commit(&path, "docs.txt", "Document feature");

    let edit = preview(&path, &feature).unwrap();
    assert_eq!(edit.name, "main");
    assert_eq!(edit.base.sha, base);
    let shown: Vec<_> = edit.commits.iter().map(|c| c.subject.as_str()).collect();
    assert_eq!(shown, ["Document feature", "Add a scratch file", "wip", "Add feature"]);
    assert!(!edit.dirty);

    // Result, oldest first: docs, then feature + wip with a new message; scratch dropped.
    let plan = EditPlan {
        branch: edit.branch.clone(),
        head: edit.head.clone(),
        base: base.clone(),
        steps: vec![step(&docs, &[], None), step(&feature, &[&wip], Some("Add the feature\n\nwith fixes"))],
    };
    let state = apply(&path, &plan).unwrap();
    assert!(state.operation.is_none());
    let log = git(&path, &["log", "--format=%s", "main"]);
    assert_eq!(log.lines().collect::<Vec<_>>(), ["Add the feature", "Document feature", "Base"]);
    assert_eq!(git(&path, &["log", "-1", "--format=%b"]).trim(), "with fixes");
    assert_eq!(fs::read_to_string(path.join("feature.txt")).unwrap(), "wip");
    assert!(!path.join("scratch.txt").exists());
    assert!(recovery::list(&path).unwrap().iter().any(|entry| entry.sha == edit.head));

    // A stale plan is refused.
    assert!(apply(&path, &plan).is_err());
    let _ = scratch;
    fs::remove_dir_all(path).unwrap();
}

#[test]
fn refuses_published_commits_and_unchanged_plans() {
    let base_dir = std::env::temp_dir().join(format!("pd-edit-remote-{}", std::process::id()));
    let _ = fs::remove_dir_all(&base_dir);
    let path = repository("published");
    let remote = base_dir.join("remote.git");
    fs::create_dir_all(&remote).unwrap();
    git(&remote, &["init", "-q", "--bare"]);
    git(&path, &["remote", "add", "origin", remote.to_str().unwrap()]);
    let base = commit(&path, "a.txt", "Base");
    let pushed = commit(&path, "b.txt", "Pushed");
    git(&path, &["push", "-q", "-u", "origin", "main"]);
    let local = commit(&path, "c.txt", "Local");

    assert_eq!(progressive_delivery_desktop::i18n::code_of(&preview(&path, &pushed).err().unwrap()).as_deref(), Some("history_edit_already_pushed"));
    let edit = preview(&path, &local).unwrap();
    let unchanged = EditPlan { branch: edit.branch.clone(), head: edit.head.clone(), base: pushed.clone(), steps: vec![step(&local, &[], None)] };
    assert_eq!(progressive_delivery_desktop::i18n::code_of(&apply(&path, &unchanged).err().unwrap()).as_deref(), Some("history_edit_no_changes"));

    fs::write(path.join("c.txt"), "dirty").unwrap();
    assert!(preview(&path, &local).unwrap().dirty);
    let reword = EditPlan { steps: vec![step(&local, &[], Some("Renamed"))], ..unchanged };
    assert!(apply(&path, &reword).is_err());
    let _ = base;
    fs::remove_dir_all(path).unwrap();
    fs::remove_dir_all(base_dir).unwrap();
}

#[test]
fn a_conflicting_order_pauses_the_rebase_for_the_conflict_editor() {
    use progressive_delivery_desktop::merge::{self, MergeStatus, Operation};
    let path = repository("conflict");
    let base = commit(&path, "f.txt", "zero\n");
    let one = commit(&path, "f.txt", "one\n");
    let two = commit(&path, "f.txt", "two\n");
    let edit = preview(&path, &one).unwrap();
    let swapped = EditPlan { branch: edit.branch, head: edit.head.clone(), base, steps: vec![step(&two, &[], None), step(&one, &[], None)] };
    let state = apply(&path, &swapped).unwrap();
    assert_eq!(state.operation, Some(Operation::Rebase));
    assert_eq!(state.status, MergeStatus::Conflict);
    assert_eq!(state.files, ["f.txt"]);
    merge::abort(&path, Some(Operation::Rebase)).unwrap();
    assert_eq!(git(&path, &["rev-parse", "HEAD"]).trim(), edit.head);
    fs::remove_dir_all(path).unwrap();
}
