//! Reading mail out of an Outlook `.pst` file, which is opened read-only. Each
//! item is turned into an ordinary message, so that it is stored, searched and
//! its attachments opened like any other.

use std::collections::HashMap;
use std::fs::File;
use std::path::Path;
use std::rc::Rc;

use base64::{engine::general_purpose::STANDARD, Engine};
use outlook_pst::{
    ltp::{prop_context::PropertyValue, table_context::TableContext},
    messaging::{
        attachment::{AnsiAttachment, Attachment, AttachmentData, UnicodeAttachment},
        folder::Folder as PstFolderObject,
        message::{AnsiMessage, Message, UnicodeMessage},
        store::{AnsiStore, EntryId, Store, UnicodeStore},
    },
    ndb::node_id::NodeId,
    AnsiPstFile, UnicodePstFile,
};
use serde::Serialize;

use crate::imap::client::parse_received_dated;
use crate::wlm::{keep, Batch, ReadResult};

const MAX_FOLDER_DEPTH: usize = 12;
const MAX_ATTACHMENT_BYTES: usize = 100 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PstFolder {
    pub id: u32,
    /// With "/" between levels.
    pub name: String,
    pub messages: usize,
}

/// Either kind of file: Outlook 2003 and later write the first.
enum Pst {
    Unicode(Rc<UnicodeStore>),
    Ansi(Rc<AnsiStore>),
}

impl Pst {
    fn open(path: &Path) -> Result<Self, String> {
        // Opening the file ourselves means nothing can ever be written to it
        let file = || {
            File::open(path).map(Box::new).map_err(|e| {
                format!("Cannot open {}: {e}. Close Outlook and try again.", path.display())
            })
        };
        if let Ok(pst) = UnicodePstFile::read_from(file()?) {
            return UnicodeStore::read(Rc::new(pst)).map(Self::Unicode).map_err(text);
        }
        let pst = AnsiPstFile::read_from(file()?).map_err(|_| "This is not an Outlook data file.".to_string())?;
        AnsiStore::read(Rc::new(pst)).map(Self::Ansi).map_err(text)
    }

    fn store(&self) -> &dyn Store {
        match self {
            Self::Unicode(s) => s.as_ref(),
            Self::Ansi(s) => s.as_ref(),
        }
    }

    fn entry(&self, node: u32) -> Result<EntryId, String> {
        self.store().properties().make_entry_id(NodeId::from(node)).map_err(text)
    }

    fn folder(&self, node: u32) -> Result<Rc<dyn PstFolderObject>, String> {
        self.store().open_folder(&self.entry(node)?).map_err(text)
    }
}

fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn string(value: Option<&PropertyValue>) -> Option<String> {
    let value = match value? {
        PropertyValue::Unicode(v) => v.to_string(),
        PropertyValue::String8(v) => v.to_string(),
        _ => return None,
    };
    let value = value.trim_end_matches('\0');
    (!value.is_empty()).then(|| value.to_string())
}

fn integer(value: Option<&PropertyValue>) -> Option<i32> {
    match value? {
        PropertyValue::Integer32(v) => Some(*v),
        _ => None,
    }
}

/// Windows file time: tenths of a microsecond since 1601.
fn time(value: Option<&PropertyValue>) -> Option<i64> {
    match value? {
        PropertyValue::Time(v) => Some(v / 10_000_000 - 11_644_473_600),
        _ => None,
    }
}

fn rows(table: &Rc<dyn TableContext>) -> impl Iterator<Item = (u32, HashMap<u16, PropertyValue>)> + '_ {
    let context = table.context();
    table.rows_matrix().map(move |row| {
        let mut found = HashMap::new();
        if let Ok(values) = row.columns(context) {
            for (column, value) in context.columns().iter().zip(values) {
                if let Some(value) = value.and_then(|v| table.read_column(&v, column.prop_type()).ok()) {
                    found.insert(column.prop_id(), value);
                }
            }
        }
        (u32::from(row.id()), found)
    })
}

fn walk(pst: &Pst, parent: &Rc<dyn PstFolderObject>, prefix: &str, depth: usize, found: &mut Vec<PstFolder>) {
    let Some(table) = parent.hierarchy_table() else { return };
    let children: Vec<u32> = table.rows_matrix().map(|row| u32::from(row.id())).collect();
    for id in children {
        // Search folders and the like cannot be opened, and hold no mail of their own
        let Ok(folder) = pst.folder(id) else { continue };
        let properties = folder.properties();
        let Ok(name) = properties.display_name() else { continue };
        // Contacts, calendars and notes are folders too
        let class = string(properties.get(0x3613));
        if class.is_some_and(|c| !c.starts_with("IPF.Note")) {
            continue;
        }
        let name = format!("{prefix}{}", name.replace('/', "-"));
        let messages = folder.contents_table().map_or(0, |t| t.rows_matrix().count());
        if messages > 0 {
            found.push(PstFolder { id, name: name.clone(), messages });
        }
        if depth < MAX_FOLDER_DEPTH {
            walk(pst, &folder, &format!("{name}/"), depth + 1, found);
        }
    }
}

pub fn scan(path: &Path) -> Result<Vec<PstFolder>, String> {
    let pst = Pst::open(path)?;
    let top = pst.store().properties().ipm_sub_tree_entry_id().map_err(text)?;
    let top = pst.store().open_folder(&top).map_err(text)?;
    let mut found = Vec::new();
    walk(&pst, &top, "", 1, &mut found);
    Ok(found)
}

#[derive(Default)]
struct Part {
    name: String,
    mime_type: String,
    content_id: Option<String>,
    data: Vec<u8>,
}

#[derive(Default)]
struct Mail {
    /// The headers it arrived with, if it arrived over the internet.
    headers: Option<String>,
    subject: String,
    from: (String, String),
    to: Vec<(String, String)>,
    cc: Vec<(String, String)>,
    date: i64,
    message_id: Option<String>,
    in_reply_to: Option<String>,
    references: Option<String>,
    plain: Option<String>,
    html: Option<(Vec<u8>, String)>,
    attachments: Vec<Part>,
    attached_mail: Vec<Mail>,
    read: bool,
    draft: bool,
    starred: bool,
}

fn charset(code_page: Option<i32>) -> String {
    match code_page {
        None | Some(65001) => "utf-8".into(),
        Some(20127) => "us-ascii".into(),
        Some(28591) => "iso-8859-1".into(),
        Some(932) => "shift_jis".into(),
        Some(936) => "gbk".into(),
        Some(949) => "euc-kr".into(),
        Some(950) => "big5".into(),
        Some(54936) => "gb18030".into(),
        Some(other) => format!("windows-{other}"),
    }
}

/// An internet address, when the value is one rather than an Exchange name.
fn address(values: &[Option<String>]) -> String {
    values.iter().flatten().find(|v| v.contains('@')).cloned().unwrap_or_default()
}

/// Everything but the attachments.
fn details(message: &dyn Message) -> Mail {
    let p = message.properties();
    let get = |id| string(p.get(id));

    // Outlook marks the "RE:" at the start of a subject with two control characters
    let mut subject = get(0x0037).unwrap_or_default();
    if subject.starts_with('\u{1}') {
        subject = subject.chars().skip(2).collect();
    }

    let flags = integer(p.get(0x0E07)).unwrap_or(0);
    let code_page = integer(p.get(0x3FDE));
    let html = match p.get(0x1013) {
        Some(PropertyValue::Binary(v)) => Some((v.buffer().to_vec(), charset(code_page))),
        other => string(other).map(|h| (h.into_bytes(), "utf-8".to_string())),
    };

    let mut mail = Mail {
        headers: get(0x007D),
        subject,
        from: (
            get(0x0C1A).or_else(|| get(0x0042)).unwrap_or_default(),
            address(&[get(0x5D01), get(0x0C1F), get(0x5D02), get(0x0065)]),
        ),
        date: time(p.get(0x0039)).or_else(|| time(p.get(0x0E06))).unwrap_or(0),
        message_id: get(0x1035),
        in_reply_to: get(0x1042),
        references: get(0x1039),
        plain: get(0x1000),
        html,
        read: flags & 0x01 != 0,
        draft: flags & 0x08 != 0,
        starred: integer(p.get(0x1090)) == Some(2),
        ..Mail::default()
    };

    if let Some(table) = message.recipient_table() {
        for (_, row) in rows(table) {
            let get = |id| string(row.get(&id));
            let name = get(0x3001).unwrap_or_default();
            let recipient = (name, address(&[get(0x39FE), get(0x3003)]));
            match integer(row.get(&0x0C15)) {
                Some(1) => mail.to.push(recipient),
                Some(2) => mail.cc.push(recipient),
                _ => {}
            }
        }
    }
    mail
}

fn add_attachment(mail: &mut Mail, attachment: &dyn Attachment) -> Result<(), String> {
    let p = attachment.properties();
    let get = |id| string(p.get(id));
    match attachment.data() {
        Some(AttachmentData::Binary(data)) => {
            if data.buffer().len() > MAX_ATTACHMENT_BYTES {
                return Err("an attachment larger than 100 MB was left out".into());
            }
            mail.attachments.push(Part {
                name: get(0x3707).or_else(|| get(0x3704)).or_else(|| get(0x3001)).unwrap_or_else(|| "attachment".into()),
                mime_type: get(0x370E).unwrap_or_else(|| "application/octet-stream".into()),
                content_id: get(0x3712),
                data: data.buffer().to_vec(),
            });
        }
        // An email attached to an email; its own attachments are out of reach
        Some(AttachmentData::Message(inner)) => mail.attached_mail.push(details(inner.as_ref())),
        None => return Err("an attachment kept outside the file was left out".into()),
    }
    Ok(())
}

macro_rules! read_mail {
    ($name:ident, $store:ty, $message:ident, $attachment:ident) => {
        fn $name(store: Rc<$store>, entry: &EntryId, problems: &mut Vec<String>) -> Result<Option<Mail>, String> {
            let message = $message::read(store, entry, None).map_err(text)?;
            let class = message.properties().message_class().unwrap_or_default();
            let is_mail = ["IPM.Note", "IPM.Schedule", "REPORT"].iter().any(|c| class.starts_with(c));
            if !is_mail && !class.is_empty() {
                return Ok(None);
            }
            let mut mail = details(message.as_ref());
            if let Some(table) = message.attachment_table() {
                for row in table.rows_matrix() {
                    let added = $attachment::read(message.clone(), NodeId::from(u32::from(row.id())), None)
                        .map_err(text)
                        .and_then(|a| add_attachment(&mut mail, a.as_ref()));
                    if let Err(e) = added {
                        problems.push(format!("\"{}\": {e}", mail.subject));
                    }
                }
            }
            Ok(Some(mail))
        }
    };
}

read_mail!(read_unicode, UnicodeStore, UnicodeMessage, UnicodeAttachment);
read_mail!(read_ansi, AnsiStore, AnsiMessage, AnsiAttachment);

/// A header value safe to write: one line, and encoded unless it is plain text.
fn header_text(value: &str) -> String {
    let value: String = value.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    if value.is_ascii() && value.len() < 900 {
        return value;
    }
    let mut words = Vec::new();
    let mut word = String::new();
    for c in value.chars() {
        if word.len() + c.len_utf8() > 45 {
            words.push(std::mem::take(&mut word));
        }
        word.push(c);
    }
    words.push(word);
    words
        .iter()
        .map(|w| format!("=?utf-8?B?{}?=", STANDARD.encode(w)))
        .collect::<Vec<_>>()
        .join("\r\n ")
}

fn address_text((name, email): &(String, String)) -> String {
    let email: String = email.chars().filter(|c| !c.is_control() && !"<>,".contains(*c)).collect();
    if name.is_empty() || *name == email {
        return email;
    }
    let shown = if name.is_ascii() {
        format!("\"{}\"", header_text(name).replace('\\', "").replace('"', "'"))
    } else {
        header_text(name)
    };
    format!("{shown} <{email}>")
}

fn base64_lines(data: &[u8], out: &mut Vec<u8>) {
    for chunk in STANDARD.encode(data).as_bytes().chunks(76) {
        out.extend_from_slice(chunk);
        out.extend_from_slice(b"\r\n");
    }
}

/// The arrival headers, without the ones describing a layout this copy does not have.
fn kept_headers(headers: &str) -> String {
    let mut out = String::new();
    let mut keeping = false;
    for line in headers.lines() {
        if line.is_empty() {
            break;
        }
        if !line.starts_with([' ', '\t']) {
            let name = line.split(':').next().unwrap_or("").to_ascii_lowercase();
            keeping = line.contains(':') && !name.starts_with("content-") && name != "mime-version";
        }
        if keeping {
            out.push_str(line);
            out.push_str("\r\n");
        }
    }
    out
}

fn mime(mail: &Mail, depth: usize) -> Vec<u8> {
    let mut head = mail.headers.as_deref().map(kept_headers).unwrap_or_default();
    let has = |name: &str, head: &str| {
        head.lines().any(|l| l.len() > name.len() && l.as_bytes()[..name.len()].eq_ignore_ascii_case(name.as_bytes()))
    };
    let mut add = |name: &str, value: String| {
        if !value.is_empty() && !has(&format!("{name}:"), &head) {
            head.push_str(&format!("{name}: {value}\r\n"));
        }
    };
    add("From", address_text(&mail.from));
    add("To", mail.to.iter().map(address_text).collect::<Vec<_>>().join(",\r\n "));
    add("Cc", mail.cc.iter().map(address_text).collect::<Vec<_>>().join(",\r\n "));
    add("Subject", header_text(&mail.subject));
    if mail.date != 0 {
        add("Date", mail_parser::DateTime::from_timestamp(mail.date).to_rfc822());
    }
    add("Message-ID", mail.message_id.as_deref().map(header_text).unwrap_or_default());
    add("In-Reply-To", mail.in_reply_to.as_deref().map(header_text).unwrap_or_default());
    add("References", mail.references.as_deref().map(header_text).unwrap_or_default());

    // Every body is base64, so no boundary can turn up inside one
    let mixed = format!("riemail-mixed-{depth}");
    let alternative = format!("riemail-alt-{depth}");
    let mut out = head.into_bytes();
    out.extend_from_slice(
        format!(
            "MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=\"{mixed}\"\r\n\r\n\
             --{mixed}\r\nContent-Type: multipart/alternative; boundary=\"{alternative}\"\r\n\r\n"
        )
        .as_bytes(),
    );
    let body = |kind: &str, charset: &str, data: &[u8], out: &mut Vec<u8>| {
        out.extend_from_slice(
            format!("--{alternative}\r\nContent-Type: text/{kind}; charset={charset}\r\nContent-Transfer-Encoding: base64\r\n\r\n")
                .as_bytes(),
        );
        base64_lines(data, out);
    };
    if mail.plain.is_some() || mail.html.is_none() {
        body("plain", "utf-8", mail.plain.as_deref().unwrap_or("").as_bytes(), &mut out);
    }
    if let Some((html, charset)) = &mail.html {
        body("html", charset, html, &mut out);
    }
    out.extend_from_slice(format!("--{alternative}--\r\n").as_bytes());

    for part in &mail.attachments {
        let name: String = part.name.bytes().map(|b| if b.is_ascii_alphanumeric() || b == b'.' || b == b'-' { (b as char).to_string() } else { format!("%{b:02X}") }).collect();
        let kind: String = part.mime_type.chars().filter(|c| c.is_ascii_graphic() && *c != ';').collect();
        out.extend_from_slice(format!("--{mixed}\r\nContent-Type: {kind}\r\nContent-Transfer-Encoding: base64\r\n").as_bytes());
        let disposition = if part.content_id.is_some() { "inline" } else { "attachment" };
        out.extend_from_slice(format!("Content-Disposition: {disposition}; filename*=utf-8''{name}\r\n").as_bytes());
        if let Some(id) = &part.content_id {
            let id: String = id.chars().filter(|c| c.is_ascii_graphic() && !"<>".contains(*c)).collect();
            out.extend_from_slice(format!("Content-ID: <{id}>\r\n").as_bytes());
        }
        out.extend_from_slice(b"\r\n");
        base64_lines(&part.data, &mut out);
    }
    for inner in &mail.attached_mail {
        out.extend_from_slice(
            format!("--{mixed}\r\nContent-Type: message/rfc822\r\nContent-Disposition: attachment; filename=\"message.eml\"\r\n\r\n")
                .as_bytes(),
        );
        out.extend_from_slice(&mime(inner, depth + 1));
    }
    out.extend_from_slice(format!("--{mixed}--\r\n").as_bytes());
    out
}

pub fn read(path: &Path, folder: u32, offset: usize, limit: usize, id_prefix: &str) -> Result<Batch, String> {
    let pst = Pst::open(path)?;
    let folder = pst.folder(folder)?;
    let Some(table) = folder.contents_table() else { return Ok(Batch::default()) };
    let nodes: Vec<u32> = table.rows_matrix().map(|row| u32::from(row.id())).skip(offset).take(limit).collect();

    let mut batch = Batch::default();
    for node in nodes {
        let entry = pst.entry(node)?;
        let mail = match &pst {
            Pst::Unicode(store) => read_unicode(store.clone(), &entry, &mut batch.problems),
            Pst::Ansi(store) => read_ansi(store.clone(), &entry, &mut batch.problems),
        };
        let mail = match mail {
            Ok(Some(mail)) => mail,
            Ok(None) => continue,
            Err(e) => {
                batch.problems.push(format!("An item could not be read: {e}"));
                continue;
            }
        };
        let raw = mime(&mail, 0);
        match parse_received_dated(&raw, mail.date) {
            Ok(mut message) => {
                message.is_read = mail.read;
                message.is_draft = mail.draft;
                message.is_starred = mail.starred;
                batch.messages.push((format!("{id_prefix}{node}"), message, raw));
            }
            Err(e) => batch.problems.push(format!("\"{}\": {e}", mail.subject)),
        }
    }
    Ok(batch)
}

#[tauri::command]
pub async fn pst_scan(path: String) -> Result<Vec<PstFolder>, String> {
    tauri::async_runtime::spawn_blocking(move || scan(Path::new(&path))).await.map_err(text)?
}

/// A batch of one folder's messages, each also kept whole in the data file.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn pst_read(
    app: tauri::AppHandle,
    path: String,
    folder: u32,
    offset: usize,
    limit: usize,
    id_prefix: String,
    data_file: String,
    account_id: String,
) -> Result<ReadResult, String> {
    let limit = limit.clamp(1, 100);
    let batch = tauri::async_runtime::spawn_blocking(move || read(Path::new(&path), folder, offset, limit, &id_prefix))
        .await
        .map_err(text)??;
    keep(&app, batch, &data_file, &account_id).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::imap::client::extract_part;

    #[test]
    fn an_outlook_item_becomes_a_message_that_reads_back() {
        let mail = Mail {
            headers: Some(
                "Received: from a\r\n by b\r\nContent-Type: text/plain\r\nMessage-ID: <1@x>\r\n\r\nContent-Type: inner".into(),
            ),
            subject: "Invois – 发票".into(),
            from: ("Alex \"A\"".into(), "a@example.com".into()),
            to: vec![("张伟".into(), "b@example.com".into()), (String::new(), "c@example.com".into())],
            date: 1_057_049_557,
            message_id: Some("<ignored@x>".into()),
            html: Some((b"<p>caf\xe9</p>".to_vec(), "windows-1252".into())),
            plain: Some("café".into()),
            attachments: vec![Part {
                name: "räport 1.pdf".into(),
                mime_type: "application/pdf".into(),
                content_id: None,
                data: vec![0, 1, 2, 255],
            }],
            attached_mail: vec![Mail { subject: "Inner".into(), plain: Some("x".into()), ..Mail::default() }],
            ..Mail::default()
        };

        let raw = mime(&mail, 0);
        let message = parse_received_dated(&raw, 0).unwrap();

        assert_eq!(message.subject.as_deref(), Some("Invois – 发票"));
        assert_eq!(message.message_id.as_deref(), Some("1@x"));
        assert_eq!(message.from_address.as_deref(), Some("a@example.com"));
        assert!(message.to_addresses.as_deref().unwrap().contains("张伟"));
        assert_eq!(message.date, 1_057_049_557);
        assert_eq!(message.body_text.as_deref(), Some("café"));
        assert_eq!(message.body_html.as_deref(), Some("<p>café</p>"));
        let pdf = message.attachments.iter().find(|a| a.filename == "räport 1.pdf").unwrap();
        assert_eq!(extract_part(&raw, &pdf.part_id).unwrap(), [0, 1, 2, 255]);
    }
}
