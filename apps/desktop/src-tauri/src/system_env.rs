//! Environment of the system programs Forktail starts.
//!
//! An AppImage points `LD_LIBRARY_PATH` and the GTK variables at its own libraries. System programs
//! such as curl, Git or zenity crash when they load those instead of the ones they were built for.

use portable_pty::CommandBuilder;
use std::ffi::OsStr;
use std::process::Command;

/// Set by the AppImage launcher with values that do not mention its folder.
const LAUNCHER: [&str; 6] = ["APPDIR", "APPIMAGE", "ARGV0", "OWD", "GTK_THEME", "PYTHONDONTWRITEBYTECODE"];

/// What to change in `vars` to undo the AppImage launcher: a new value, or `None` to remove the variable.
fn changes(vars: impl IntoIterator<Item = (String, String)>) -> Vec<(String, Option<String>)> {
    let vars: Vec<_> = vars.into_iter().collect();
    let value = |name: &str| vars.iter().find(|(key, _)| key == name).map(|(_, value)| value.trim_end_matches('/').to_owned());
    let Some(folder) = value("APPDIR").filter(|folder| folder.starts_with('/') && value("APPIMAGE").is_some()) else {
        return Vec::new();
    };
    let bundled = |part: &str| part.strip_prefix(&folder).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'));
    vars.iter()
        .filter_map(|(key, value)| {
            if LAUNCHER.contains(&key.as_str()) {
                return Some((key.clone(), None));
            }
            if !value.split(':').any(bundled) {
                return None;
            }
            let kept: Vec<_> = value.split(':').filter(|part| !part.is_empty() && !bundled(part)).collect();
            // The launcher adds /usr/share itself: alone, it would hide the default folders.
            let empty = kept.is_empty() || (key == "XDG_DATA_DIRS" && kept == ["/usr/share"]);
            Some((key.clone(), (!empty).then(|| kept.join(":"))))
        })
        .collect()
}

fn current() -> Vec<(String, Option<String>)> {
    if !cfg!(target_os = "linux") {
        return Vec::new();
    }
    changes(std::env::vars_os().filter_map(|(key, value)| Some((key.into_string().ok()?, value.into_string().ok()?))))
}

/// A system program that runs outside the AppImage's environment.
pub fn command(program: impl AsRef<OsStr>) -> Command {
    let mut command = Command::new(program);
    for (key, value) in current() {
        match value {
            Some(value) => command.env(key, value),
            None => command.env_remove(key),
        };
    }
    command
}

/// The same for a program that runs in a terminal tab.
pub fn terminal_command(program: impl AsRef<OsStr>) -> CommandBuilder {
    let mut command = CommandBuilder::new(program);
    for (key, value) in current() {
        match value {
            Some(value) => command.env(key, value),
            None => command.env_remove(key),
        }
    }
    command
}

#[cfg(test)]
mod tests {
    use super::*;

    fn changed(vars: &[(&str, &str)]) -> Vec<(String, Option<String>)> {
        changes(vars.iter().map(|(key, value)| (key.to_string(), value.to_string())))
    }

    #[test]
    fn the_appimage_folders_are_removed_and_the_user_values_kept() {
        let result = changed(&[
            ("APPDIR", "/tmp/.mount_F"),
            ("APPIMAGE", "/home/me/Forktail.AppImage"),
            ("LD_LIBRARY_PATH", "/tmp/.mount_F/usr/lib/:/tmp/.mount_F/lib64/:"),
            ("PATH", "/tmp/.mount_F/usr/bin/:/home/me/.local/bin:/usr/bin"),
            ("GTK_PATH", "/tmp/.mount_F//usr/lib/gtk-3.0"),
            ("GTK_THEME", "Adwaita:dark"),
            ("XDG_DATA_DIRS", "/tmp/.mount_F/usr/share/:/usr/share:"),
            ("OTHER", "/tmp/.mount_Fake/lib"),
            ("HOME", "/home/me"),
        ]);
        let expected = [
            ("APPDIR", None),
            ("APPIMAGE", None),
            ("LD_LIBRARY_PATH", None),
            ("PATH", Some("/home/me/.local/bin:/usr/bin")),
            ("GTK_PATH", None),
            ("GTK_THEME", None),
            ("XDG_DATA_DIRS", None),
        ];
        assert_eq!(result, expected.map(|(key, value)| (key.to_owned(), value.map(str::to_owned))));
    }

    #[test]
    fn data_folders_chosen_by_the_user_stay() {
        let result = changed(&[
            ("APPDIR", "/tmp/.mount_F"),
            ("APPIMAGE", "/a"),
            ("XDG_DATA_DIRS", "/tmp/.mount_F/usr/share:/usr/share:/var/lib/flatpak/exports/share"),
        ]);
        assert_eq!(result[2].1.as_deref(), Some("/usr/share:/var/lib/flatpak/exports/share"));
    }

    #[test]
    fn nothing_changes_outside_an_appimage() {
        assert!(changed(&[("LD_LIBRARY_PATH", "/opt/lib"), ("GTK_THEME", "Mine")]).is_empty());
        assert!(changed(&[("APPDIR", "/opt/app"), ("LD_LIBRARY_PATH", "/opt/app/lib")]).is_empty());
    }
}
