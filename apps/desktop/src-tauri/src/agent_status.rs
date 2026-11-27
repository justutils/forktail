use portable_pty::CommandBuilder;
use std::{
    io::{Read, Seek, SeekFrom},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

#[derive(Clone, Copy, PartialEq, Debug, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Ready,
    Working,
    Waiting,
}

fn parse(bytes: &[u8]) -> Option<Status> {
    match bytes {
        b"ready\n" => Some(Status::Ready),
        b"working\n" => Some(Status::Working),
        b"waiting\n" => Some(Status::Waiting),
        _ => None,
    }
}

pub struct Monitor {
    file: tempfile::NamedTempFile,
    stop: Arc<AtomicBool>,
}

impl Monitor {
    pub fn create(command: &mut CommandBuilder, codex: bool) -> Result<Self, String> {
        let file = tempfile::NamedTempFile::new().map_err(|error| error.to_string())?;
        command.env("PROGRESSIVE_DELIVERY_AGENT_STATUS", file.path());
        let mut events = vec![
            ("SessionStart", None, "ready"),
            ("UserPromptSubmit", None, "working"),
            ("PermissionRequest", None, "waiting"),
            ("PostToolUse", None, "working"),
            ("Stop", None, "ready"),
        ];
        if codex {
            events.extend([
                ("PreModelRequest", None, "working"),
                ("Interrupt", None, "ready"),
            ]);
        } else {
            events.extend([
                ("PostToolUseFailure", None, "working"),
                ("StopFailure", None, "ready"),
                ("PreToolUse", Some("AskUserQuestion"), "waiting"),
                ("Elicitation", None, "waiting"),
                ("ElicitationResult", None, "working"),
            ]);
        }

        let mut hooks = serde_json::Map::new();
        for (event, matcher, status) in events {
            let script =
                format!("printf '%s\\n' {status} > \"$PROGRESSIVE_DELIVERY_AGENT_STATUS\" || :");
            if codex {
                let quoted = serde_json::to_string(&script).map_err(|error| error.to_string())?;
                command.arg("-c");
                command.arg(format!(
                    "hooks.{event}=[{{hooks=[{{type=\"command\",command={quoted}}}]}}]"
                ));
            } else {
                let mut group =
                    serde_json::json!({ "hooks": [{ "type": "command", "command": script }] });
                if let Some(matcher) = matcher {
                    group["matcher"] = serde_json::json!(matcher);
                }
                hooks.insert(event.into(), serde_json::json!([group]));
            }
        }
        if !codex {
            command.arg("--settings");
            command.arg(serde_json::json!({ "hooks": hooks }).to_string());
        }
        Ok(Self {
            file,
            stop: Arc::new(AtomicBool::new(false)),
        })
    }

    pub fn watch(&self, send: impl Fn(Status) -> bool + Send + 'static) -> Result<(), String> {
        let mut file = self.file.reopen().map_err(|error| error.to_string())?;
        let stop = Arc::clone(&self.stop);
        std::thread::spawn(move || {
            let mut previous = None;
            while !stop.load(Ordering::Relaxed) {
                let mut bytes = Vec::new();
                if file.seek(SeekFrom::Start(0)).is_ok()
                    && (&mut file).take(32).read_to_end(&mut bytes).is_ok()
                    && let Some(status) = parse(&bytes)
                    && previous != Some(status)
                {
                    if !send(status) {
                        break;
                    }
                    previous = Some(status);
                }
                std::thread::sleep(Duration::from_millis(150));
            }
        });
        Ok(())
    }
}

impl Drop for Monitor {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_only_complete_status_signals() {
        assert_eq!(parse(b"working\n"), Some(Status::Working));
        assert_eq!(parse(b"waiting\n"), Some(Status::Waiting));
        assert_eq!(parse(b"ready\n"), Some(Status::Ready));
        assert_eq!(parse(b"waiting"), None);
        assert_eq!(parse(b"waiting\nignored"), None);
    }

    #[test]
    fn monitor_delivers_status_written_to_its_local_file() {
        let mut command = CommandBuilder::new("claude");
        let monitor = Monitor::create(&mut command, false).unwrap();
        let (sender, receiver) = std::sync::mpsc::channel();
        monitor
            .watch(move |status| sender.send(status).is_ok())
            .unwrap();
        for (text, expected) in [
            (b"working\n".as_slice(), Status::Working),
            (b"waiting\n".as_slice(), Status::Waiting),
        ] {
            std::fs::write(monitor.file.path(), text).unwrap();
            assert_eq!(
                receiver.recv_timeout(Duration::from_secs(2)).unwrap(),
                expected
            );
        }
    }
}
