//! Messages the interface translates.
//!
//! The backend never writes user-facing prose: it names what happened with a code and its
//! parameters, and the frontend turns that into text in the user's language (`error.<code>` in
//! its catalogs). The value travels as an ordinary `String`, so every `Result<_, String>`,
//! `Vec<String>` or `Option<String>` that already reaches the frontend keeps its type; the
//! frontend recognises the marker and decodes it, and shows anything else (git's own output)
//! as it is.

use serde_json::{Map, Value, json};

/// Starts every coded message; the JSON `{ code, params, detail }` follows.
pub const MARKER: &str = "\u{1f}i18n:";

/// A coded message under construction. Convert it with `.into()` wherever a `String` is expected.
pub struct Message {
    code: &'static str,
    params: Map<String, Value>,
    detail: Option<String>,
}

/// Starts a message. `code` is a snake_case name that must exist as `error.<code>` in the catalogs.
pub fn message(code: &'static str) -> Message {
    Message { code, params: Map::new(), detail: None }
}

impl Message {
    /// A value the text mentions, as `{name}` in the catalog entry.
    pub fn param(mut self, name: &str, value: impl ToString) -> Self {
        self.params.insert(name.to_owned(), Value::String(value.to_string()));
        self
    }

    /// Raw text shown after the translated one, typically git's own output.
    pub fn detail(mut self, text: impl Into<String>) -> Self {
        let text = text.into();
        if !text.trim().is_empty() {
            self.detail = Some(text);
        }
        self
    }
}

impl From<Message> for String {
    fn from(message: Message) -> String {
        let mut value = json!({ "code": message.code, "params": message.params });
        if let Some(detail) = message.detail {
            value["detail"] = Value::String(detail);
        }
        format!("{MARKER}{value}")
    }
}

/// The code of a coded message, `None` for plain text. Lets tests assert on what happened, not on wording.
pub fn code_of(text: &str) -> Option<String> {
    let value: Value = serde_json::from_str(text.strip_prefix(MARKER)?).ok()?;
    value["code"].as_str().map(str::to_owned)
}

/// A parameter of a coded message.
pub fn param_of(text: &str, name: &str) -> Option<String> {
    let value: Value = serde_json::from_str(text.strip_prefix(MARKER)?).ok()?;
    value["params"][name].as_str().map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_coded_message_round_trips_its_code_and_parameters() {
        let text: String = message("remote_missing").param("name", "origin «x»").into();
        assert!(text.starts_with(MARKER));
        assert_eq!(code_of(&text).as_deref(), Some("remote_missing"));
        assert_eq!(param_of(&text, "name").as_deref(), Some("origin «x»"));
        assert_eq!(param_of(&text, "other"), None);
    }

    #[test]
    fn detail_is_kept_only_when_it_says_something() {
        let with: String = message("x").detail("fatal: boom").into();
        assert!(with.contains("fatal: boom"));
        let without: String = message("x").detail("  \n").into();
        assert!(!without.contains("detail"));
    }

    #[test]
    fn plain_text_has_no_code() {
        assert_eq!(code_of("fatal: not a git repository"), None);
        assert_eq!(code_of(&format!("{MARKER}not json")), None);
    }
}
