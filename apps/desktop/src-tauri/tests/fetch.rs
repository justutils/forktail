use progressive_delivery_desktop::worktree::action;
use std::{fs, path::Path, process::Command};

fn git(dir: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .current_dir(dir)
        .args(["-c", "user.name=Test", "-c", "user.email=test@example.invalid"])
        .args(args)
        .output()
        .unwrap();
    assert!(output.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&output.stderr));
    String::from_utf8_lossy(&output.stdout).trim().to_owned()
}

#[test]
fn fetch_all_also_downloads_submodule_commits() {
    let base = std::env::temp_dir().join(format!("pd-fetch-{}", std::process::id()));
    let library = base.join("library");
    let project = base.join("repo");
    fs::create_dir_all(&library).unwrap();
    fs::create_dir_all(&project).unwrap();
    // SAFETY: the only test of this binary; set before any git process starts.
    unsafe {
        std::env::set_var("GIT_CONFIG_COUNT", "1");
        std::env::set_var("GIT_CONFIG_KEY_0", "protocol.file.allow");
        std::env::set_var("GIT_CONFIG_VALUE_0", "always");
    }
    git(&library, &["init", "-q", "-b", "main"]);
    git(&library, &["commit", "--allow-empty", "-qm", "First"]);
    git(&project, &["init", "-q", "-b", "main"]);
    // A repository without remotes can be fetched without errors.
    action(&project, "fetch", "all").unwrap();
    git(&project, &["submodule", "add", "-q", library.to_str().unwrap(), "lib"]);
    git(&project, &["commit", "-qm", "Add submodule"]);
    // Git descends into submodules only when the main repository has a remote too.
    git(&base, &["clone", "-q", "--bare", "repo", "upstream.git"]);
    git(&project, &["remote", "add", "origin", base.join("upstream.git").to_str().unwrap()]);

    git(&library, &["commit", "--allow-empty", "-qm", "Second"]);
    let latest = git(&library, &["rev-parse", "HEAD"]);
    action(&project, "fetch", "all-prune").unwrap();
    assert_eq!(git(&project.join("lib"), &["rev-parse", "origin/main"]), latest);
    fs::remove_dir_all(base).unwrap();
}
