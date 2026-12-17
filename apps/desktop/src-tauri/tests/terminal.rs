use progressive_delivery_desktop::terminal::Session;
use std::sync::mpsc;
use std::time::Duration;

#[cfg(unix)]
#[test]
fn terminal_starts_in_repository_and_receives_input() {
    let (sender, receiver) = mpsc::channel();
    let directory = std::env::temp_dir().canonicalize().unwrap();
    let mut session = Session::open(&directory, "/bin/sh", move |bytes| {
        sender.send(bytes).is_ok()
    })
    .unwrap();
    session.resize(72, 24).unwrap();
    session
        .write("stty size; pwd; printf '%s%s\\n' PTY_ OK\n")
        .unwrap();
    let mut output = String::new();
    while !output.contains("PTY_OK") {
        let bytes = receiver.recv_timeout(Duration::from_secs(2)).unwrap();
        output.push_str(&String::from_utf8_lossy(&bytes.unwrap()));
    }
    assert!(output.contains("24 72"));
    assert!(output.contains(directory.to_str().unwrap()));
    session.write("exit\n").unwrap();
    loop {
        if receiver
            .recv_timeout(Duration::from_secs(2))
            .unwrap()
            .is_none()
        {
            break;
        }
    }
}

#[cfg(windows)]
#[test]
fn terminal_opens_cmd_and_runs_a_command() {
    let (sender, receiver) = mpsc::channel();
    let directory = tempfile::tempdir().unwrap();
    let shell = std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".into());
    let mut session = Session::open(directory.path(), &shell, move |bytes| {
        sender.send(bytes).is_ok()
    })
    .unwrap();
    session.resize(72, 24).unwrap();
    session.write("set PD_PTY_TEST=PTY_\r").unwrap();
    session.write("echo %PD_PTY_TEST%OK\r").unwrap();
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    let mut output = String::new();
    let mut answered = false;
    while !output.contains("PTY_OK") {
        let bytes = receiver
            .recv_timeout(deadline.saturating_duration_since(std::time::Instant::now()))
            .unwrap_or_else(|_| panic!("no PTY_OK before the deadline, output so far: {output:?}"))
            .unwrap();
        output.push_str(&String::from_utf8_lossy(&bytes));
        // ConPTY is created to inherit the cursor: it asks for the cursor position and shows
        // nothing until the terminal answers, as xterm.js does in the app.
        if !answered && output.contains("\x1b[6n") {
            session.write("\x1b[1;1R").unwrap();
            answered = true;
        }
    }
    assert!(
        output
            .to_lowercase()
            .contains(&directory.path().display().to_string().to_lowercase())
    );
    session.write("exit\r").unwrap();
}
