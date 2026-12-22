//! Opens a file in the user's editor. The program is always an editor: opening a file with the one
//! associated with its type could run a script that came with the repository.

use crate::ai::find;
use crate::i18n::message;
use std::path::Path;
use std::process::Command;

/// Splits a command into program and arguments. Quotes group words; there is no shell and no expansion,
/// and a backslash is an ordinary character so Windows paths need no care.
fn split(command: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut word: Option<String> = None;
    let mut quote = None;
    for character in command.chars() {
        match quote {
            Some(open) if character == open => quote = None,
            Some(_) => word.get_or_insert_default().push(character),
            None if character == '"' || character == '\'' => {
                quote = Some(character);
                word.get_or_insert_default();
            }
            None if character.is_whitespace() => words.extend(word.take()),
            None => word.get_or_insert_default().push(character),
        }
    }
    words.extend(word);
    words
}

/// The program and arguments of a configured editor, looked up on `search` unless given with its path.
fn configured(command: &str, search: &str) -> Result<Command, String> {
    let mut words = split(command).into_iter();
    let name = words.next().filter(|name| !name.is_empty()).ok_or_else(|| message("editor_not_found").param("command", command))?;
    let path = Path::new(&name);
    let program = if path.is_absolute() {
        path.is_file().then(|| path.to_path_buf())
    } else if path.components().count() == 1 {
        find(&name, search)
    } else {
        None
    };
    let mut result = crate::system_env::command(program.ok_or_else(|| message("editor_not_found").param("command", &name))?);
    result.args(words);
    Ok(result)
}

/// The system's own editor for plain text.
#[cfg(target_os = "macos")]
fn system() -> Result<Command, String> {
    let mut command = crate::system_env::command("open");
    command.arg("-t");
    Ok(command)
}

#[cfg(windows)]
fn system() -> Result<Command, String> {
    Ok(crate::system_env::command("notepad.exe"))
}

#[cfg(not(any(target_os = "macos", windows)))]
fn system() -> Result<Command, String> {
    let missing = || String::from(message("editor_default_missing"));
    let output = crate::system_env::command("xdg-mime").args(["query", "default", "text/plain"]).output().map_err(|_| missing())?;
    let entry = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    if entry.is_empty() {
        return Err(missing());
    }
    let mut command = crate::system_env::command("gtk-launch");
    command.arg(entry);
    Ok(command)
}

pub fn open(file: &Path, command: &str) -> Result<(), String> {
    let chosen = !command.trim().is_empty();
    let mut editor = if chosen {
        configured(command, &std::env::var("PATH").unwrap_or_default())?
    } else {
        system()?
    };
    editor.arg(file);
    // `gtk-launch` hands the file over and exits: its result says whether an editor started.
    if cfg!(target_os = "linux") && !chosen {
        return match editor.status() {
            Ok(status) if status.success() => Ok(()),
            _ => Err(message("editor_default_missing").into()),
        };
    }
    let mut child = editor.spawn().map_err(|error| {
        String::from(if chosen { message("editor_not_found").param("command", command) } else { message("editor_default_missing") }.detail(error.to_string()))
    })?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::i18n::code_of;

    #[test]
    fn a_command_splits_on_spaces_outside_quotes() {
        assert_eq!(split("code --reuse-window"), ["code", "--reuse-window"]);
        assert_eq!(split("  \"C:\\Program Files\\Ed\\ed.exe\"  -n '' "), ["C:\\Program Files\\Ed\\ed.exe", "-n", ""]);
        assert_eq!(split("a;b $(c) `d`"), ["a;b", "$(c)", "`d`"]);
        assert!(split("  ").is_empty());
    }

    #[test]
    fn a_missing_or_relative_program_is_reported() {
        for command in ["no-such-editor --wait", "./script.sh", "\"\"", "/no/such/editor"] {
            assert_eq!(code_of(&configured(command, "/nonexistent").unwrap_err()).as_deref(), Some("editor_not_found"), "{command}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_file_is_the_last_argument_whatever_its_name() {
        use std::os::unix::fs::PermissionsExt;
        let folder = std::env::temp_dir().join(format!("forktail-editor-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let program = folder.join("my editor");
        std::fs::write(&program, "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$(dirname \"$0\")/part\"\nmv \"$(dirname \"$0\")/part\" \"$(dirname \"$0\")/args\"\n").unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        let file = folder.join("a b; $(touch x).ts");
        open(&file, &format!("'{}' --line 'one two'", program.display())).unwrap();
        let args = folder.join("args");
        for _ in 0..200 {
            if args.exists() { break; }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert_eq!(std::fs::read_to_string(&args).unwrap(), format!("--line\none two\n{}\n", file.display()));
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
