use crate::i18n::message;
use crate::agent_status::{Monitor, Status};
use portable_pty::{CommandBuilder, MasterPty, PtySize, native_pty_system};
use std::{
    io::{Read, Write},
    path::Path,
};

#[derive(serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Program {
    Shell,
    Codex,
    Claude,
    Cursor,
}

impl Program {
    pub fn executable(&self) -> String {
        match self {
            Self::Shell if cfg!(windows) => std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".into()),
            Self::Shell => std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into()),
            Self::Codex => "codex".into(),
            Self::Claude => "claude".into(),
            Self::Cursor => "cursor-agent".into(),
        }
    }
}

pub struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn portable_pty::Child + Send + Sync>,
    monitor: Option<Monitor>,
}

impl Session {
    pub fn open(
        path: &Path,
        shell: &str,
        send: impl Fn(Option<Vec<u8>>) -> bool + Send + 'static,
    ) -> Result<Self, String> {
        Self::open_command(path, crate::system_env::terminal_command(shell), None, send)
    }

    /// Starts a shell or an agent CLI. `prompt` is given to agents as their first instruction.
    pub fn open_program(
        path: &Path,
        program: Program,
        prompt: Option<&str>,
        model: Option<&str>,
        effort: Option<&str>,
        send: impl Fn(Option<Vec<u8>>) -> bool + Send + 'static,
        status: impl Fn(Status) -> bool + Send + 'static,
    ) -> Result<Self, String> {
        let executable = program.executable();
        let mut command = crate::system_env::terminal_command(&executable);
        let monitor = match program {
            // Cursor offers no status hooks: its tab shows an open session without a live state.
            Program::Shell | Program::Cursor => None,
            Program::Codex | Program::Claude => Some(Monitor::create(
                &mut command,
                matches!(program, Program::Codex),
            )?),
        };
        let provider = match program {
            Program::Claude => "claude",
            Program::Codex => "codex",
            Program::Cursor => "cursor",
            Program::Shell => "",
        };
        if !provider.is_empty() {
            for arg in crate::ai::model_args(provider, model, effort)? {
                command.arg(arg);
            }
        }
        if let Some(prompt) = prompt.map(str::trim).filter(|prompt| !prompt.is_empty()) {
            if matches!(program, Program::Shell) {
                return Err(message("shell_no_startup_commands").into());
            }
            // The positional prompt goes last, after any option the status monitor added.
            command.arg(prompt);
        }
        let session = Self::open_command(path, command, monitor, send)
            .map_err(|error| message("program_start_failed").param("program", &executable).param("error", error))?;
        if let Some(monitor) = &session.monitor {
            monitor.watch(status)?;
        }
        Ok(session)
    }

    fn open_command(
        path: &Path,
        mut command: CommandBuilder,
        monitor: Option<Monitor>,
        send: impl Fn(Option<Vec<u8>>) -> bool + Send + 'static,
    ) -> Result<Self, String> {
        let pair = native_pty_system()
            .openpty(size(80, 24))
            .map_err(|error| error.to_string())?;
        command.cwd(path);
        command.env("TERM", "xterm-256color");
        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|error| error.to_string())?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|error| error.to_string())?;
        let child = pair
            .slave
            .spawn_command(command)
            .map_err(|error| error.to_string())?;
        drop(pair.slave);
        std::thread::spawn(move || {
            let mut buffer = [0; 4096];
            while let Ok(count) = reader.read(&mut buffer) {
                if count == 0 || !send(Some(buffer[..count].to_vec())) {
                    break;
                }
            }
            send(None);
        });
        Ok(Self {
            master: pair.master,
            writer,
            child,
            monitor,
        })
    }

    pub fn write(&mut self, data: &str) -> Result<(), String> {
        self.writer
            .write_all(data.as_bytes())
            .map_err(|error| error.to_string())
    }

    pub fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
        self.master
            .resize(size(cols, rows))
            .map_err(|error| error.to_string())
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        cols,
        rows,
        pixel_width: 0,
        pixel_height: 0,
    }
}
