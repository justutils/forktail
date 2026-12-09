use std::process::Command;

#[cfg(target_os = "macos")]
fn folder_command() -> Command {
    let mut command = Command::new("osascript");
    command.args([
        "-e",
        "try",
        "-e",
        "return POSIX path of (choose folder with prompt \"Seleziona una cartella\")",
        "-e",
        "on error number -128",
        "-e",
        "return \"\"",
        "-e",
        "end try",
    ]);
    command
}

#[cfg(windows)]
fn powershell() -> Command {
    use std::os::windows::process::CommandExt;
    let mut command = Command::new("powershell.exe");
    command.creation_flags(0x08000000);
    command.args(["-NoProfile", "-NonInteractive", "-STA"]);
    command
}

#[cfg(windows)]
fn folder_command() -> Command {
    let mut command = powershell();
    command.args([
        "-Command",
        r#"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
try {
    $dialog.Description = 'Seleziona una cartella'
    if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
        [Console]::Write($dialog.SelectedPath)
    }
} finally { $dialog.Dispose() }
"#,
    ]);
    command
}

#[cfg(not(any(target_os = "macos", windows)))]
fn folder_command() -> Command {
    let mut command = Command::new("zenity");
    command.args([
        "--file-selection",
        "--directory",
        "--title=Seleziona una cartella",
    ]);
    command
}

pub fn choose_folder() -> Result<Option<String>, String> {
    let result = folder_command()
        .output()
        .map_err(|_| "Selettore di cartelle non disponibile. Inserisci il percorso nel campo.")?;
    if cfg!(target_os = "linux") && result.status.code() == Some(1) {
        return Ok(None);
    }
    if !result.status.success() {
        return Err("Impossibile aprire il selettore di cartelle.".into());
    }
    let path = String::from_utf8(result.stdout).map_err(|error| error.to_string())?;
    let path = path.strip_suffix('\n').unwrap_or(&path);
    Ok((!path.is_empty()).then(|| path.to_owned()))
}

/// Shows a folder in the system file manager.
pub fn open_folder(path: &std::path::Path) -> Result<(), String> {
    let mut command = if cfg!(target_os = "macos") {
        Command::new("open")
    } else if cfg!(windows) {
        Command::new("explorer.exe")
    } else {
        Command::new("xdg-open")
    };
    command.arg(path);
    let mut child = command.spawn().map_err(|error| error.to_string())?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

pub fn open_url(url: &str) -> Result<(), String> {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    let mut command = {
        let mut command = Command::new(if cfg!(target_os = "macos") {
            "open"
        } else {
            "xdg-open"
        });
        command.arg(url);
        command
    };
    #[cfg(windows)]
    let mut command = {
        let mut command = powershell();
        command
            .env("PD_PROVIDER_URL", url)
            .args(["-Command", "Start-Process -FilePath $env:PD_PROVIDER_URL"]);
        command
    };
    #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
    let mut command = {
        let mut command = Command::new("xdg-open");
        command.arg(url);
        command
    };
    let mut child = command.spawn().map_err(|error| error.to_string())?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}
