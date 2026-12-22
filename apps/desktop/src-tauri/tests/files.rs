use forktail_lib::files::{self, Kind};
use forktail_lib::i18n::code_of;
use std::{fs, path::{Path, PathBuf}, process::Command};

fn git(path: &Path, args: &[&str]) -> String {
    let output = Command::new("git").current_dir(path).args(["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false"]).args(args).output().unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    String::from_utf8(output.stdout).unwrap().trim().to_owned()
}

struct Fixture(PathBuf);
impl Fixture {
    fn new(name: &str) -> Self {
        let root = std::env::temp_dir().join(format!("forktail-files-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("repo/src")).unwrap();
        git(&root.join("repo"), &["init", "-q", "-b", "main"]);
        Self(root)
    }
    fn repo(&self) -> PathBuf {
        self.0.join("repo")
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn reads_the_version_of_a_commit_and_the_one_in_the_worktree() {
    let fixture = Fixture::new("versions");
    let repo = fixture.repo();
    let name = "src/space [è].ts";
    fs::write(repo.join(name), "old\r\n").unwrap();
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-qm", "one"]);
    let sha = git(&repo, &["rev-parse", "HEAD"]);
    fs::write(repo.join(name), "new\n").unwrap();
    let committed = files::read(&repo, name, Some(&sha)).unwrap();
    assert_eq!((committed.kind, committed.text.as_str(), committed.size), (Kind::Text, "old\r\n", 5));
    assert_eq!(files::read(&repo, name, None).unwrap().text, "new\n");
    assert_eq!(code_of(&files::read(&repo, "gone.ts", Some(&sha)).err().unwrap()).as_deref(), Some("file_missing_in_commit"));
    assert_eq!(code_of(&files::read(&repo, "gone.ts", None).err().unwrap()).as_deref(), Some("file_missing_in_worktree"));
    assert_eq!(code_of(&files::read(&repo, "src", Some(&sha)).err().unwrap()).as_deref(), Some("file_not_regular"));
    assert_eq!(code_of(&files::read(&repo, "src", None).err().unwrap()).as_deref(), Some("file_not_regular"));
    assert!(files::read(&repo, name, Some("HEAD")).is_err());
}

#[test]
fn binary_and_huge_files_are_described_but_not_sent() {
    let fixture = Fixture::new("kinds");
    let repo = fixture.repo();
    fs::write(repo.join("image.bin"), b"a\0b").unwrap();
    fs::write(repo.join("huge.txt"), vec![b'a'; files::MAX_SIZE as usize + 1]).unwrap();
    fs::write(repo.join("empty.txt"), "").unwrap();
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-qm", "one"]);
    let sha = git(&repo, &["rev-parse", "HEAD"]);
    for version in [None, Some(sha.as_str())] {
        let binary = files::read(&repo, "image.bin", version).unwrap();
        assert_eq!((binary.kind, binary.text.as_str(), binary.size), (Kind::Binary, "", 3));
        let huge = files::read(&repo, "huge.txt", version).unwrap();
        assert_eq!((huge.kind, huge.text.as_str()), (Kind::TooLarge, ""));
        assert_eq!(files::read(&repo, "empty.txt", version).unwrap().kind, Kind::Text);
    }
}

#[test]
fn paths_outside_the_repository_are_refused() {
    let fixture = Fixture::new("outside");
    let repo = fixture.repo();
    fs::write(fixture.0.join("secret.txt"), "secret").unwrap();
    let absolute = fixture.0.join("secret.txt").display().to_string();
    for file in ["../secret.txt", "src/../../secret.txt", absolute.as_str(), "", ".git/config"] {
        assert_eq!(code_of(&files::read(&repo, file, None).err().unwrap()).as_deref(), Some("file_outside_repository"), "{file}");
        assert_eq!(code_of(&files::locate(&repo, file).unwrap_err()).as_deref(), Some("file_outside_repository"), "{file}");
    }
}

#[cfg(unix)]
#[test]
fn a_link_shows_its_target_and_never_leads_outside() {
    let fixture = Fixture::new("links");
    let repo = fixture.repo();
    fs::write(fixture.0.join("secret.txt"), "secret").unwrap();
    std::os::unix::fs::symlink("../secret.txt", repo.join("link.txt")).unwrap();
    std::os::unix::fs::symlink(&fixture.0, repo.join("folder")).unwrap();
    assert_eq!(files::read(&repo, "link.txt", None).unwrap().text, "../secret.txt");
    assert_eq!(code_of(&files::read(&repo, "folder/secret.txt", None).err().unwrap()).as_deref(), Some("file_outside_repository"));
    assert_eq!(code_of(&files::locate(&repo, "link.txt").unwrap_err()).as_deref(), Some("file_outside_repository"));
}
