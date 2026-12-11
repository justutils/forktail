//! Tokens of the Git providers: saved in the system keyring, with environment variables and `gh` as fallback.
use crate::collaboration::Provider;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    io::Write,
    process::{Command, Stdio},
    sync::{LazyLock, Mutex},
};

const SERVICE: &str = "app.progressivedelivery.desktop";
const PROVIDERS: [Provider; 3] = [Provider::GitHub, Provider::Bitbucket, Provider::GitLab];

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct Credential {
    pub token: String,
    /// Only for Atlassian API tokens, which authenticate together with the account email.
    #[serde(default)]
    pub email: Option<String>,
}

impl Credential {
    /// Line of curl's configuration (read from stdin) that authenticates a request.
    /// Both values are limited to characters that cannot break out of the quotes.
    pub fn curl_config(&self) -> String {
        match &self.email {
            Some(email) => format!("user = \"{email}:{}\"", self.token),
            None => format!("header = \"Authorization: Bearer {}\"", self.token),
        }
    }
}

fn valid_token(value: &str) -> bool {
    !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"._~+/=-".contains(&byte))
}

fn valid_email(value: &str) -> bool {
    value.contains('@') && value.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"._%+-@".contains(&byte))
}

fn key(provider: Provider) -> &'static str {
    match provider {
        Provider::GitHub => "github",
        Provider::Bitbucket => "bitbucket",
        Provider::GitLab => "gitlab",
    }
}

fn parse_provider(name: &str) -> Result<Provider, String> {
    PROVIDERS.into_iter().find(|&provider| key(provider) == name).ok_or("Provider non valido.".into())
}

/// Keyring reads are remembered: pipelines are polled often and each read goes through D-Bus.
static SAVED: LazyLock<Mutex<HashMap<&'static str, Option<Credential>>>> = LazyLock::new(Default::default);

fn entry(provider: Provider) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, key(provider)).map_err(keyring_error)
}

fn keyring_error(error: keyring::Error) -> String {
    format!("Portachiavi di sistema non disponibile: {error}")
}

fn saved(provider: Provider) -> Result<Option<Credential>, String> {
    if let Some(known) = SAVED.lock().map_err(|error| error.to_string())?.get(key(provider)) {
        return Ok(known.clone());
    }
    let value = match entry(provider)?.get_password() {
        Ok(text) => serde_json::from_str::<Credential>(&text).ok(),
        Err(keyring::Error::NoEntry) => None,
        Err(error) => return Err(keyring_error(error)),
    };
    SAVED.lock().map_err(|error| error.to_string())?.insert(key(provider), value.clone());
    Ok(value)
}

fn from_environment(provider: Provider) -> Option<(Credential, &'static str)> {
    let names: &[&str] = match provider {
        Provider::GitHub => &["GH_TOKEN", "GITHUB_TOKEN"],
        Provider::Bitbucket => &["BITBUCKET_ACCESS_TOKEN"],
        Provider::GitLab => &["GITLAB_TOKEN"],
    };
    names.iter().find_map(|&name| {
        let token = std::env::var(name).ok().filter(|value| valid_token(value))?;
        Some((Credential { token, email: None }, name))
    })
}

fn from_gh() -> Option<Credential> {
    let output = Command::new("gh").args(["auth", "token", "--hostname", "github.com"]).output().ok()?;
    let token = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    (output.status.success() && valid_token(&token)).then_some(Credential { token, email: None })
}

/// Where a credential comes from, in order of precedence.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Source {
    Saved,
    Environment,
    Gh,
}

fn lookup(provider: Provider) -> Option<(Credential, Source, Option<String>)> {
    if let Ok(Some(credential)) = saved(provider) {
        let email = credential.email.clone();
        return Some((credential, Source::Saved, email));
    }
    if let Some((credential, name)) = from_environment(provider) {
        return Some((credential, Source::Environment, Some(name.into())));
    }
    if provider == Provider::GitHub {
        return from_gh().map(|credential| (credential, Source::Gh, None));
    }
    None
}

/// Credential to use for the provider's API, if any.
pub fn resolve(provider: Provider) -> Option<Credential> {
    lookup(provider).map(|(credential, _, _)| credential)
}

#[derive(Serialize)]
pub struct Account {
    pub provider: &'static str,
    pub source: Option<Source>,
    /// Environment variable name, or the saved Bitbucket email. Never the token.
    pub detail: Option<String>,
}

#[derive(Serialize)]
pub struct Accounts {
    pub accounts: Vec<Account>,
    pub keyring_error: Option<String>,
}

pub fn list() -> Accounts {
    let keyring_error = saved(Provider::GitHub).err();
    let accounts = PROVIDERS
        .into_iter()
        .map(|provider| {
            let found = lookup(provider);
            Account {
                provider: key(provider),
                detail: found.as_ref().and_then(|(_, _, detail)| detail.clone()),
                source: found.map(|(_, source, _)| source),
            }
        })
        .collect();
    Accounts { accounts, keyring_error }
}

#[derive(Debug, PartialEq)]
enum Check {
    Accepted(Option<String>),
    Rejected,
    Unknown,
}

fn interpret(status: u16, body: &str) -> Check {
    match status {
        200 => {
            let data: Value = serde_json::from_str(body).unwrap_or_default();
            let name = ["login", "username", "display_name"]
                .iter()
                .find_map(|field| data.get(field).and_then(Value::as_str));
            Check::Accepted(name.map(str::to_owned))
        }
        // Recognised, but not allowed to read the user profile: fine for scoped tokens.
        403 => Check::Accepted(None),
        401 => Check::Rejected,
        _ => Check::Unknown,
    }
}

/// Authenticated GET on a provider API: status code and body. The credential goes through stdin.
pub(crate) fn get(url: &str, credential: &Credential) -> Result<(u16, String), String> {
    request(url, credential, None)
}

pub(crate) fn publication_credential(provider: Provider) -> Option<Credential> {
    if provider == Provider::GitHub && let Some(credential) = from_gh() {
        return Some(credential);
    }
    resolve(provider)
}

pub(crate) fn request(url: &str, credential: &Credential, payload: Option<&Value>) -> Result<(u16, String), String> {
    request_method(if payload.is_some() { "POST" } else { "GET" }, url, credential, payload)
}

pub(crate) fn request_method(method: &str, url: &str, credential: &Credential, payload: Option<&Value>) -> Result<(u16, String), String> {
    let run = || -> std::io::Result<String> {
        let mut command = Command::new("curl");
        command.args(["--request", method]);
        let body = if let Some(payload) = payload {
            let mut file = tempfile::NamedTempFile::new()?;
            serde_json::to_writer(&mut file, payload)?;
            command.args(["--header", "Content-Type: application/json", "--data-binary"])
                .arg(format!("@{}", file.path().display()));
            Some(file)
        } else {
            None
        };
        let mut child = command.args(["--disable", "--silent", "--max-time", "20", "--max-filesize", "16777216", "--proto", "=https"])
            .args(["--user-agent", "Forktail", "--write-out", "\n%{http_code}", "--config", "-", url])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        if let Some(mut stdin) = child.stdin.take() {
            writeln!(stdin, "{}", credential.curl_config())?;
        }
        let output = child.wait_with_output()?;
        drop(body);
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    };
    let output = run().map_err(|error| format!("Impossibile avviare curl: {error}"))?;
    let (body, status) = output.rsplit_once('\n').unwrap_or(("", &output));
    match status.trim().parse() {
        Ok(0) | Err(_) => Err("Il provider non è raggiungibile.".into()),
        Ok(status) => Ok((status, body.to_owned())),
    }
}

fn check(provider: Provider, credential: &Credential) -> Check {
    let url = match provider {
        Provider::GitHub => "https://api.github.com/user",
        Provider::Bitbucket => "https://api.bitbucket.org/2.0/user",
        Provider::GitLab => "https://gitlab.com/api/v4/user",
    };
    get(url, credential).map_or(Check::Unknown, |(status, body)| interpret(status, &body))
}

fn credential(provider: Provider, token: &str, email: &str) -> Result<Credential, String> {
    let (token, email) = (token.trim(), email.trim());
    if !valid_token(token) {
        return Err("Il token contiene caratteri non ammessi o è vuoto.".into());
    }
    let email = (provider == Provider::Bitbucket && !email.is_empty()).then(|| email.to_owned());
    if email.as_deref().is_some_and(|email| !valid_email(email)) {
        return Err("Email non valida.".into());
    }
    Ok(Credential { token: token.into(), email })
}

/// Verifies the token with the provider and saves it. A rejected token is not saved.
pub fn save(provider: &str, token: &str, email: &str) -> Result<String, String> {
    let provider = parse_provider(provider)?;
    let credential = credential(provider, token, email)?;
    let message = match check(provider, &credential) {
        Check::Rejected if provider == Provider::Bitbucket && credential.email.is_none() => {
            return Err("Bitbucket rifiuta il token. Per un API token Atlassian serve anche l’email dell’account.".into());
        }
        Check::Rejected => return Err("Il provider rifiuta queste credenziali: controlla il token e che non sia scaduto.".into()),
        Check::Accepted(Some(name)) => format!("Collegato come {name}."),
        Check::Accepted(None) => "Token accettato e salvato.".into(),
        Check::Unknown => "Token salvato, ma non è stato possibile verificarlo ora.".into(),
    };
    let text = serde_json::to_string(&credential).map_err(|error| error.to_string())?;
    entry(provider)?.set_password(&text).map_err(keyring_error)?;
    SAVED.lock().map_err(|error| error.to_string())?.insert(key(provider), Some(credential));
    Ok(message)
}

pub fn remove(provider: &str) -> Result<(), String> {
    let provider = parse_provider(provider)?;
    match entry(provider)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => {}
        Err(error) => return Err(keyring_error(error)),
    }
    SAVED.lock().map_err(|error| error.to_string())?.insert(key(provider), None);
    Ok(())
}

// These tests never touch the real keyring or the network.
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credentials_are_validated_and_sent_as_expected() {
        let personal = credential(Provider::Bitbucket, " ATATT_x=1 ", "me@example.invalid").unwrap();
        assert_eq!(personal.curl_config(), "user = \"me@example.invalid:ATATT_x=1\"");
        let access = credential(Provider::GitHub, "abc", "ignored@example.invalid").unwrap();
        assert_eq!(access.curl_config(), "header = \"Authorization: Bearer abc\"");
        assert!(credential(Provider::GitHub, "a\"b", "").is_err());
        assert!(credential(Provider::GitHub, "", "").is_err());
        assert!(credential(Provider::Bitbucket, "abc", "me\"@x").is_err());
    }

    #[test]
    fn provider_answers_are_interpreted() {
        assert_eq!(interpret(200, "{\"login\":\"me\"}"), Check::Accepted(Some("me".into())));
        assert_eq!(interpret(403, "{}"), Check::Accepted(None));
        assert_eq!(interpret(401, ""), Check::Rejected);
        assert_eq!(interpret(500, ""), Check::Unknown);
    }
}
