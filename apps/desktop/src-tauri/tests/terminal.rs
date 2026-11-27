use progressive_delivery_desktop::terminal::Session;
use std::sync::mpsc;
use std::time::Duration;

#[test]
fn terminal_starts_in_repository_and_receives_input() {
    let (sender, receiver) = mpsc::channel();
    let directory = std::env::temp_dir();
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
