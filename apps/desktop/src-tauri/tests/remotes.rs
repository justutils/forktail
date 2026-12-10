use progressive_delivery_desktop::remotes::{self, RemoteFields};
use std::{fs, path::Path, process::Command};

fn git(path: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .current_dir(path)
        .args(["-c", "user.name=Test", "-c", "user.email=test@example.invalid"])
        .args(args)
        .output()
        .unwrap();
    assert!(output.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&output.stderr));
    String::from_utf8_lossy(&output.stdout).trim().to_owned()
}

fn fields(name: &str, url: &str, push_url: &str) -> RemoteFields {
    RemoteFields { name: name.into(), url: url.into(), push_url: push_url.into() }
}

#[test]
fn remotes_are_added_edited_followed_and_removed() {
    let base = std::env::temp_dir().join(format!("pd-remotes-{}", std::process::id()));
    let project = base.join("repo");
    fs::create_dir_all(&project).unwrap();
    git(&project, &["init", "-q", "-b", "main"]);
    git(&project, &["commit", "--allow-empty", "-qm", "First"]);
    git(&base, &["clone", "-q", "--bare", "repo", "server.git"]);
    let server = base.join("server.git").to_str().unwrap().to_owned();

    assert!(remotes::add(&project, &fields("-bad", &server, "")).is_err());
    assert!(remotes::add(&project, &fields("origin", "--upload-pack=x", "")).is_err());
    remotes::add(&project, &fields("origin", &server, "")).unwrap();
    assert!(remotes::add(&project, &fields("origin", &server, "")).is_err());
    // Nothing fetched yet: there is no branch to follow.
    assert!(remotes::set_upstream(&project, "origin").is_err());
    remotes::fetch(&project, "origin").unwrap();
    remotes::set_upstream(&project, "origin").unwrap();

    remotes::update(&project, "origin", &fields("upstream", &server, "/elsewhere.git")).unwrap();
    let state = remotes::list(&project).unwrap();
    assert_eq!(state.upstream.as_deref(), Some("upstream"));
    assert_eq!(state.remotes[0].name, "upstream");
    assert_eq!(state.remotes[0].push_url.as_deref(), Some("/elsewhere.git"));
    remotes::update(&project, "upstream", &fields("upstream", &server, "")).unwrap();
    assert_eq!(remotes::list(&project).unwrap().remotes[0].push_url, None);

    remotes::remove(&project, "upstream").unwrap();
    let state = remotes::list(&project).unwrap();
    assert!(state.remotes.is_empty() && state.upstream.is_none());
    assert!(remotes::remove(&project, "upstream").is_err());
    fs::remove_dir_all(base).unwrap();
}
