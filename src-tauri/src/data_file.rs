//! Data files: one file per mail store, kept wherever the user likes, that can be
//! opened by RieMail on another PC (what a .pst is to Outlook).
//!
//! The app works from its own database. Triggers there note which rows of an
//! account with a data file changed (`data_file_changes`), and `flush` copies
//! those rows to the file. When the file cannot be reached, on an unplugged
//! drive for example, the notes simply wait.
//!
//! Complete messages, with their attachments, are kept only in the file.
//! Passwords are never written to it.

use std::path::{Path, PathBuf};
use std::time::Duration;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde::Serialize;
use sqlx::sqlite::{SqliteAutoVacuum, SqliteConnectOptions, SqliteJournalMode};
use sqlx::{AssertSqlSafe, ConnectOptions, Connection, Row, SqliteConnection};

/// "RieM", so that another program's SQLite file is not taken for ours.
const APPLICATION_ID: i64 = 0x5269_654D;
const FORMAT_VERSION: i64 = 1;
/// Rows copied per transaction when opening a file, so the app is not locked out.
const LOAD_BATCH: i64 = 500;

/// What a data file holds, parents first. The triggers in migrations.ts that
/// note changes must cover the same tables.
const TABLES: &[&str] = &[
    "labels",
    "threads",
    "messages",
    "attachments",
    "thread_labels",
    "thread_categories",
    "folder_sync_state",
    "pop3_uidls",
    "filter_rules",
    "signatures",
    "templates",
    "smart_folders",
    "quick_steps",
    "tasks",
];

/// What another PC needs to reach the mail server. No password or token.
const ACCOUNT_SETTINGS: &[&str] = &[
    "imap_host",
    "imap_port",
    "imap_security",
    "imap_username",
    "smtp_host",
    "smtp_port",
    "smtp_security",
    "auth_method",
    "oauth_provider",
    "oauth_client_id",
    "accept_invalid_certs",
    "pop_delete_after_days",
    "pop_delete_on_remove",
];

/// Describe files on this PC, and mean nothing on another.
const LOCAL_COLUMNS: &[(&str, &str)] = &[
    ("attachments", "local_path"),
    ("attachments", "cached_at"),
    ("attachments", "cache_size"),
];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Mailbox {
    pub account_id: String,
    pub email: String,
    pub display_name: Option<String>,
    pub provider: String,
    pub history_id: Option<String>,
    /// The account's server settings, as JSON.
    pub settings: Option<String>,
    pub message_count: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DataFileInfo {
    pub id: String,
    pub mailboxes: Vec<Mailbox>,
}

/// SQL put together here, from table and column names only: values are always bound.
fn checked(sql: impl Into<String>) -> AssertSqlSafe<String> {
    AssertSqlSafe(sql.into())
}

fn text(e: sqlx::Error) -> String {
    let message = e.to_string();
    if message.contains("database is locked") {
        "The data file is in use by another program. Close it there and try again.".into()
    } else if message.contains("not a database") {
        "This is not a RieMail data file, or it is damaged.".into()
    } else {
        message
    }
}

struct Column {
    name: String,
    kind: String,
    not_null: bool,
    default: Option<String>,
    key: i64,
}

async fn columns(db: &mut SqliteConnection, schema: &str, table: &str) -> Result<Vec<Column>, String> {
    // Both names come from this file, never from the user
    let rows = sqlx::query(checked(format!("PRAGMA {schema}.table_info({table})")))
        .fetch_all(db)
        .await
        .map_err(text)?;
    Ok(rows
        .iter()
        .map(|r| Column {
            name: r.get("name"),
            kind: r.get("type"),
            not_null: r.get::<i64, _>("notnull") != 0,
            default: r.get("dflt_value"),
            key: r.get("pk"),
        })
        .collect())
}

fn key_columns(columns: &[Column]) -> Vec<String> {
    let mut keys: Vec<&Column> = columns.iter().filter(|c| c.key > 0).collect();
    keys.sort_by_key(|c| c.key);
    keys.iter().map(|c| c.name.clone()).collect()
}

async fn run(db: &mut SqliteConnection, sql: &str) -> Result<(), String> {
    sqlx::query(checked(sql)).execute(db).await.map_err(text)?;
    Ok(())
}

/// Open a data file, with the app's own database attached as `app`.
async fn open(file: &Path, app_db: &Path, create: bool) -> Result<SqliteConnection, String> {
    if !create && !file.is_file() {
        return Err(format!("The data file {} cannot be found.", file.display()));
    }
    let mut db = SqliteConnectOptions::new()
        .filename(file)
        .create_if_missing(create)
        // One file with nothing beside it, so that it can be copied
        .journal_mode(SqliteJournalMode::Delete)
        .auto_vacuum(SqliteAutoVacuum::Incremental)
        .busy_timeout(Duration::from_secs(10))
        .disable_statement_logging()
        .connect()
        .await
        .map_err(text)?;

    if create {
        run(&mut db, &format!("PRAGMA application_id = {APPLICATION_ID}")).await?;
        run(&mut db, &format!("PRAGMA user_version = {FORMAT_VERSION}")).await?;
    }
    let id: i64 = sqlx::query_scalar("PRAGMA application_id").fetch_one(&mut db).await.map_err(text)?;
    let version: i64 = sqlx::query_scalar("PRAGMA user_version").fetch_one(&mut db).await.map_err(text)?;
    if id != APPLICATION_ID {
        return Err("This is not a RieMail data file.".into());
    }
    if version > FORMAT_VERSION {
        return Err("This data file was made by a newer RieMail. Update RieMail to open it.".into());
    }

    sqlx::query("ATTACH DATABASE ? AS app")
        .bind(app_db.to_string_lossy().into_owned())
        .execute(&mut db)
        .await
        .map_err(text)?;
    prepare(&mut db).await?;
    Ok(db)
}

/// Give the file every table and column this version of the app has.
async fn prepare(db: &mut SqliteConnection) -> Result<(), String> {
    run(db, "CREATE TABLE IF NOT EXISTS main.meta (key TEXT PRIMARY KEY, value TEXT)").await?;
    run(
        db,
        "CREATE TABLE IF NOT EXISTS main.mailboxes (account_id TEXT PRIMARY KEY, email TEXT NOT NULL,
         display_name TEXT, provider TEXT NOT NULL, history_id TEXT, settings TEXT)",
    )
    .await?;
    run(
        db,
        "CREATE TABLE IF NOT EXISTS main.raw_messages (account_id TEXT NOT NULL, message_id TEXT NOT NULL,
         raw BLOB NOT NULL, PRIMARY KEY (account_id, message_id))",
    )
    .await?;

    for table in TABLES {
        let wanted = columns(db, "app", table).await?;
        if wanted.is_empty() {
            continue;
        }
        let present = columns(db, "main", table).await?;
        if present.is_empty() {
            let defs: Vec<String> = wanted.iter().map(|c| format!("\"{}\" {}", c.name, c.kind)).collect();
            let keys = key_columns(&wanted).join(", ");
            run(db, &format!("CREATE TABLE main.{table} ({}, PRIMARY KEY ({keys}))", defs.join(", "))).await?;
            run(db, &format!("CREATE INDEX main.idx_{table}_account ON {table} (account_id)")).await?;
        } else {
            for c in wanted.iter().filter(|c| !present.iter().any(|p| p.name == c.name)) {
                run(db, &format!("ALTER TABLE main.{table} ADD COLUMN \"{}\" {}", c.name, c.kind)).await?;
            }
        }
    }
    Ok(())
}

async fn meta(db: &mut SqliteConnection, key: &str) -> Result<Option<String>, String> {
    sqlx::query_scalar("SELECT value FROM main.meta WHERE key = ?")
        .bind(key)
        .fetch_optional(db)
        .await
        .map_err(text)
}

async fn set_meta(db: &mut SqliteConnection, key: &str, value: &str) -> Result<(), String> {
    sqlx::query("INSERT OR REPLACE INTO main.meta (key, value) VALUES (?, ?)")
        .bind(key)
        .bind(value)
        .execute(db)
        .await
        .map_err(text)?;
    Ok(())
}

pub async fn create(file: &Path, app_db: &Path, id: &str) -> Result<(), String> {
    if file.exists() {
        return Err("A file with this name already exists. Choose another name.".into());
    }
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("Cannot create the folder: {e}"))?;
    }
    let mut db = open(file, app_db, true).await?;
    set_meta(&mut db, "id", id).await?;
    db.close().await.map_err(text)
}

pub async fn inspect(file: &Path, app_db: &Path) -> Result<DataFileInfo, String> {
    let mut db = open(file, app_db, false).await?;
    let id = meta(&mut db, "id").await?.ok_or("This is not a RieMail data file.")?;
    let rows = sqlx::query(
        "SELECT b.*, (SELECT COUNT(*) FROM main.messages m WHERE m.account_id = b.account_id) AS message_count
         FROM main.mailboxes b ORDER BY b.email",
    )
    .fetch_all(&mut db)
    .await
    .map_err(text)?;
    let mailboxes = rows
        .iter()
        .map(|r| Mailbox {
            account_id: r.get("account_id"),
            email: r.get("email"),
            display_name: r.get("display_name"),
            provider: r.get("provider"),
            history_id: r.get("history_id"),
            settings: r.get("settings"),
            message_count: r.get("message_count"),
        })
        .collect();
    db.close().await.map_err(text)?;
    Ok(DataFileInfo { id, mailboxes })
}

/// Columns both sides have, ready for a SELECT that fills in the app's defaults.
async fn shared_columns(db: &mut SqliteConnection, table: &str) -> Result<(String, String), String> {
    let app = columns(db, "app", table).await?;
    let file = columns(db, "main", table).await?;
    let mut names = Vec::new();
    let mut values = Vec::new();
    for c in app.iter().filter(|c| file.iter().any(|f| f.name == c.name)) {
        if LOCAL_COLUMNS.contains(&(table, c.name.as_str())) {
            continue;
        }
        names.push(format!("\"{}\"", c.name));
        values.push(match (&c.default, c.not_null) {
            (Some(default), true) => format!("COALESCE(\"{}\", ({default}))", c.name),
            _ => format!("\"{}\"", c.name),
        });
    }
    Ok((names.join(", "), values.join(", ")))
}

async fn save_mailboxes(db: &mut SqliteConnection, file_id: &str) -> Result<(), String> {
    let present = columns(db, "app", "accounts").await?;
    let settings: Vec<String> = ACCOUNT_SETTINGS
        .iter()
        .filter(|name| present.iter().any(|c| c.name == **name))
        .map(|name| format!("'{name}', {name}"))
        .collect();
    sqlx::query(checked(format!(
        "INSERT OR REPLACE INTO main.mailboxes (account_id, email, display_name, provider, history_id, settings)
         SELECT id, email, display_name, provider, history_id, json_object({})
         FROM app.accounts WHERE data_file_id = ?",
        settings.join(", "),
    )))
    .bind(file_id)
    .execute(db)
    .await
    .map_err(text)?;
    Ok(())
}

/// Copy the noted rows. Returns the number of the last note dealt with.
async fn write_changes(db: &mut SqliteConnection, file_id: &str) -> Result<i64, String> {
    let last: Option<i64> = sqlx::query_scalar(
        "SELECT MAX(c.seq) FROM app.data_file_changes c JOIN app.accounts a ON a.id = c.account_id
         WHERE a.data_file_id = ?",
    )
    .bind(file_id)
    .fetch_one(&mut *db)
    .await
    .map_err(text)?;
    let Some(last) = last else { return Ok(0) };

    for table in TABLES {
        let wanted = columns(db, "app", table).await?;
        if wanted.is_empty() {
            continue;
        }
        let keys = key_columns(&wanted);
        let parts: Vec<String> = (0..keys.len()).map(|i| format!("json_extract(c.row_key, '$[{i}]')")).collect();
        let noted = format!(
            "({}) IN (SELECT {} FROM app.data_file_changes c JOIN app.accounts a ON a.id = c.account_id
              WHERE a.data_file_id = ? AND c.table_name = '{table}' AND c.seq <= ?)",
            keys.join(", "),
            parts.join(", "),
        );
        let (names, _) = shared_columns(db, table).await?;
        for sql in [
            format!("DELETE FROM main.{table} WHERE {noted}"),
            format!("INSERT INTO main.{table} ({names}) SELECT {names} FROM app.{table} WHERE {noted}"),
        ] {
            sqlx::query(checked(sql)).bind(file_id).bind(last).execute(&mut *db).await.map_err(text)?;
        }
    }

    // The complete message goes when the message itself is deleted
    sqlx::query(
        "DELETE FROM main.raw_messages WHERE (account_id, message_id) IN (
           SELECT c.account_id, json_extract(c.row_key, '$[1]') FROM app.data_file_changes c
           WHERE c.table_name = 'messages' AND c.seq <= ?)
         AND NOT EXISTS (SELECT 1 FROM app.messages m
           WHERE m.account_id = raw_messages.account_id AND m.id = raw_messages.message_id)",
    )
    .bind(last)
    .execute(&mut *db)
    .await
    .map_err(text)?;
    Ok(last)
}

#[derive(Debug, PartialEq)]
pub enum Flushed {
    /// Notes up to this one can be cleared.
    UpTo(i64),
    /// Another PC has used the file since: what it wrote must be read back.
    ChangedElsewhere(i64),
}

pub async fn flush(file: &Path, app_db: &Path, file_id: &str, pc: &str) -> Result<Flushed, String> {
    let mut db = open(file, app_db, false).await?;
    if meta(&mut db, "id").await?.as_deref() != Some(file_id) {
        return Err(format!("{} is a different data file from the one that was opened.", file.display()));
    }
    let elsewhere = meta(&mut db, "pc").await?.is_some_and(|last| last != pc);

    run(&mut db, "BEGIN IMMEDIATE").await?;
    let written = async {
        let last = write_changes(&mut db, file_id).await?;
        // Once read back, `load` puts this PC's name on the file
        if !elsewhere {
            save_mailboxes(&mut db, file_id).await?;
            set_meta(&mut db, "pc", pc).await?;
        }
        Ok::<_, String>(last)
    }
    .await;
    match &written {
        Ok(_) => run(&mut db, "COMMIT").await?,
        Err(_) => run(&mut db, "ROLLBACK").await?,
    }
    let last = written?;
    if last > 0 {
        run(&mut db, "PRAGMA main.incremental_vacuum").await?;
    }
    db.close().await.map_err(text)?;
    Ok(if elsewhere { Flushed::ChangedElsewhere(last) } else { Flushed::UpTo(last) })
}

/// Write everything an account holds, when it starts using a data file.
pub async fn export(file: &Path, app_db: &Path, account_id: &str) -> Result<(), String> {
    let mut db = open(file, app_db, false).await?;
    run(&mut db, "BEGIN IMMEDIATE").await?;
    let result = async {
        for table in TABLES {
            if columns(&mut db, "app", table).await?.is_empty() {
                continue;
            }
            let (names, _) = shared_columns(&mut db, table).await?;
            sqlx::query(checked(format!(
                "INSERT OR REPLACE INTO main.{table} ({names}) SELECT {names} FROM app.{table} WHERE account_id = ?"
            )))
            .bind(account_id)
            .execute(&mut db)
            .await
            .map_err(text)?;
        }
        Ok::<_, String>(())
    }
    .await;
    run(&mut db, if result.is_ok() { "COMMIT" } else { "ROLLBACK" }).await?;
    result?;
    db.close().await.map_err(text)
}

/// Copy an account's mail from the file into the app, replacing what the app has.
/// The account must exist there, and not be linked to the file yet: the rows
/// written here would otherwise be noted as changes.
pub async fn load(file: &Path, app_db: &Path, account_id: &str, pc: &str) -> Result<(), String> {
    let mut db = open(file, app_db, false).await?;
    for table in TABLES.iter().rev() {
        if columns(&mut db, "app", table).await?.is_empty() {
            continue;
        }
        sqlx::query(checked(format!("DELETE FROM app.{table} WHERE account_id = ?")))
            .bind(account_id)
            .execute(&mut db)
            .await
            .map_err(text)?;
    }
    for table in TABLES {
        if columns(&mut db, "app", table).await?.is_empty() {
            continue;
        }
        let (names, values) = shared_columns(&mut db, table).await?;
        let mut after = 0i64;
        loop {
            let last: Option<i64> = sqlx::query_scalar(checked(format!(
                "SELECT MAX(rowid) FROM (SELECT rowid FROM main.{table}
                 WHERE account_id = ? AND rowid > ? ORDER BY rowid LIMIT {LOAD_BATCH})"
            )))
            .bind(account_id)
            .bind(after)
            .fetch_one(&mut db)
            .await
            .map_err(text)?;
            let Some(last) = last else { break };
            // OR IGNORE: a row whose parent is missing is no use, and must not stop the rest
            sqlx::query(checked(format!(
                "INSERT OR IGNORE INTO app.{table} ({names}) SELECT {values} FROM main.{table}
                 WHERE account_id = ? AND rowid > ? AND rowid <= ?{}",
                match *table {
                    "messages" | "thread_labels" | "thread_categories" =>
                        " AND thread_id IN (SELECT id FROM app.threads WHERE account_id = main.".to_string()
                            + table + ".account_id)",
                    "attachments" =>
                        " AND message_id IN (SELECT id FROM app.messages WHERE account_id = main.attachments.account_id)"
                            .to_string(),
                    _ => String::new(),
                }
            )))
            .bind(account_id)
            .bind(after)
            .bind(last)
            .execute(&mut db)
            .await
            .map_err(text)?;
            after = last;
        }
    }
    set_meta(&mut db, "pc", pc).await?;
    db.close().await.map_err(text)
}

/// A complete copy of the file as it is now. An older copy of the same name is
/// replaced, and only once the new one is complete.
pub async fn copy(file: &Path, app_db: &Path, target: &Path) -> Result<(), String> {
    if let (Ok(a), Ok(b)) = (file.canonicalize(), target.canonicalize()) {
        if a == b {
            return Err("Choose another name: this is the data file itself.".into());
        }
    }
    let mut unfinished = target.as_os_str().to_owned();
    unfinished.push(".unfinished");
    let unfinished = PathBuf::from(unfinished);
    let _ = std::fs::remove_file(&unfinished);

    let mut db = open(file, app_db, false).await?;
    sqlx::query("VACUUM main INTO ?")
        .bind(unfinished.to_string_lossy().into_owned())
        .execute(&mut db)
        .await
        .map_err(text)?;
    db.close().await.map_err(text)?;
    std::fs::rename(&unfinished, target).map_err(|e| format!("Cannot write {}: {e}", target.display()))
}

pub async fn save_raw(file: &Path, app_db: &Path, account_id: &str, items: &[(String, Vec<u8>)]) -> Result<(), String> {
    let mut db = open(file, app_db, false).await?;
    let mut tx = db.begin().await.map_err(text)?;
    for (message_id, raw) in items {
        sqlx::query("INSERT OR REPLACE INTO main.raw_messages (account_id, message_id, raw) VALUES (?, ?, ?)")
            .bind(account_id)
            .bind(message_id)
            .bind(raw)
            .execute(&mut *tx)
            .await
            .map_err(text)?;
    }
    tx.commit().await.map_err(text)?;
    db.close().await.map_err(text)
}

pub async fn read_raw(file: &Path, app_db: &Path, account_id: &str, message_id: &str) -> Result<Vec<u8>, String> {
    let mut db = open(file, app_db, false).await?;
    let raw: Option<Vec<u8>> =
        sqlx::query_scalar("SELECT raw FROM main.raw_messages WHERE account_id = ? AND message_id = ?")
            .bind(account_id)
            .bind(message_id)
            .fetch_optional(&mut db)
            .await
            .map_err(text)?;
    db.close().await.map_err(text)?;
    raw.ok_or_else(|| "The complete message is not in the data file.".into())
}

/// Save to every data file that can be reached, when the app is quitting. What
/// cannot be saved is still noted, and is saved the next time.
pub async fn flush_all(app_db: &Path) -> Result<(), String> {
    let mut db = SqliteConnectOptions::new()
        .filename(app_db)
        .busy_timeout(Duration::from_secs(5))
        .disable_statement_logging()
        .connect()
        .await
        .map_err(text)?;
    let pc: Option<String> = sqlx::query_scalar("SELECT value FROM settings WHERE key = 'pc_id'")
        .fetch_optional(&mut db)
        .await
        .map_err(text)?;
    let files: Vec<(String, String)> = sqlx::query_as("SELECT id, path FROM data_files")
        .fetch_all(&mut db)
        .await
        .map_err(text)?;
    db.close().await.map_err(text)?;

    // Without a name for this PC nothing has ever been saved from it
    let Some(pc) = pc else { return Ok(()) };
    for (id, path) in files {
        if let Err(e) = flush(Path::new(&path), app_db, &id, &pc).await {
            log::warn!("Could not save to {path}: {e}");
        }
    }
    Ok(())
}

pub fn flush_on_exit<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let Ok(db) = app_db(app) else { return };
    let saved = tauri::async_runtime::block_on(async {
        let _busy = BUSY.lock().await;
        tokio::time::timeout(Duration::from_secs(15), flush_all(&db)).await
    });
    match saved {
        Ok(Ok(())) => {}
        Ok(Err(e)) => log::warn!("Could not save data files on exit: {e}"),
        Err(_) => log::warn!("Saving data files on exit took too long"),
    }
}

/// For the mail providers, which keep complete messages in the data file.
pub async fn store_raw(app: &tauri::AppHandle, file: &Path, account_id: &str, items: &[(String, Vec<u8>)]) -> Result<(), String> {
    let _busy = BUSY.lock().await;
    save_raw(file, &app_db(app)?, account_id, items).await
}

pub async fn load_raw(app: &tauri::AppHandle, file: &Path, account_id: &str, message_id: &str) -> Result<Vec<u8>, String> {
    let _busy = BUSY.lock().await;
    read_raw(file, &app_db(app)?, account_id, message_id).await
}

fn app_db<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<PathBuf, String> {
    crate::db::path(app).map_err(|e| e.to_string())
}

/// One operation on data files at a time, so that they do not lock each other out.
static BUSY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[tauri::command]
pub async fn data_file_create(app: tauri::AppHandle, path: String, id: String) -> Result<(), String> {
    let _busy = BUSY.lock().await;
    create(Path::new(&path), &app_db(&app)?, &id).await
}

#[tauri::command]
pub async fn data_file_inspect(app: tauri::AppHandle, path: String) -> Result<DataFileInfo, String> {
    let _busy = BUSY.lock().await;
    inspect(Path::new(&path), &app_db(&app)?).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlushResult {
    up_to: i64,
    changed_elsewhere: bool,
}

#[tauri::command]
pub async fn data_file_flush(app: tauri::AppHandle, path: String, id: String, pc: String) -> Result<FlushResult, String> {
    let _busy = BUSY.lock().await;
    Ok(match flush(Path::new(&path), &app_db(&app)?, &id, &pc).await? {
        Flushed::UpTo(up_to) => FlushResult { up_to, changed_elsewhere: false },
        Flushed::ChangedElsewhere(up_to) => FlushResult { up_to, changed_elsewhere: true },
    })
}

#[tauri::command]
pub async fn data_file_export(app: tauri::AppHandle, path: String, account_id: String) -> Result<(), String> {
    let _busy = BUSY.lock().await;
    export(Path::new(&path), &app_db(&app)?, &account_id).await
}

#[tauri::command]
pub async fn data_file_load(app: tauri::AppHandle, path: String, account_id: String, pc: String) -> Result<(), String> {
    let _busy = BUSY.lock().await;
    load(Path::new(&path), &app_db(&app)?, &account_id, &pc).await
}

#[tauri::command]
pub async fn data_file_copy(app: tauri::AppHandle, path: String, target: String) -> Result<(), String> {
    let _busy = BUSY.lock().await;
    copy(Path::new(&path), &app_db(&app)?, Path::new(&target)).await
}

/// Forget the complete copy of messages that turned out not to be needed.
#[tauri::command]
pub async fn data_file_delete_raw(
    app: tauri::AppHandle,
    path: String,
    account_id: String,
    message_ids: Vec<String>,
) -> Result<(), String> {
    let _busy = BUSY.lock().await;
    let mut db = open(Path::new(&path), &app_db(&app)?, false).await?;
    for id in message_ids {
        sqlx::query("DELETE FROM main.raw_messages WHERE account_id = ? AND message_id = ?")
            .bind(&account_id)
            .bind(id)
            .execute(&mut db)
            .await
            .map_err(text)?;
    }
    db.close().await.map_err(text)
}

/// Complete messages, each as base64url, as the mail providers hand them over.
#[tauri::command]
pub async fn data_file_save_raw(
    app: tauri::AppHandle,
    path: String,
    account_id: String,
    messages: Vec<(String, String)>,
) -> Result<(), String> {
    let _busy = BUSY.lock().await;
    let items = messages
        .into_iter()
        .map(|(id, raw)| Ok((id, URL_SAFE_NO_PAD.decode(raw.trim_end_matches('=')).map_err(|e| e.to_string())?)))
        .collect::<Result<Vec<_>, String>>()?;
    save_raw(Path::new(&path), &app_db(&app)?, &account_id, &items).await
}

#[tauri::command]
pub async fn data_file_read_raw(
    app: tauri::AppHandle,
    path: String,
    account_id: String,
    message_id: String,
) -> Result<String, String> {
    let _busy = BUSY.lock().await;
    let raw = read_raw(Path::new(&path), &app_db(&app)?, &account_id, &message_id).await?;
    Ok(URL_SAFE_NO_PAD.encode(raw))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Pc {
        db: PathBuf,
    }

    /// A folder standing in for the desk: PCs' databases and a data file.
    fn desk(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("riemail-df-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    impl Pc {
        async fn new(dir: &Path, name: &str) -> Pc {
            let pc = Pc { db: dir.join(format!("{name}.db")) };
            for sql in [
                "CREATE TABLE accounts (id TEXT PRIMARY KEY, email TEXT, display_name TEXT, provider TEXT, history_id TEXT, data_file_id TEXT, imap_password TEXT)",
                "CREATE TABLE threads (id TEXT, account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE, subject TEXT, PRIMARY KEY (account_id, id))",
                "CREATE TABLE messages (id TEXT, account_id TEXT, thread_id TEXT, subject TEXT, is_read INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (account_id, id),
                   FOREIGN KEY (account_id, thread_id) REFERENCES threads(account_id, id) ON DELETE CASCADE)",
                "CREATE TABLE data_file_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT, table_name TEXT, row_key TEXT)",
                "INSERT INTO accounts VALUES ('a', 'me@example.com', 'Me', 'pop3', NULL, 'f', 'secret-password')",
            ] {
                pc.run(sql).await;
            }
            pc
        }

        async fn connect(&self) -> SqliteConnection {
            SqliteConnectOptions::new()
                .filename(&self.db)
                .create_if_missing(true)
                .journal_mode(SqliteJournalMode::Wal)
                .connect()
                .await
                .unwrap()
        }

        async fn run(&self, sql: &str) {
            let mut db = self.connect().await;
            sqlx::query(checked(sql)).execute(&mut db).await.unwrap();
            db.close().await.unwrap();
        }

        /// As the app's triggers would note it.
        async fn note(&self, table: &str, id: &str) {
            let key = format!("[\"a\",\"{id}\"]");
            self.run(&format!(
                "INSERT INTO data_file_changes (account_id, table_name, row_key) VALUES ('a', '{table}', '{key}')"
            ))
            .await;
        }

        async fn add(&self, id: &str) {
            self.run(&format!("INSERT INTO threads VALUES ('t{id}', 'a', 's')")).await;
            self.run(&format!("INSERT INTO messages VALUES ('{id}', 'a', 't{id}', 'hello', 0)")).await;
            self.note("threads", &format!("t{id}")).await;
            self.note("messages", id).await;
        }

        async fn subjects(&self) -> Vec<String> {
            let mut db = self.connect().await;
            sqlx::query_scalar("SELECT id || ':' || subject FROM messages ORDER BY id").fetch_all(&mut db).await.unwrap()
        }
    }

    #[tokio::test]
    async fn mail_opens_on_another_pc_without_the_password() {
        let dir = desk("move");
        let (one, two) = (Pc::new(&dir, "one").await, Pc::new(&dir, "two").await);
        let file = dir.join("mail.riemail");
        create(&file, &one.db, "f").await.unwrap();
        one.add("m1").await;
        assert!(matches!(flush(&file, &one.db, "f", "pc1").await.unwrap(), Flushed::UpTo(n) if n > 0));

        let info = inspect(&file, &two.db).await.unwrap();
        assert_eq!(info.mailboxes[0].email, "me@example.com");
        assert_eq!(info.mailboxes[0].message_count, 1);
        load(&file, &two.db, "a", "pc2").await.unwrap();

        assert_eq!(two.subjects().await, ["m1:hello"]);
        let bytes = std::fs::read(&file).unwrap();
        assert!(!bytes.windows(15).any(|w| w == b"secret-password"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_file_used_on_another_pc_is_read_back() {
        let dir = desk("back");
        let (one, two) = (Pc::new(&dir, "one").await, Pc::new(&dir, "two").await);
        let file = dir.join("mail.riemail");
        create(&file, &one.db, "f").await.unwrap();
        one.add("m1").await;
        flush(&file, &one.db, "f", "pc1").await.unwrap();
        load(&file, &two.db, "a", "pc2").await.unwrap();
        two.add("m2").await;
        flush(&file, &two.db, "f", "pc2").await.unwrap();

        // Something was still waiting on the first PC
        one.run("DELETE FROM data_file_changes").await;
        one.run("UPDATE messages SET subject = 'edited'").await;
        one.note("messages", "m1").await;
        assert!(matches!(flush(&file, &one.db, "f", "pc1").await.unwrap(), Flushed::ChangedElsewhere(_)));
        load(&file, &one.db, "a", "pc1").await.unwrap();

        assert_eq!(one.subjects().await, ["m1:edited", "m2:hello"]);
        assert!(matches!(flush(&file, &one.db, "f", "pc1").await.unwrap(), Flushed::UpTo(_)));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn deleting_a_message_deletes_its_complete_copy() {
        let dir = desk("raw");
        let pc = Pc::new(&dir, "one").await;
        let file = dir.join("mail.riemail");
        create(&file, &pc.db, "f").await.unwrap();
        pc.add("m1").await;
        save_raw(&file, &pc.db, "a", &[("m1".into(), b"raw".to_vec())]).await.unwrap();
        flush(&file, &pc.db, "f", "pc1").await.unwrap();
        assert_eq!(read_raw(&file, &pc.db, "a", "m1").await.unwrap(), b"raw");

        pc.run("DELETE FROM messages").await;
        pc.note("messages", "m1").await;
        flush(&file, &pc.db, "f", "pc1").await.unwrap();

        assert!(read_raw(&file, &pc.db, "a", "m1").await.is_err());
        assert_eq!(inspect(&file, &pc.db).await.unwrap().mailboxes[0].message_count, 0);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_missing_or_foreign_file_is_refused() {
        let dir = desk("bad");
        let pc = Pc::new(&dir, "one").await;
        assert!(flush(&dir.join("gone.riemail"), &pc.db, "f", "pc1").await.unwrap_err().contains("cannot be found"));
        assert!(!dir.join("gone.riemail").exists());

        let other = dir.join("letter.txt");
        std::fs::write(&other, "x".repeat(2000)).unwrap();
        assert!(inspect(&other, &pc.db).await.unwrap_err().contains("not a RieMail"));
        assert_eq!(std::fs::read(&other).unwrap().len(), 2000);
        assert!(create(&other, &pc.db, "g").await.unwrap_err().contains("already exists"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_newer_backup_replaces_an_older_one_but_never_the_file_itself() {
        let dir = desk("again");
        let pc = Pc::new(&dir, "one").await;
        let (file, backup) = (dir.join("mail.riemail"), dir.join("backup.riemail"));
        create(&file, &pc.db, "f").await.unwrap();
        std::fs::write(&backup, b"older").unwrap();

        copy(&file, &pc.db, &backup).await.unwrap();

        assert_eq!(inspect(&backup, &pc.db).await.unwrap().id, "f");
        assert!(copy(&file, &pc.db, &file).await.is_err());
        assert_eq!(inspect(&file, &pc.db).await.unwrap().id, "f");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_copy_is_a_whole_data_file() {
        let dir = desk("copy");
        let pc = Pc::new(&dir, "one").await;
        let (file, backup) = (dir.join("mail.riemail"), dir.join("backup.riemail"));
        create(&file, &pc.db, "f").await.unwrap();
        pc.add("m1").await;
        flush(&file, &pc.db, "f", "pc1").await.unwrap();

        copy(&file, &pc.db, &backup).await.unwrap();

        assert_eq!(inspect(&backup, &pc.db).await.unwrap().mailboxes[0].message_count, 1);
        let _ = std::fs::remove_dir_all(dir);
    }
}

/// The same work on a database shaped exactly as the app's.
#[cfg(test)]
mod real_schema_tests {
    use super::*;

    async fn app_database(path: &Path) -> SqliteConnection {
        let mut db = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true)
            .journal_mode(SqliteJournalMode::Wal)
            .connect()
            .await
            .unwrap();
        sqlx::raw_sql(include_str!("../test-schema.sql")).execute(&mut db).await.unwrap();
        db
    }

    async fn counts(db: &mut SqliteConnection) -> Vec<(&'static str, i64)> {
        let mut result = Vec::new();
        for table in TABLES {
            let n = sqlx::query_scalar(checked(format!("SELECT COUNT(*) FROM {table}")))
                .fetch_one(&mut *db)
                .await
                .unwrap();
            result.push((*table, n));
        }
        result
    }

    #[tokio::test]
    async fn every_kind_of_row_reaches_the_other_pc() {
        let dir = std::env::temp_dir().join(format!("riemail-df-real-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let (one, two, file) = (dir.join("one.db"), dir.join("two.db"), dir.join("mail.riemail"));
        let mut first = app_database(&one).await;
        let mut second = app_database(&two).await;
        create(&file, &one, "f").await.unwrap();

        sqlx::raw_sql(
            "INSERT INTO accounts (id, email, provider, data_file_id, imap_host, imap_password)
               VALUES ('a', 'me@example.com', 'imap', 'f', 'imap.example.com', 'secret-password');
             INSERT INTO labels (id, account_id, name, type) VALUES ('INBOX', 'a', 'Inbox', 'system');
             INSERT INTO threads (id, account_id, subject) VALUES ('t', 'a', 'Hi');
             INSERT INTO messages (id, account_id, thread_id, subject, date, body_text)
               VALUES ('m', 'a', 't', 'Hi', 1, 'the lighthouse keeper');
             INSERT INTO attachments (id, message_id, account_id, filename, local_path)
               VALUES ('x', 'm', 'a', 'f.pdf', 'C:/cache/f.pdf');
             INSERT INTO thread_labels (thread_id, account_id, label_id) VALUES ('t', 'a', 'INBOX');
             INSERT INTO thread_categories (account_id, thread_id, category) VALUES ('a', 't', 'Primary');
             INSERT INTO folder_sync_state (account_id, folder_path, uidvalidity, last_uid) VALUES ('a', 'INBOX', 1, 5);
             INSERT INTO pop3_uidls (account_id, uidl, message_id, downloaded_at) VALUES ('a', 'u1', 'm', 1);
             INSERT INTO filter_rules (id, account_id, name, criteria_json, actions_json) VALUES ('r', 'a', 'n', '{}', '{}');
             INSERT INTO signatures (id, account_id, name, body_html) VALUES ('s', 'a', 'n', 'b');
             INSERT INTO templates (id, account_id, name, body_html) VALUES ('p', 'a', 'n', 'b');
             INSERT INTO smart_folders (id, account_id, name, query) VALUES ('sf', 'a', 'n', 'q');
             INSERT INTO quick_steps (id, account_id, name, actions_json) VALUES ('q', 'a', 'n', '[]');
             INSERT INTO tasks (id, account_id, title) VALUES ('k', 'a', 'n');",
        )
        .execute(&mut first)
        .await
        .unwrap();
        let written = counts(&mut first).await;
        // As when the app quits: files are read from its own tables
        sqlx::query("INSERT INTO settings (key, value) VALUES ('pc_id', 'pc1')").execute(&mut first).await.unwrap();
        sqlx::query("INSERT INTO data_files (id, path) VALUES ('f', ?)")
            .bind(file.to_string_lossy().into_owned())
            .execute(&mut first)
            .await
            .unwrap();
        flush_all(&one).await.unwrap();

        let info = inspect(&file, &two).await.unwrap();
        assert!(info.mailboxes[0].settings.as_deref().unwrap().contains("imap.example.com"));
        sqlx::query("INSERT INTO accounts (id, email, provider) VALUES ('a', 'me@example.com', 'imap')")
            .execute(&mut second)
            .await
            .unwrap();
        load(&file, &two, "a", "pc2").await.unwrap();

        let read = counts(&mut second).await;
        // The new account brings its own default labels, filters and so on
        for ((table, before), (_, after)) in written.iter().zip(&read) {
            assert!(*before > 0 && after >= before, "{table}: {before} written, {after} read");
        }
        // Search works on the loaded mail, and nothing is noted as a change
        let found: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM messages_fts WHERE messages_fts MATCH 'lighthouse'")
            .fetch_one(&mut second)
            .await
            .unwrap();
        let noted: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM data_file_changes")
            .fetch_one(&mut second)
            .await
            .unwrap();
        assert_eq!((found, noted), (1, 0));
        let path: Option<String> = sqlx::query_scalar("SELECT local_path FROM attachments")
            .fetch_one(&mut second)
            .await
            .unwrap();
        assert_eq!(path, None);
        assert!(!std::fs::read(&file).unwrap().windows(15).any(|w| w == b"secret-password"));
        let _ = std::fs::remove_dir_all(dir);
    }
}
