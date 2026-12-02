use progressive_delivery_desktop::worktree::change_counts;
use std::{fs, path::Path, process::Command};

fn git(path: &Path, args: &[&str]) {
    let output = Command::new("git").current_dir(path).args(args).output().unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
}

fn repository(path: &Path) {
    fs::create_dir_all(path).unwrap();
    git(path, &["init", "-q", "-b", "main"]);
    git(path, &["config", "user.name", "Test"]);
    git(path, &["config", "user.email", "test@example.invalid"]);
    fs::write(path.join("readme.md"), "base\n").unwrap();
    git(path, &["add", "."]);
    git(path, &["commit", "-qm", "base"]);
}

#[test]
fn counts_changes_per_repository_and_submodule_without_double_counting() {
    let base = std::env::temp_dir().join(format!("pd-counts-{}", std::process::id()));
    let _ = fs::remove_dir_all(&base);
    let library = base.join("library");
    let nested = base.join("nested");
    let top = base.join("top");
    repository(&nested);
    repository(&library);
    git(&library, &["-c", "protocol.file.allow=always", "submodule", "add", "-q", nested.to_str().unwrap(), "inner"]);
    git(&library, &["commit", "-qm", "add inner"]);
    repository(&top);
    git(&top, &["-c", "protocol.file.allow=always", "submodule", "add", "-q", library.to_str().unwrap(), "lib"]);
    git(&top, &["commit", "-qm", "add lib"]);
    git(&top, &["-c", "protocol.file.allow=always", "submodule", "update", "--init", "--recursive", "-q"]);

    fs::write(top.join("readme.md"), "changed\n").unwrap();
    fs::write(top.join("notes.txt"), "new\n").unwrap();
    fs::write(top.join("lib/readme.md"), "changed in lib\n").unwrap();
    fs::write(top.join("lib/inner/readme.md"), "changed deep\n").unwrap();
    fs::write(top.join("lib/inner/extra.txt"), "new deep\n").unwrap();

    let counts = change_counts(&top).unwrap();
    assert_eq!(counts.changed, 2, "the modified submodule entry is not a file of the parent");
    let of = |suffix: &str| counts.submodules.iter().find(|entry| entry.directory.replace('\\', "/").ends_with(suffix)).map(|entry| entry.changed);
    assert_eq!(of("/lib"), Some(1));
    assert_eq!(of("/lib/inner"), Some(2));
    fs::remove_dir_all(base).unwrap();
}
