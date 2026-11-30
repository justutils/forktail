use progressive_delivery_desktop::history::{commit_files, graph, patch};
use std::{fs, path::Path, process::Command};

fn git(path: &Path, args: &[&str]) {
    assert!(
        Command::new("git")
            .current_dir(path)
            .args(args)
            .status()
            .unwrap()
            .success()
    );
}

#[test]
fn history_keeps_file_names_and_reads_the_selected_patch() {
    let path = std::env::temp_dir().join(format!("pd-history-{}", std::process::id()));
    fs::create_dir_all(&path).unwrap();
    git(&path, &["init", "-q", "-b", "main"]);
    fs::write(path.join("space [file].txt"), "test content\n").unwrap();
    git(&path, &["add", "."]);
    git(
        &path,
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "-qm",
            "First change",
        ],
    );
    fs::write(path.join("space [file].txt"), "local edit\n").unwrap();
    fs::write(path.join("untracked.txt"), "local file\n").unwrap();
    git(
        &path,
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "stash",
            "push",
            "--quiet",
            "--include-untracked",
        ],
    );
    let page = graph(&path, 0).unwrap();
    assert_eq!(
        page.lines.iter().filter(|line| line.sha.is_some()).count(),
        1
    );
    let sha = page
        .lines
        .iter()
        .find_map(|line| line.sha.as_ref())
        .unwrap();
    assert_eq!(commit_files(&path, sha).unwrap(), ["space [file].txt"]);
    assert!(
        patch(&path, sha, "space [file].txt")
            .unwrap()
            .contains("+test content")
    );
    assert!(patch(&path, "HEAD", "space [file].txt").is_err());
    fs::remove_dir_all(path).unwrap();
}
