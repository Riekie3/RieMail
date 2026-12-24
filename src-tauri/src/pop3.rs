//! POP3: download mail, and delete it from the server once it is safely stored.
//!
//! Complete messages go straight into the account's data file, before anything is
//! deleted from the server.

use std::collections::HashSet;
use std::path::Path;
use std::time::Duration;

use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use serde::Serialize;
use tauri::Emitter;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;

use crate::imap::client::{build_tls_connector, extract_part, parse_received, ImapStream};
use crate::imap::types::{ImapConfig, ImapMessage};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
/// Longest wait for the server to send the next part of an answer.
const READ_TIMEOUT: Duration = Duration::from_secs(60);
/// Larger messages are left on the server.
const MAX_MESSAGE_BYTES: usize = 100 * 1024 * 1024;
const MAX_LINE_BYTES: usize = 1024 * 1024;
/// A batch stops growing here, so that it is not held in memory for long.
const MAX_BATCH_BYTES: usize = 25 * 1024 * 1024;

struct Session {
    stream: BufReader<ImapStream>,
}

impl Session {
    /// One line, without its CRLF.
    async fn line(&mut self) -> Result<Vec<u8>, String> {
        let mut line = Vec::new();
        loop {
            let chunk = tokio::time::timeout(READ_TIMEOUT, self.stream.fill_buf())
                .await
                .map_err(|_| "The mail server stopped answering".to_string())?
                .map_err(|e| format!("Lost the connection to the mail server: {e}"))?;
            if chunk.is_empty() {
                return Err("The mail server closed the connection".into());
            }
            let end = chunk.iter().position(|&b| b == b'\n');
            let taken = end.map_or(chunk.len(), |i| i + 1);
            line.extend_from_slice(&chunk[..taken]);
            self.stream.consume(taken);
            if line.len() > MAX_LINE_BYTES {
                return Err("The mail server sent a line that is too long".into());
            }
            if end.is_some() {
                while matches!(line.last(), Some(b'\n' | b'\r')) {
                    line.pop();
                }
                return Ok(line);
            }
        }
    }

    /// The first line of an answer. `Ok(Err(..))` is the server saying no.
    async fn status(&mut self) -> Result<Result<String, String>, String> {
        let line = String::from_utf8_lossy(&self.line().await?).into_owned();
        if let Some(rest) = line.strip_prefix("+OK") {
            Ok(Ok(rest.trim().to_string()))
        } else if let Some(rest) = line.strip_prefix("-ERR") {
            Ok(Err(rest.trim().to_string()))
        } else {
            Err("This does not look like a POP3 server".into())
        }
    }

    async fn send(&mut self, command: &str) -> Result<(), String> {
        let stream = self.stream.get_mut();
        stream
            .write_all(format!("{command}\r\n").as_bytes())
            .await
            .map_err(|e| format!("Could not send to the mail server: {e}"))?;
        stream.flush().await.map_err(|e| format!("Could not send to the mail server: {e}"))
    }

    async fn command(&mut self, command: &str) -> Result<Result<String, String>, String> {
        self.send(command).await?;
        self.status().await
    }

    /// The lines of a multi-line answer, after its status line.
    async fn body(&mut self) -> Result<Vec<u8>, String> {
        let mut data = Vec::new();
        loop {
            let line = self.line().await?;
            if line == b"." {
                return Ok(data);
            }
            // A line starting with a dot is sent with an extra one
            let line = line.strip_prefix(b".").unwrap_or(&line);
            data.extend_from_slice(line);
            data.extend_from_slice(b"\r\n");
            if data.len() > MAX_MESSAGE_BYTES * 2 {
                return Err("The mail server sent more than expected".into());
            }
        }
    }

    /// The numbered pairs of a LIST or UIDL answer.
    async fn listing(&mut self, command: &str) -> Result<Vec<(u32, String)>, String> {
        self.command(command)
            .await?
            .map_err(|e| format!("The mail server refused {command}: {e}"))?;
        let body = self.body().await?;
        Ok(String::from_utf8_lossy(&body)
            .lines()
            .filter_map(|l| {
                let mut parts = l.split_whitespace();
                Some((parts.next()?.parse().ok()?, parts.next()?.to_string()))
            })
            .collect())
    }

    async fn quit(mut self) -> Result<(), String> {
        self.command("QUIT").await?.map_err(|e| format!("The mail server reported: {e}"))?;
        Ok(())
    }
}

async fn tls(config: &ImapConfig, tcp: TcpStream) -> Result<ImapStream, String> {
    let connector = tokio_native_tls::TlsConnector::from(build_tls_connector(config.accept_invalid_certs)?);
    let stream = tokio::time::timeout(CONNECT_TIMEOUT, connector.connect(&config.host, tcp))
        .await
        .map_err(|_| format!("The secure connection to {} took too long", config.host))?
        .map_err(|e| format!("Could not make a secure connection to {}: {e}", config.host))?;
    Ok(ImapStream::Tls(stream))
}

/// Connect and sign in.
async fn connect(config: &ImapConfig) -> Result<Session, String> {
    for value in [&config.username, &config.password] {
        // A line break would end the command and start another
        if value.contains(['\r', '\n', '\0']) {
            return Err("The user name or password contains a line break".into());
        }
    }
    let tcp = tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect((config.host.as_str(), config.port)))
        .await
        .map_err(|_| format!("Connecting to {}:{} took too long", config.host, config.port))?
        .map_err(|e| format!("Could not connect to {}:{}: {e}", config.host, config.port))?;

    let stream = match config.security.as_str() {
        "tls" => tls(config, tcp).await?,
        "starttls" | "none" => ImapStream::Plain(tcp),
        other => return Err(format!("Unknown security mode: {other}")),
    };
    let mut session = Session { stream: BufReader::new(stream) };
    session.status().await?.map_err(|e| format!("The mail server refused the connection: {e}"))?;

    if config.security == "starttls" {
        session
            .command("STLS")
            .await?
            .map_err(|e| format!("The mail server does not offer STARTTLS: {e}"))?;
        // Anything already waiting was not sent over the secure connection
        if !session.stream.buffer().is_empty() {
            return Err("Unexpected data before the secure connection started".into());
        }
        let ImapStream::Plain(tcp) = session.stream.into_inner() else {
            return Err("Already secure".into());
        };
        session = Session { stream: BufReader::new(tls(config, tcp).await?) };
    }

    for command in [format!("USER {}", config.username), format!("PASS {}", config.password)] {
        session.command(&command).await?.map_err(|e| format!("Sign-in failed: {e}"))?;
    }
    Ok(session)
}

#[derive(Debug, Default)]
pub struct Downloaded {
    /// Unique ID and complete message, oldest first.
    pub messages: Vec<(String, Vec<u8>)>,
    /// New messages still waiting after this batch.
    pub remaining: usize,
    /// Everything on the server now, downloaded before or not.
    pub server_uidls: Vec<String>,
    pub problems: Vec<String>,
}

/// Download up to `limit` messages whose unique ID is not in `known`. `progress`
/// hears how many of the new messages are done, and how many there are.
pub async fn download(
    config: &ImapConfig,
    known: &HashSet<String>,
    limit: usize,
    progress: impl Fn(usize, usize) + Send,
) -> Result<Downloaded, String> {
    let mut session = connect(config).await?;
    let listed = session.listing("UIDL").await?;
    let sizes: std::collections::HashMap<u32, usize> = session
        .listing("LIST")
        .await?
        .into_iter()
        .filter_map(|(n, size)| Some((n, size.parse().ok()?)))
        .collect();

    let mut result = Downloaded {
        server_uidls: listed.iter().map(|(_, id)| id.clone()).collect(),
        ..Default::default()
    };
    let mut wanted = Vec::new();
    for (number, uidl) in listed.iter().filter(|(_, id)| !known.contains(id)) {
        if sizes.get(number).is_some_and(|&size| size > MAX_MESSAGE_BYTES) {
            result.problems.push("A message over 100 MB was left on the server".into());
        } else {
            wanted.push((*number, uidl.clone()));
        }
    }

    let mut bytes = 0;
    let mut taken = 0;
    progress(0, wanted.len());
    for (number, uidl) in &wanted {
        if taken >= limit || bytes >= MAX_BATCH_BYTES {
            break;
        }
        let answer = async {
            Ok::<_, String>(match session.command(&format!("RETR {number}")).await? {
                Ok(_) => Ok(session.body().await?),
                Err(e) => Err(e),
            })
        }
        .await;
        match answer {
            Ok(Ok(raw)) => {
                bytes += raw.len();
                result.messages.push((uidl.clone(), raw));
            }
            Ok(Err(e)) => result.problems.push(format!("The server could not send a message: {e}")),
            // Keep what has arrived; the rest is fetched next time
            Err(e) if !result.messages.is_empty() => {
                result.problems.push(e);
                return Ok(result);
            }
            Err(e) => return Err(e),
        }
        taken += 1;
        progress(taken, wanted.len());
    }
    result.remaining = wanted.len() - taken;
    let _ = session.quit().await;
    Ok(result)
}

/// Delete these messages from the server. Returns those that are now gone.
pub async fn delete(config: &ImapConfig, uidls: &HashSet<String>) -> Result<Vec<String>, String> {
    let mut session = connect(config).await?;
    let listed = session.listing("UIDL").await?;
    let present: HashSet<&String> = listed.iter().map(|(_, id)| id).collect();
    // Already gone counts as deleted
    let mut gone: Vec<String> = uidls.iter().filter(|id| !present.contains(id)).cloned().collect();

    let mut marked = Vec::new();
    for (number, uidl) in listed.iter().filter(|(_, id)| uidls.contains(id)) {
        if session.command(&format!("DELE {number}")).await?.is_ok() {
            marked.push(uidl.clone());
        }
    }
    // Deletions take effect only when the session ends properly
    session.quit().await?;
    gone.extend(marked);
    Ok(gone)
}

/// The ID under which a POP message is stored.
pub fn message_id(account_id: &str, uidl: &str) -> String {
    let hex: String = uidl.bytes().map(|b| format!("{b:02x}")).collect();
    format!("pop-{account_id}-{hex}")
}

#[derive(Debug, Serialize)]
pub struct PopMessage {
    pub id: String,
    pub uidl: String,
    pub message: ImapMessage,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PopFetchResult {
    pub messages: Vec<PopMessage>,
    pub remaining: usize,
    pub server_uidls: Vec<String>,
    pub problems: Vec<String>,
}

#[tauri::command]
pub async fn pop3_test_connection(config: ImapConfig) -> Result<String, String> {
    let mut session = connect(&config).await?;
    session
        .listing("UIDL")
        .await
        .map_err(|e| format!("{e}. RieMail needs a server that supports UIDL."))?;
    session.quit().await?;
    Ok("Connection successful".into())
}

#[tauri::command]
pub async fn pop3_fetch(
    app: tauri::AppHandle,
    config: ImapConfig,
    data_file: String,
    account_id: String,
    known_uidls: Vec<String>,
    limit: usize,
) -> Result<PopFetchResult, String> {
    // Nothing is downloaded that there is nowhere to keep
    if !Path::new(&data_file).is_file() {
        return Err(format!("The data file {data_file} cannot be found."));
    }
    let known: HashSet<String> = known_uidls.into_iter().collect();
    let app_events = app.clone();
    let account = account_id.clone();
    let downloaded = download(&config, &known, limit.clamp(1, 100), move |done, total| {
        let state = serde_json::json!({ "accountId": account, "done": done, "total": total });
        // Only for the status bar: a download does not fail for want of it
        let _ = app_events.emit("pop3-progress", state);
    })
    .await?;

    let mut problems = downloaded.problems;
    let mut messages = Vec::new();
    let mut raw = Vec::new();
    for (uidl, bytes) in downloaded.messages {
        let id = message_id(&account_id, &uidl);
        match parse_received(&bytes) {
            Ok(message) => {
                raw.push((id.clone(), bytes));
                messages.push(PopMessage { id, uidl, message });
            }
            Err(e) => problems.push(e),
        }
    }
    crate::data_file::store_raw(&app, Path::new(&data_file), &account_id, &raw).await?;

    Ok(PopFetchResult {
        messages,
        remaining: downloaded.remaining,
        server_uidls: downloaded.server_uidls,
        problems,
    })
}

#[tauri::command]
pub async fn pop3_delete(config: ImapConfig, uidls: Vec<String>) -> Result<Vec<String>, String> {
    delete(&config, &uidls.into_iter().collect()).await
}

/// Sent mail and drafts, as base64url: parsed, and kept whole in the data file
/// when there is one.
#[tauri::command]
pub async fn pop3_store(
    app: tauri::AppHandle,
    data_file: Option<String>,
    account_id: String,
    id: String,
    raw: String,
) -> Result<ImapMessage, String> {
    let bytes = URL_SAFE_NO_PAD
        .decode(raw.trim_end_matches('='))
        .map_err(|e| e.to_string())?;
    let message = parse_received(&bytes)?;
    if let Some(path) = data_file {
        // Without it the message is still listed, only its attachments are not kept
        if let Err(e) = crate::data_file::store_raw(&app, Path::new(&path), &account_id, &[(id, bytes)]).await {
            log::warn!("Could not keep a copy in {path}: {e}");
        }
    }
    Ok(message)
}

/// An attachment of a stored POP message, as base64.
#[tauri::command]
pub async fn pop3_attachment(
    app: tauri::AppHandle,
    data_file: String,
    account_id: String,
    message_id: String,
    part_id: String,
) -> Result<String, String> {
    let raw = crate::data_file::load_raw(&app, Path::new(&data_file), &account_id, &message_id).await?;
    Ok(STANDARD.encode(extract_part(&raw, &part_id)?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    /// A server holding these messages. It reports the commands it was sent.
    async fn server(
        messages: &'static [(&'static str, &'static str)],
    ) -> (ImapConfig, tokio::sync::mpsc::UnboundedReceiver<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (seen, commands) = tokio::sync::mpsc::unbounded_channel();
        tokio::spawn(async move {
            while let Ok((socket, _)) = listener.accept().await {
                let mut socket = BufReader::new(socket);
                socket.get_mut().write_all(b"+OK ready\r\n").await.unwrap();
                let mut line = String::new();
                while socket.read_line(&mut line).await.unwrap_or(0) > 0 {
                    let command = line.trim().to_string();
                    line.clear();
                    let _ = seen.send(command.clone());
                    let number = |c: &str| c.rsplit(' ').next().unwrap().parse::<usize>().unwrap();
                    let answer = match command.split(' ').next().unwrap() {
                        "PASS" if command != "PASS right" => "-ERR wrong password\r\n".to_string(),
                        "UIDL" => list(messages.iter().map(|m| m.0.to_string())),
                        "LIST" => list(messages.iter().map(|m| m.1.len().to_string())),
                        "RETR" => format!("+OK\r\n{}\r\n.\r\n", messages[number(&command) - 1].1),
                        _ => "+OK\r\n".to_string(),
                    };
                    socket.get_mut().write_all(answer.as_bytes()).await.unwrap();
                }
            }
        });
        let config = ImapConfig {
            host: "127.0.0.1".into(),
            port,
            security: "none".into(),
            username: "me".into(),
            password: "right".into(),
            auth_method: "password".into(),
            accept_invalid_certs: false,
        };
        (config, commands)
    }

    fn list(items: impl Iterator<Item = String>) -> String {
        let lines: String = items.enumerate().map(|(i, v)| format!("{} {v}\r\n", i + 1)).collect();
        format!("+OK\r\n{lines}.\r\n")
    }

    fn drain(commands: &mut tokio::sync::mpsc::UnboundedReceiver<String>) -> Vec<String> {
        std::iter::from_fn(|| commands.try_recv().ok()).collect()
    }

    const MAIL: &[(&str, &str)] = &[
        ("a1", "Subject: One\r\n\r\nfirst"),
        ("b2", "Subject: Two\r\n\r\n..a line that starts with a dot"),
        ("c3", "Subject: Three\r\n\r\nthird"),
    ];

    #[tokio::test]
    async fn downloads_only_new_mail_in_batches() {
        let (config, mut commands) = server(MAIL).await;

        let seen = std::sync::Mutex::new(Vec::new());
        let got = download(&config, &HashSet::from(["a1".to_string()]), 1, |done, total| {
            seen.lock().unwrap().push((done, total))
        })
        .await
        .unwrap();
        assert_eq!(*seen.lock().unwrap(), [(0, 2), (1, 2)]);

        assert_eq!(got.messages.len(), 1);
        assert_eq!(got.messages[0].0, "b2");
        assert_eq!(got.messages[0].1, b"Subject: Two\r\n\r\n.a line that starts with a dot\r\n");
        assert_eq!(got.remaining, 1);
        assert_eq!(got.server_uidls, ["a1", "b2", "c3"]);
        let sent = drain(&mut commands);
        assert!(!sent.iter().any(|c| c.starts_with("DELE")));
        assert_eq!(sent.last().unwrap(), "QUIT");
    }

    #[tokio::test]
    async fn deletes_by_unique_id_and_ends_the_session() {
        let (config, mut commands) = server(MAIL).await;

        let gone = delete(&config, &HashSet::from(["c3".to_string(), "old".to_string()])).await.unwrap();

        assert_eq!(gone, ["old", "c3"]);
        let sent = drain(&mut commands);
        assert_eq!(&sent[sent.len() - 2..], ["DELE 3", "QUIT"]);
    }

    #[tokio::test]
    async fn refuses_a_wrong_password_and_line_breaks() {
        let (mut config, mut commands) = server(MAIL).await;
        config.password = "wrong".into();
        assert!(download(&config, &HashSet::new(), 10, |_, _| {}).await.unwrap_err().contains("wrong password"));

        drain(&mut commands);
        config.password = "right\r\nDELE 1".into();
        assert!(download(&config, &HashSet::new(), 10, |_, _| {}).await.unwrap_err().contains("line break"));
        assert!(drain(&mut commands).is_empty());
    }

    #[test]
    fn message_ids_are_safe_to_use_anywhere() {
        assert_eq!(message_id("acc", "a/?#"), "pop-acc-612f3f23");
    }
}
