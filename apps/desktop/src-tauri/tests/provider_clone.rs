use progressive_delivery_desktop::provider_repos::prepare;
use std::{fs, path::Path, process::Command};

fn git(path: &Path, args: &[&str]) {
    assert!(Command::new("git").current_dir(path).args(args).status().unwrap().success());
}

#[test]
fn existing_folders_are_reused_only_for_the_same_repository() {
    let base = std::env::temp_dir().join(format!("pd-provider-{}", std::process::id()));
    fs::create_dir_all(&base).unwrap();
    let url = "git@bitbucket.org:team/app.git";

    assert_eq!(prepare(url, &base).unwrap(), (base.join("app"), true));
    fs::create_dir_all(base.join("app")).unwrap();
    assert_eq!(prepare(url, &base).unwrap(), (base.join("app"), true));

    git(&base.join("app"), &["init", "-q"]);
    git(&base.join("app"), &["remote", "add", "origin", "https://bitbucket.org/Team/app.git"]);
    assert_eq!(prepare(url, &base).unwrap(), (base.join("app"), false));
    assert!(prepare("git@bitbucket.org:other/app.git", &base).is_err());

    assert!(prepare("ext::sh -c id", &base).is_err());
    assert!(prepare("/tmp/somewhere", &base).is_err());
    assert!(prepare(url, Path::new("relative")).is_err());
    fs::remove_dir_all(base).unwrap();
}
