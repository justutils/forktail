//! Name and email used for commits: per repository (`.git/config`), per provider (an `includeIf`
//! in the global Git config, so terminals and agents use it too), then Git's own global value.
use crate::i18n::message;
use crate::history::{run_git, run_git_write};
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
};

const PROVIDERS: [(&str, &str, &[&str]); 3] = [
    ("github", "GitHub", &["github.com", "ssh.github.com"]),
    ("bitbucket", "Bitbucket", &["bitbucket.org", "altssh.bitbucket.org"]),
    ("gitlab", "GitLab", &["gitlab.com"]),
];

/// Remote URL shapes of a host, as `includeIf "hasconfig:remote.*.url:…"` patterns.
fn patterns(host: &str) -> [String; 5] {
    [
        format!("git@{host}:*/**"),
        format!("https://{host}/**"),
        format!("https://*@{host}/**"),
        format!("ssh://git@{host}/**"),
        format!("ssh://git@{host}:443/**"),
    ]
}

fn provider_file(directory: &Path, provider: &str) -> PathBuf {
    directory.join(format!("identity-{provider}.gitconfig"))
}

fn clean(value: &str) -> Result<&str, String> {
    let value = value.trim();
    if value.starts_with('-') || value.contains(['\n', '\r', '<', '>']) {
        Err(message("identity_chars_invalid").into())
    } else {
        Ok(value)
    }
}

#[derive(Serialize, Default, Debug, PartialEq)]
pub struct Value {
    pub value: String,
    /// "repository", a provider name, or the coded message `identity_source_global`; empty when there is no value.
    pub source: String,
}

#[derive(Serialize)]
pub struct Field {
    /// Set on this repository only.
    pub own: String,
    /// What applies when the repository sets nothing.
    pub inherited: Value,
}

#[derive(Serialize)]
pub struct RepositoryIdentity {
    pub name: Field,
    pub email: Field,
}

fn source_of(directory: &Path, origin: &str) -> String {
    let file = Path::new(origin.strip_prefix("file:").unwrap_or(origin));
    PROVIDERS
        .iter()
        .find(|(key, _, _)| file == provider_file(directory, key))
        .map_or_else(|| crate::i18n::message("identity_source_global").into(), |(_, name, _)| (*name).into())
}

fn field(path: &Path, directory: &Path, key: &str) -> Field {
    // Every definition in order of application, as `scope, origin, value` triples.
    let output = run_git(path, &["config", "--includes", "--show-scope", "--show-origin", "-z", "--get-all", key])
        .unwrap_or_default();
    let parts: Vec<&str> = output.split_terminator('\0').collect();
    let mut own = String::new();
    let mut inherited = Value::default();
    for triple in parts.chunks_exact(3) {
        if matches!(triple[0], "local" | "worktree") {
            own = triple[2].into();
        } else {
            inherited = Value { value: triple[2].into(), source: source_of(directory, triple[1]) };
        }
    }
    Field { own, inherited }
}

pub fn read(path: &Path, directory: &Path) -> RepositoryIdentity {
    RepositoryIdentity {
        name: field(path, directory, "user.name"),
        email: field(path, directory, "user.email"),
    }
}

fn set_or_unset(path: &Path, scope: &[&str], key: &str, value: &str) -> Result<(), String> {
    let mut args = vec!["config"];
    args.extend_from_slice(scope);
    if value.is_empty() {
        let mut query = args.clone();
        query.extend(["--get-all", key]);
        if run_git(path, &query).is_err() {
            return Ok(());
        }
        args.extend(["--unset-all", key]);
    } else {
        args.extend(["--replace-all", key, value]);
    }
    run_git_write(path, &args).map(drop)
}

/// Sets the identity of one repository; an empty value goes back to the inherited one.
pub fn save(path: &Path, name: &str, email: &str) -> Result<(), String> {
    let (name, email) = (clean(name)?, clean(email)?);
    set_or_unset(path, &["--local"], "user.name", name)?;
    set_or_unset(path, &["--local"], "user.email", email)
}

#[derive(Serialize)]
pub struct ProviderIdentity {
    pub provider: &'static str,
    pub name: String,
    pub email: String,
}

pub fn providers(directory: &Path) -> Vec<ProviderIdentity> {
    PROVIDERS
        .iter()
        .map(|(provider, _, _)| {
            let file = provider_file(directory, provider);
            let get = |key: &str| {
                file.to_str()
                    .filter(|_| file.exists())
                    .and_then(|file| run_git(directory, &["config", "--file", file, "--get", key]).ok())
                    .map(|value| value.trim().to_owned())
                    .unwrap_or_default()
            };
            ProviderIdentity { provider, name: get("user.name"), email: get("user.email") }
        })
        .collect()
}

/// Writes the provider's identity file and links it from the global Git config.
/// With both values empty the file and the links are removed.
pub fn save_provider(directory: &Path, provider: &str, name: &str, email: &str) -> Result<(), String> {
    let (key, _, hosts) = PROVIDERS
        .iter()
        .find(|(key, _, _)| *key == provider)
        .ok_or(message("provider_invalid"))?;
    let (name, email) = (clean(name)?, clean(email)?);
    fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    let file = provider_file(directory, key);
    let target = file.to_str().ok_or(message("identity_config_path_invalid"))?;
    // Links are removed and added again so they stay after any `[user]` section, which they override.
    for host in *hosts {
        for pattern in patterns(host) {
            let include = format!("includeIf.hasconfig:remote.*.url:{pattern}.path");
            set_or_unset(directory, &["--global"], &include, "")?;
        }
    }
    if name.is_empty() && email.is_empty() {
        return match fs::remove_file(&file) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.to_string()),
            _ => Ok(()),
        };
    }
    set_or_unset(directory, &["--file", target], "user.name", name)?;
    set_or_unset(directory, &["--file", target], "user.email", email)?;
    for host in *hosts {
        for pattern in patterns(host) {
            let include = format!("includeIf.hasconfig:remote.*.url:{pattern}.path");
            set_or_unset(directory, &["--global"], &include, target)?;
        }
    }
    Ok(())
}
