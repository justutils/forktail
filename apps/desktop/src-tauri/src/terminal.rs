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
}

impl Program {
    pub fn executable(&self) -> String {
        match self {
            Self::Shell if cfg!(windows) => std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".into()),
            Self::Shell => std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into()),
            Self::Codex => "codex".into(),
            Self::Claude => "claude".into(),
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
        Self::open_command(path, CommandBuilder::new(shell), None, send)
    }

    pub fn open_program(
        path: &Path,
        program: Program,
        send: impl Fn(Option<Vec<u8>>) -> bool + Send + 'static,
        status: impl Fn(Status) -> bool + Send + 'static,
    ) -> Result<Self, String> {
        let executable = program.executable();
        let mut command = CommandBuilder::new(&executable);
        let monitor = match program {
            Program::Shell => None,
            Program::Codex | Program::Claude => Some(Monitor::create(
                &mut command,
                matches!(program, Program::Codex),
            )?),
        };
        let session = Self::open_command(path, command, monitor, send)
            .map_err(|error| format!("Impossibile avviare {executable}: {error}"))?;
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
