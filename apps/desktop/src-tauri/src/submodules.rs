use crate::history::{run_git, run_git_write};
use serde::Serialize;
use std::{
    collections::BTreeMap,
    path::{Component, Path, PathBuf},
};

#[derive(Serialize)]
pub struct Submodule {
    pub path: String,
    pub directory: PathBuf,
    pub expected: Option<String>,
    pub current: Option<String>,
    pub branch: Option<String>,
    pub initialized: bool,
    pub dirty: bool,
    pub conflicted: bool,
    pub provider: String,
}

pub fn list(parent: &Path) -> Result<Vec<Submodule>, String> {
    let output = run_git(parent, &["ls-files", "--stage", "-z"])?;
    let mut links = BTreeMap::<&str, (Option<&str>, bool)>::new();
    for record in output.split_terminator('\0') {
        let Some((metadata, path)) = record.split_once('\t') else {
            continue;
        };
        let mut fields = metadata.split_whitespace();
        if fields.next() != Some("160000") {
            continue;
        }
        let entry = links.entry(path).or_default();
        let sha = fields.next();
        if fields.next() == Some("0") {
            entry.0 = sha;
        } else {
            entry.1 = true;
        }
    }

    links
        .into_iter()
        .map(|(path, (expected, conflicted))| {
            let directory = parent.join(path);
            let initialized = directory.join(".git").exists();
            let current = initialized
                .then(|| git_value(&directory, &["rev-parse", "--verify", "HEAD"]))
                .flatten();
            let branch = initialized
                .then(|| git_value(&directory, &["symbolic-ref", "--quiet", "--short", "HEAD"]))
                .flatten();
            let dirty = initialized
                && !run_git(
                    &directory,
                    &[
                        "--no-optional-locks",
                        "status",
                        "--porcelain=v1",
                        "-z",
                        "--untracked-files=normal",
                    ],
                )?
                .is_empty();
            let provider = if initialized {
                crate::projects::detect_provider(&directory)
            } else {
                "Git"
            };
            Ok(Submodule {
                path: path.into(),
                directory,
                expected: expected.map(str::to_owned),
                current,
                branch,
                initialized,
                dirty,
                conflicted,
                provider: provider.into(),
            })
        })
        .collect()
}

fn git_value(path: &Path, args: &[&str]) -> Option<String> {
    run_git(path, args)
        .ok()
        .map(|value| value.trim().to_owned())
}

pub fn action(parent: &Path, relative: &str, action: &str) -> Result<String, String> {
    let path = Path::new(relative);
    if relative.is_empty()
        || !path
            .components()
            .all(|component| matches!(component, Component::Normal(_)))
    {
        return Err("Percorso del submodule non valido.".into());
    }
    let entry = list(parent)?
        .into_iter()
        .find(|entry| entry.path == relative)
        .ok_or("Il submodule non è registrato nel repository padre.")?;
    if entry.conflicted {
        return Err(
            "Risolvi prima il conflitto sul riferimento del submodule nel repository padre.".into(),
        );
    }
    if entry.initialized {
        let base = parent.canonicalize().map_err(|error| error.to_string())?;
        let directory = entry
            .directory
            .canonicalize()
            .map_err(|error| error.to_string())?;
        if directory != base.join(path) {
            return Err("La cartella del submodule contiene un collegamento simbolico.".into());
        }
    }
    match action {
        "stage" if entry.current.is_some() => run_git_write(parent, &["add", "--", relative]),
        "init" if !entry.initialized => run_git_write(
            parent,
            &[
                "submodule",
                "update",
                "--init",
                "--checkout",
                "--",
                relative,
            ],
        ),
        "align" if entry.initialized => {
            if entry.dirty {
                return Err("Salva le modifiche locali nel submodule prima di allinearlo.".into());
            }
            if let (None, Some(current), Some(expected)) =
                (&entry.branch, &entry.current, &entry.expected)
                && current != expected
                && run_git(
                    &entry.directory,
                    &["merge-base", "--is-ancestor", current, expected],
                )
                .is_err()
                && run_git(
                    &entry.directory,
                    &["for-each-ref", "--format=%(refname)", "--contains", current],
                )?
                .is_empty()
            {
                return Err(
                    "Crea un branch dal commit corrente del submodule prima di allinearlo.".into(),
                );
            }
            run_git_write(
                parent,
                &["submodule", "update", "--checkout", "--", relative],
            )
        }
        _ => Err("Azione indisponibile per questo submodule.".into()),
    }
}
