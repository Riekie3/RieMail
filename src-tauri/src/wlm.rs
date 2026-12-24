//! Reading a Windows Live Mail storage folder: one folder per account, holding an
//! `account{...}.oeaccount` settings file and a folder of `.eml` files for each
//! mail folder. Saved passwords are locked to the old PC and are never read.

use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;

use crate::imap::client::parse_received_dated;
use crate::imap::types::ImapMessage;

const MAX_MESSAGE_BYTES: u64 = 100 * 1024 * 1024;
const MAX_FOLDER_DEPTH: usize = 8;
/// Mail kept by Windows Live Mail itself, not belonging to any account.
const LOCAL_FOLDERS: &str = "Storage Folders";

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    /// Relative to the storage folder.
    pub path: String,
    /// Within its account, with "/" between levels.
    pub name: String,
    pub messages: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub name: String,
    pub email: String,
    pub display_name: String,
    /// "pop3" or "imap".
    pub kind: String,
    pub username: String,
    pub incoming_host: String,
    pub incoming_port: u16,
    pub incoming_security: String,
    pub smtp_host: String,
    pub smtp_port: u16,
    pub smtp_security: String,
    /// When Windows Live Mail deleted mail from the server; null for never.
    pub delete_after_days: Option<u32>,
    pub folders: Vec<Folder>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Scan {
    pub accounts: Vec<Account>,
    pub local_folders: Vec<Folder>,
}

/// The text of the XML element, from a file this simple enough not to need a parser.
fn element(xml: &str, tag: &str) -> Option<String> {
    let start = xml.find(&format!("<{tag} ")).or_else(|| xml.find(&format!("<{tag}>")))?;
    let body = start + xml[start..].find('>')? + 1;
    let end = body + xml[body..].find(&format!("</{tag}>"))?;
    Some(
        xml[body..end]
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&apos;", "'")
            .replace("&amp;", "&"),
    )
}

fn number(xml: &str, tag: &str) -> Option<u32> {
    u32::from_str_radix(element(xml, tag)?.trim(), 16).ok()
}

/// The settings files are UTF-16 with a byte order mark.
fn text(bytes: &[u8]) -> String {
    match bytes {
        [0xFF, 0xFE, rest @ ..] => {
            let units: Vec<u16> = rest.as_chunks::<2>().0.iter().map(|b| u16::from_le_bytes(*b)).collect();
            String::from_utf16_lossy(&units)
        }
        _ => String::from_utf8_lossy(bytes).into_owned(),
    }
}

fn security(secure: bool, port: u16) -> String {
    match (secure, port) {
        (false, _) => "none",
        (true, 25 | 587 | 143 | 110) => "starttls",
        _ => "ssl",
    }
    .into()
}

fn parse_account(xml: &str) -> Option<Account> {
    let (kind, prefix) = if element(xml, "POP3_Server").is_some() {
        ("pop3", "POP3")
    } else if element(xml, "IMAP_Server").is_some() {
        ("imap", "IMAP")
    } else {
        return None; // a news or calendar account
    };
    let email = element(xml, "SMTP_Email_Address")?;
    let port = |tag: &str, default: u16| number(xml, tag).and_then(|n| u16::try_from(n).ok()).unwrap_or(default);
    let incoming_port = port(&format!("{prefix}_Port"), if kind == "pop3" { 110 } else { 143 });
    let smtp_port = port("SMTP_Port", 25);
    let on = |tag: &str| number(xml, tag).unwrap_or(0) != 0;

    let delete_after_days = if kind != "pop3" {
        None
    } else if number(xml, "Leave_Mail_On_Server") == Some(0) {
        Some(0)
    } else if on("Remove_When_Expired") {
        number(xml, "Expire_Days")
    } else {
        None
    };

    Some(Account {
        name: element(xml, "Account_Name").unwrap_or_else(|| email.clone()),
        display_name: element(xml, "SMTP_Display_Name").unwrap_or_default(),
        kind: kind.into(),
        username: element(xml, &format!("{prefix}_User_Name")).unwrap_or_else(|| email.clone()),
        incoming_host: element(xml, &format!("{prefix}_Server"))?,
        incoming_port,
        incoming_security: security(on(&format!("{prefix}_Secure_Connection")), incoming_port),
        smtp_host: element(xml, "SMTP_Server").unwrap_or_default(),
        smtp_port,
        smtp_security: security(on("SMTP_Secure_Connection"), smtp_port),
        delete_after_days,
        email,
        folders: Vec::new(),
    })
}

fn is_message(path: &Path) -> bool {
    path.extension().is_some_and(|e| e.eq_ignore_ascii_case("eml")) && path.is_file()
}

/// The message files of one folder, in a fixed order.
fn message_files(dir: &Path) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| is_message(p))
        .collect();
    files.sort();
    files
}

fn subfolders(dir: &Path) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        // Not following links, which could lead anywhere, or in circles
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .map(|e| e.path())
        .collect();
    dirs.sort();
    dirs
}

fn name_of(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

/// Every folder under `dir` that holds mail.
fn folders(root: &Path, dir: &Path, prefix: &str, depth: usize, found: &mut Vec<Folder>) {
    for sub in subfolders(dir) {
        let name = format!("{prefix}{}", name_of(&sub));
        let messages = message_files(&sub).len();
        if let (true, Ok(path)) = (messages > 0, sub.strip_prefix(root)) {
            found.push(Folder { path: path.to_string_lossy().into_owned(), name: name.clone(), messages });
        }
        if depth < MAX_FOLDER_DEPTH {
            folders(root, &sub, &format!("{name}/"), depth + 1, found);
        }
    }
}

pub fn scan(root: &Path) -> Result<Scan, String> {
    if !root.is_dir() {
        return Err("This folder cannot be found.".into());
    }
    let mut accounts = Vec::new();
    for dir in subfolders(root) {
        let settings = std::fs::read_dir(&dir)
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.path())
            .find(|p| p.extension().is_some_and(|e| e.eq_ignore_ascii_case("oeaccount")));
        let Some(settings) = settings else { continue };
        let bytes = std::fs::read(&settings).map_err(|e| format!("Cannot read {}: {e}", settings.display()))?;
        let Some(mut account) = parse_account(&text(&bytes)) else { continue };
        folders(root, &dir, "", 1, &mut account.folders);
        accounts.push(account);
    }

    let mut local_folders = Vec::new();
    folders(root, &root.join(LOCAL_FOLDERS), "", 1, &mut local_folders);

    if accounts.is_empty() && local_folders.is_empty() {
        return Err("This does not look like a Windows Live Mail folder. Choose the folder that \
                    holds one folder for each account."
            .into());
    }
    Ok(Scan { accounts, local_folders })
}

/// A path inside the storage folder, and nowhere else.
fn inside(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let relative = Path::new(relative);
    if !relative.components().all(|c| matches!(c, Component::Normal(_))) {
        return Err("That is not a folder of this mail store.".into());
    }
    Ok(root.join(relative))
}

#[derive(Debug, Default)]
pub struct Batch {
    /// ID, parsed message and the message as stored.
    pub messages: Vec<(String, ImapMessage, Vec<u8>)>,
    pub problems: Vec<String>,
}

pub fn read(root: &Path, folder: &str, offset: usize, limit: usize, id_prefix: &str) -> Result<Batch, String> {
    let mut batch = Batch::default();
    for file in message_files(&inside(root, folder)?).into_iter().skip(offset).take(limit) {
        let name = name_of(&file);
        let read = || -> Result<(ImapMessage, Vec<u8>), String> {
            let meta = std::fs::metadata(&file).map_err(|e| e.to_string())?;
            if meta.len() > MAX_MESSAGE_BYTES {
                return Err("larger than 100 MB".into());
            }
            let raw = std::fs::read(&file).map_err(|e| e.to_string())?;
            // A message without a date gets the date its file was saved
            let saved = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_secs() as i64);
            Ok((parse_received_dated(&raw, saved)?, raw))
        };
        match read() {
            Ok((mut message, raw)) => {
                // The files do not say what was read, so call it all read
                message.is_read = true;
                let stem = name.rsplit_once('.').map_or(name.as_str(), |(stem, _)| stem);
                batch.messages.push((format!("{id_prefix}{stem}"), message, raw));
            }
            Err(e) => batch.problems.push(format!("{folder}\\{name}: {e}")),
        }
    }
    Ok(batch)
}

#[tauri::command]
pub async fn wlm_scan(folder: String) -> Result<Scan, String> {
    tauri::async_runtime::spawn_blocking(move || scan(Path::new(&folder)))
        .await
        .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
pub struct ImportedMessage {
    id: String,
    message: ImapMessage,
}

/// A batch as the importer receives it.
#[derive(Serialize)]
pub struct ReadResult {
    messages: Vec<ImportedMessage>,
    problems: Vec<String>,
}

/// A batch of one folder's messages, each also kept whole in the data file.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn wlm_read(
    app: tauri::AppHandle,
    root: String,
    folder: String,
    offset: usize,
    limit: usize,
    id_prefix: String,
    data_file: String,
    account_id: String,
) -> Result<ReadResult, String> {
    let limit = limit.clamp(1, 100);
    let batch = tauri::async_runtime::spawn_blocking(move || read(Path::new(&root), &folder, offset, limit, &id_prefix))
        .await
        .map_err(|e| e.to_string())??;
    keep(&app, batch, &data_file, &account_id).await
}

/// Keep each complete message in the data file and hand back what the database needs.
pub(crate) async fn keep(
    app: &tauri::AppHandle,
    batch: Batch,
    data_file: &str,
    account_id: &str,
) -> Result<ReadResult, String> {
    let mut messages = Vec::new();
    let mut raw = Vec::new();
    for (id, message, bytes) in batch.messages {
        raw.push((id.clone(), bytes));
        messages.push(ImportedMessage { id, message });
    }
    crate::data_file::store_raw(app, Path::new(data_file), account_id, &raw).await?;
    Ok(ReadResult { messages, problems: batch.problems })
}

#[cfg(test)]
mod tests {
    use super::*;

    const ACCOUNT: &str = r#"<?xml version="1.0" encoding="utf-16"?>
<MessageAccount>
    <Account_Name type="SZ">Work &amp; play</Account_Name>
    <POP3_Server type="SZ">mail.example.com</POP3_Server>
    <POP3_User_Name type="SZ">me@example.com</POP3_User_Name>
    <POP3_Password2 type="BINARY">0100</POP3_Password2>
    <POP3_Port type="DWORD">0000006e</POP3_Port>
    <POP3_Secure_Connection type="DWORD">00000000</POP3_Secure_Connection>
    <Leave_Mail_On_Server type="DWORD">00000001</Leave_Mail_On_Server>
    <Remove_When_Expired type="DWORD">00000001</Remove_When_Expired>
    <Expire_Days type="DWORD">0000001e</Expire_Days>
    <SMTP_Server type="SZ">smtp.example.com</SMTP_Server>
    <SMTP_Port type="DWORD">000001d1</SMTP_Port>
    <SMTP_Secure_Connection type="DWORD">00000001</SMTP_Secure_Connection>
    <SMTP_Display_Name type="SZ">Me</SMTP_Display_Name>
    <SMTP_Email_Address type="SZ">me@example.com</SMTP_Email_Address>
</MessageAccount>"#;

    fn store(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("riemail-wlm-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let inbox = root.join("Work (abc").join("Inbox");
        std::fs::create_dir_all(inbox.join("Bills")).unwrap();
        std::fs::create_dir_all(root.join(LOCAL_FOLDERS).join("Sent Items")).unwrap();
        std::fs::create_dir_all(root.join("Your Feeds")).unwrap();
        let utf16: Vec<u8> = [0xFF, 0xFE].into_iter().chain(ACCOUNT.encode_utf16().flat_map(u16::to_le_bytes)).collect();
        std::fs::write(root.join("Work (abc").join("account{1}.oeaccount"), utf16).unwrap();
        std::fs::write(inbox.join("b-2.eml"), "Subject: Second\r\n\r\nx").unwrap();
        std::fs::write(inbox.join("a-1.eml"), "Subject: First\r\nDate: Tue, 1 Jul 2003 10:52:37 +0200\r\n\r\nx").unwrap();
        std::fs::write(inbox.join("Bills").join("c-3.EML"), "Subject: Bill\r\n\r\nx").unwrap();
        std::fs::write(root.join(LOCAL_FOLDERS).join("Sent Items").join("d-4.eml"), "Subject: Old\r\n\r\nx").unwrap();
        root
    }

    #[test]
    fn finds_accounts_their_settings_and_folders() {
        let root = store("scan");

        let found = scan(&root).unwrap();

        let account = &found.accounts[0];
        assert_eq!((account.name.as_str(), account.email.as_str()), ("Work & play", "me@example.com"));
        assert_eq!((account.incoming_port, account.incoming_security.as_str()), (110, "none"));
        assert_eq!((account.smtp_port, account.smtp_security.as_str()), (465, "ssl"));
        assert_eq!(account.delete_after_days, Some(30));
        let names: Vec<_> = account.folders.iter().map(|f| (f.name.as_str(), f.messages)).collect();
        assert_eq!(names, [("Inbox", 2), ("Inbox/Bills", 1)]);
        assert_eq!(found.local_folders[0].name, "Sent Items");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn reads_a_folder_in_batches_and_nothing_outside_it() {
        let root = store("read");
        let inbox = scan(&root).unwrap().accounts[0].folders[0].path.clone();

        let first = read(&root, &inbox, 0, 1, "wlm-x-").unwrap();
        let second = read(&root, &inbox, 1, 1, "wlm-x-").unwrap();

        assert_eq!(first.messages[0].0, "wlm-x-a-1");
        assert_eq!(first.messages[0].1.date, 1_057_049_557);
        assert_eq!(second.messages[0].1.subject.as_deref(), Some("Second"));
        assert!(second.messages[0].1.date > 1_700_000_000, "the file date stands in");
        assert!(read(&root, "..", 0, 1, "").is_err());
        assert!(read(&root, "C:\\Windows", 0, 1, "").is_err());
        let _ = std::fs::remove_dir_all(root);
    }
}
