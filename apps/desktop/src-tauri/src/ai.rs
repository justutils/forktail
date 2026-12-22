//! Detection of the AI tools the app can use (agent CLIs and a local Ollama).

use crate::history::run_git;
use serde::Serialize;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

#[derive(Serialize)]
pub struct Provider {
    pub id: &'static str,
    pub name: &'static str,
    /// Executable found on PATH, if any.
    pub path: Option<String>,
    /// Whether the provider sends code to a remote service.
    pub cloud: bool,
}

const KNOWN: [(&str, &str, &str, bool); 4] = [
    ("claude", "Claude Code", "claude", true),
    ("codex", "Codex", "codex", true),
    ("cursor", "Cursor", "cursor-agent", true),
    ("ollama", "Ollama (locale)", "ollama", false),
];

pub(crate) fn find(program: &str, search: &str) -> Option<PathBuf> {
    let names: Vec<String> = if cfg!(windows) {
        vec![format!("{program}.exe"), format!("{program}.cmd"), program.to_owned()]
    } else {
        vec![program.to_owned()]
    };
    std::env::split_paths(search)
        .flat_map(|dir| names.iter().map(move |name| dir.join(name)))
        .find(|candidate| is_executable(candidate))
}

fn is_executable(path: &Path) -> bool {
    let Ok(metadata) = path.metadata() else { return false };
    if !metadata.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

pub fn detect_in(search: &str) -> Vec<Provider> {
    KNOWN
        .iter()
        .map(|&(id, name, program, cloud)| Provider {
            id,
            name,
            path: find(program, search).map(|path| path.display().to_string()),
            cloud,
        })
        .collect()
}

pub fn detect() -> Vec<Provider> {
    detect_in(&std::env::var("PATH").unwrap_or_default())
}

const MAX_DIFF: usize = 40_000;
const TIMEOUT: Duration = Duration::from_secs(120);

/// Prompt asking for a commit message in the style of the repository's history.
pub fn commit_prompt(recent: &str, stat: &str, diff: &str) -> String {
    let mut diff = diff.to_owned();
    if diff.len() > MAX_DIFF {
        let mut cut = MAX_DIFF;
        while !diff.is_char_boundary(cut) {
            cut -= 1;
        }
        diff.truncate(cut);
        diff.push_str("\n[… diff truncated …]\n");
    }
    format!(
        "You write git commit messages. Write one for the staged changes below.\n\
         Match the language, tone and format of the repository's recent commit subjects \
         (for example Conventional Commits, if they use them).\n\
         Subject line: at most 72 characters, imperative mood. Add a short body only if it helps a reviewer.\n\
         Reply with the commit message only: no quotes, no code fences, no explanations.\n\n\
         Recent commit subjects:\n{recent}\n\nStaged changes summary:\n{stat}\nDiff:\n{diff}"
    )
}

/// Removes code fences, surrounding quotes and blank edges from a model reply.
pub fn clean_message(reply: &str) -> String {
    let mut text = reply.trim();
    if text.starts_with("```") {
        text = text.trim_start_matches('`');
        text = text.split_once('\n').map(|(_, rest)| rest).unwrap_or("");
        text = text.trim_end().trim_end_matches('`').trim();
    }
    for quote in ['"', '\'', '«', '“'] {
        let close = match quote { '«' => '»', '“' => '”', other => other };
        if text.starts_with(quote) && text.ends_with(close) && text.len() > 1 {
            text = text[quote.len_utf8()..text.len() - close.len_utf8()].trim();
        }
    }
    text.to_owned()
}

fn run(program: &Path, args: &[&str], input: &str, cwd: &Path) -> Result<String, String> {
    let mut child = crate::system_env::command(program)
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| crate::i18n::message("program_start_failed").param("program", program.display()).param("error", error))?;
    let mut stdin = child.stdin.take().ok_or(crate::i18n::message("ai_no_input"))?;
    let input = input.to_owned();
    let writer = std::thread::spawn(move || stdin.write_all(input.as_bytes()));
    let mut stdout = child.stdout.take().ok_or(crate::i18n::message("ai_no_output"))?;
    let mut stderr = child.stderr.take().ok_or(crate::i18n::message("ai_no_output"))?;
    let reader = std::thread::spawn(move || {
        let mut text = String::new();
        let _ = stdout.read_to_string(&mut text);
        text
    });
    let errors = std::thread::spawn(move || {
        let mut text = String::new();
        let _ = stderr.read_to_string(&mut text);
        text
    });
    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|error| error.to_string())? {
            break status;
        }
        if started.elapsed() > TIMEOUT {
            let _ = child.kill();
            let _ = child.wait();
            return Err(crate::i18n::message("ai_timeout").into());
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    let _ = writer.join();
    let output = reader.join().unwrap_or_default();
    let errors = errors.join().unwrap_or_default();
    if !status.success() {
        let detail = errors.trim();
        return Err(if detail.is_empty() { crate::i18n::message("ai_exited").param("status", status).into() } else { detail.chars().take(2000).collect() });
    }
    Ok(output)
}

/// Model names and effort levels go on the command line: accept only plain tokens.
pub fn check_token(value: &str) -> Result<(), String> {
    if value.is_empty()
        || value.starts_with('-')
        || !value.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '-' | '/'))
    {
        return Err(crate::i18n::message("ai_value_invalid").param("value", value).into());
    }
    Ok(())
}

/// Command-line options selecting model and effort for an agent CLI.
pub fn model_args(provider: &str, model: Option<&str>, effort: Option<&str>) -> Result<Vec<String>, String> {
    let mut args = Vec::new();
    if let Some(model) = model.filter(|value| !value.is_empty()) {
        check_token(model)?;
        match provider {
            "claude" | "cursor" => args.extend(["--model".into(), model.to_owned()]),
            "codex" => args.extend(["-m".into(), model.to_owned()]),
            _ => {}
        }
    }
    if let Some(effort) = effort.filter(|value| !value.is_empty()) {
        if !matches!(effort, "minimal" | "low" | "medium" | "high" | "xhigh" | "max") {
            return Err(crate::i18n::message("ai_effort_invalid").into());
        }
        match provider {
            "claude" => args.extend(["--effort".into(), effort.to_owned()]),
            "codex" => args.extend(["-c".into(), format!("model_reasoning_effort=\"{effort}\"")]),
            _ => {}
        }
    }
    Ok(args)
}

/// Asks `provider` for a commit message describing the staged changes.
pub fn suggest_commit_message(path: &Path, provider: &str, model: &str, effort: &str) -> Result<String, String> {
    let diff = run_git(path, &["diff", "--cached", "--no-color", "--no-ext-diff"])?;
    if diff.trim().is_empty() {
        return Err(crate::i18n::message("ai_nothing_staged").into());
    }
    let stat = run_git(path, &["diff", "--cached", "--stat"]).unwrap_or_default();
    let recent = run_git(path, &["log", "-n", "15", "--format=%s"]).unwrap_or_default();
    let prompt = commit_prompt(recent.trim(), &stat, &diff);
    let search = std::env::var("PATH").unwrap_or_default();
    let find_tool = |name: &str| find(name, &search).ok_or_else(|| crate::i18n::message("ai_not_in_path").param("name", name));
    let scratch = std::env::temp_dir();
    let reply = match provider {
        "claude" => {
            let mut args: Vec<String> = ["-p", "--tools", "", "--no-session-persistence", "--output-format", "text"].map(String::from).to_vec();
            args.extend(model_args("claude", Some(model), Some(effort))?);
            run(&find_tool("claude")?, &args.iter().map(String::as_str).collect::<Vec<_>>(), &prompt, &scratch)?
        }
        "codex" => {
            let file = scratch.join(format!("pd-commit-message-{}.txt", std::process::id()));
            let target = file.display().to_string();
            let mut args: Vec<String> = ["exec", "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only", "-o"].map(String::from).to_vec();
            args.push(target.clone());
            args.extend(model_args("codex", Some(model), Some(effort))?);
            args.push("-".into());
            run(&find_tool("codex")?, &args.iter().map(String::as_str).collect::<Vec<_>>(), &prompt, &scratch)?;
            let text = std::fs::read_to_string(&file).map_err(|error| error.to_string())?;
            let _ = std::fs::remove_file(&file);
            text
        }
        // Ask mode is read-only; the prompt goes as an argument and the scratch dir is the workspace.
        "cursor" => {
            let workspace = scratch.display().to_string();
            let mut args: Vec<String> = ["-p", "--mode", "ask", "--output-format", "text", "--trust", "--workspace"].map(String::from).to_vec();
            args.push(workspace);
            args.extend(model_args("cursor", Some(model), None)?);
            args.push(prompt.clone());
            run(&find_tool("cursor-agent")?, &args.iter().map(String::as_str).collect::<Vec<_>>(), "", &scratch)?
        }
        "ollama" => {
            if model.trim().is_empty() || model.starts_with('-') {
                return Err(crate::i18n::message("ai_ollama_model_invalid").into());
            }
            run(&find_tool("ollama")?, &["run", model.trim()], &prompt, &scratch)?
        }
        _ => return Err(crate::i18n::message("ai_unsupported").into()),
    };
    let message = clean_message(&reply);
    if message.is_empty() {
        return Err(crate::i18n::message("ai_no_message").into());
    }
    Ok(message)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_only_executables_on_the_search_path() {
        let dir = std::env::temp_dir().join(format!("pd-ai-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let tool = dir.join("codex");
        std::fs::write(&tool, "#!/bin/sh\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&tool, std::fs::Permissions::from_mode(0o755)).unwrap();
            std::fs::write(dir.join("ollama"), "not executable").unwrap();
        }
        let found = detect_in(dir.to_str().unwrap());
        let by_id = |id: &str| found.iter().find(|provider| provider.id == id).unwrap();
        assert!(by_id("codex").path.is_some());
        assert!(by_id("claude").path.is_none());
        #[cfg(unix)]
        assert!(by_id("ollama").path.is_none());
        assert!(!by_id("ollama").cloud);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn replies_are_cleaned_and_prompts_are_bounded() {
        assert_eq!(clean_message("```\nfeat: add x\n\nbody\n```"), "feat: add x\n\nbody");
        assert_eq!(clean_message("  \"fix: y\"\n"), "fix: y");
        assert_eq!(clean_message("«Aggiorna il README»"), "Aggiorna il README");
        let prompt = commit_prompt("feat: a", " 1 file changed", &"x".repeat(MAX_DIFF + 500));
        assert!(prompt.contains("diff truncated"));
        assert!(prompt.len() < MAX_DIFF + 2_000);
    }

    #[test]
    fn model_and_effort_become_cli_options() {
        assert_eq!(model_args("claude", Some("haiku"), Some("low")).unwrap(), ["--model", "haiku", "--effort", "low"]);
        assert_eq!(model_args("codex", None, Some("medium")).unwrap(), ["-c", "model_reasoning_effort=\"medium\""]);
        assert_eq!(model_args("cursor", Some("auto"), Some("low")).unwrap(), ["--model", "auto"]);
        assert!(model_args("claude", Some("--dangerous"), None).is_err());
        assert!(model_args("claude", Some("haiku; rm"), None).is_err());
        assert!(model_args("codex", None, Some("extreme")).is_err());
    }

    #[test]
    fn runs_a_tool_with_the_prompt_on_stdin() {
        #[cfg(unix)]
        {
            let output = run(Path::new("/bin/cat"), &[], "hello", &std::env::temp_dir()).unwrap();
            assert_eq!(output, "hello");
            assert!(run(Path::new("/bin/sh"), &["-c", "echo boom >&2; exit 3"], "", &std::env::temp_dir()).unwrap_err().contains("boom"));
        }
    }
}
