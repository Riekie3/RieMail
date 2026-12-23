// Modified for RieMail by Rie Sources. See NOTICE.
//! The app database.
//!
//! The frontend sends `BEGIN`, the writes and `COMMIT` as separate calls to
//! tauri-plugin-sql. The plugin's default pool holds several connections, so
//! those calls could land on different ones. The writes then ran outside the
//! transaction and a write lock was left behind ("database is locked",
//! "cannot commit - no transaction is active").
//!
//! A pool with exactly one connection, which is never recycled, keeps every
//! call on the same connection.

use std::path::Path;
use std::time::Duration;

use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions};
use sqlx::SqlitePool;
use tauri::Manager;
use tauri_plugin_sql::{DbInstances, DbPool};

/// Must match the name the frontend passes to `Database.get`.
const DB_URL: &str = "sqlite:riemail.db";
const DB_FILE: &str = "riemail.db";

async fn open_pool(path: &Path) -> Result<SqlitePool, sqlx::Error> {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .busy_timeout(Duration::from_secs(10));

    SqlitePoolOptions::new()
        .max_connections(1)
        .min_connections(1)
        // Replacing the connection would silently drop an open transaction
        .idle_timeout(None)
        .max_lifetime(None)
        .acquire_timeout(Duration::from_secs(60))
        .connect_with(options)
        .await
}

pub fn path<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<std::path::PathBuf> {
    Ok(app.path().app_config_dir()?.join(DB_FILE))
}

/// Open the database and hand it to tauri-plugin-sql.
/// Call from the app setup hook, after the plugin has been registered.
pub fn register<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<(), Box<dyn std::error::Error>> {
    std::fs::create_dir_all(app.path().app_config_dir()?)?;
    let file = path(app)?;

    tauri::async_runtime::block_on(async {
        let pool = open_pool(&file).await?;
        app.state::<DbInstances>()
            .0
            .write()
            .await
            .insert(DB_URL.to_string(), DbPool::Sqlite(pool));
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn temp_pool(name: &str) -> (SqlitePool, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!("riemail-{name}-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let pool = open_pool(&path).await.unwrap();
        run(&pool, "CREATE TABLE t (x INTEGER)").await;
        (pool, path)
    }

    /// Each call borrows a connection from the pool, as the plugin does
    async fn run(pool: &SqlitePool, sql: &'static str) {
        sqlx::query(sql).execute(pool).await.unwrap();
    }

    async fn count(pool: &SqlitePool) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM t")
            .fetch_one(pool)
            .await
            .unwrap()
    }

    async fn cleanup(pool: SqlitePool, path: std::path::PathBuf) {
        pool.close().await;
        let _ = std::fs::remove_file(path);
    }

    #[tokio::test]
    async fn rollback_sent_as_separate_calls_undoes_the_writes() {
        let (pool, path) = temp_pool("rollback").await;

        run(&pool, "BEGIN TRANSACTION").await;
        run(&pool, "INSERT INTO t VALUES (1)").await;
        run(&pool, "ROLLBACK").await;

        assert_eq!(count(&pool).await, 0);
        cleanup(pool, path).await;
    }

    #[tokio::test]
    async fn writes_arriving_during_a_transaction_do_not_hit_a_lock() {
        let (pool, path) = temp_pool("concurrent").await;

        run(&pool, "BEGIN TRANSACTION").await;
        run(&pool, "INSERT INTO t VALUES (1)").await;
        let other = pool.clone();
        tokio::spawn(async move { run(&other, "INSERT INTO t VALUES (2)").await })
            .await
            .unwrap();
        run(&pool, "COMMIT").await;

        assert_eq!(count(&pool).await, 2);
        cleanup(pool, path).await;
    }
}
