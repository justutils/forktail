use progressive_delivery_desktop::identity;
use std::{fs, path::Path, process::Command};

fn git(path: &Path, args: &[&str]) -> String {
    let output = Command::new("git").current_dir(path).args(args).output().unwrap();
    assert!(output.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&output.stderr));
    String::from_utf8_lossy(&output.stdout).trim().to_owned()
}

#[test]
fn identity_comes_from_the_repository_then_the_provider_then_git() {
    let base = std::env::temp_dir().join(format!("pd-identity-{}", std::process::id()));
    let (project, config) = (base.join("repo"), base.join("app config"));
    let global = base.join("gitconfig");
    fs::create_dir_all(&project).unwrap();
    fs::write(&global, "[user]\n\tname = Global\n\temail = global@example.invalid\n").unwrap();
    // SAFETY: the only test of this binary; set before any git process starts.
    // The real global configuration must never be touched.
    unsafe {
        std::env::set_var("GIT_CONFIG_GLOBAL", &global);
        std::env::set_var("GIT_CONFIG_NOSYSTEM", "1");
    }
    git(&project, &["init", "-q"]);
    let original = fs::read_to_string(&global).unwrap();
    let email = |dir: &Path| git(dir, &["config", "--get", "user.email"]);

    identity::save_provider(&config, "bitbucket", "Work", "work@example.invalid").unwrap();
    // No Bitbucket remote yet.
    assert_eq!(email(&project), "global@example.invalid");
    for url in [
        "git@bitbucket.org:team/repo.git",
        "https://bitbucket.org/team/repo.git",
        "https://me@bitbucket.org/team/repo.git",
        "ssh://git@altssh.bitbucket.org:443/team/repo.git",
    ] {
        git(&project, &["config", "remote.origin.url", url]);
        assert_eq!(email(&project), "work@example.invalid", "{url}");
    }
    let state = identity::read(&project, &config);
    assert_eq!(state.email.inherited.source, "Bitbucket");
    assert_eq!(state.email.own, "");

    identity::save(&project, "Here", "here@example.invalid").unwrap();
    assert_eq!(email(&project), "here@example.invalid");
    let state = identity::read(&project, &config);
    assert_eq!((state.name.own.as_str(), state.name.inherited.value.as_str()), ("Here", "Work"));
    identity::save(&project, "", "").unwrap();
    assert_eq!(email(&project), "work@example.invalid");

    git(&project, &["config", "remote.origin.url", "git@github.com:me/repo.git"]);
    assert_eq!(email(&project), "global@example.invalid");
    assert_eq!(progressive_delivery_desktop::i18n::code_of(&identity::read(&project, &config).name.inherited.source).as_deref(), Some("identity_source_global"));
    assert!(identity::save_provider(&config, "github", "-x", "").is_err());

    identity::save_provider(&config, "bitbucket", "", "").unwrap();
    assert_eq!(fs::read_to_string(&global).unwrap(), original);
    assert_eq!(identity::providers(&config)[1].email, "");
    fs::remove_dir_all(base).unwrap();
}
