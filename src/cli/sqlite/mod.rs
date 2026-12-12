// SPDX-FileCopyrightText: (C) 2020 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

use crate::datetime::DateTime;
use crate::{
    datetime,
    elastic::{TAG_ARCHIVED, TAG_ESCALATED},
    eve::eve::{ensure_has_history, ensure_has_tags},
    eventrepo::AlertQueryOptions,
    server::metrics::Metrics,
    sqlite::{
        ConnectionBuilder, connection::init_event_db, eventrepo::SqliteEventRepo, info::Info,
    },
};
use anyhow::Result;
use clap::CommandFactory;
use clap::{ArgMatches, Command, FromArgMatches, Parser, Subcommand};
use futures::TryStreamExt;
use sqlx::Row;
use sqlx::sqlite::SqliteRow;
use std::{fs::File, io::Write, sync::Arc};
use tracing::info;

mod fts;

#[derive(Parser, Debug)]
#[command(name = "sqlite", about = "SQLite utilities")]
pub(crate) struct Args {
    #[clap(subcommand)]
    command: Commands,
}

#[derive(Subcommand, Debug)]
enum Commands {
    /// Dump EVE events from database
    Dump {
        /// Filename of SQLite database
        filename: String,
    },
    /// Load an EVE/JSON file
    Load(LoadArgs),
    /// Check, enable, disable FTS
    Fts(FtsArgs),
    /// Run an SQL query
    Query {
        #[arg(value_name = "DB_FILENAME")]
        filename: String,
        sql: String,
    },
    /// Information about an EveBox SQLite database
    Info(InfoArgs),
    /// Optimize an EveBox SQLite database
    Optimize(OptimizeArgs),
    /// Analyze an EveBox SQLite database
    Analyze { filename: String },
    /// Enable auto-vacuum
    EnableAutoVacuum { filename: String },
    /// Reindex the database (can take a long time)
    Reindex(ReindexArgs),
    /// Vacuum the database
    Vacuum { filename: String },
}

#[derive(Parser, Debug)]
struct ReindexArgs {
    /// Remove all existing indexes first
    #[arg(long)]
    remove: bool,

    /// Reindex without prompting.
    #[arg(long, short)]
    force: bool,

    filename: String,
}

#[derive(Parser, Debug)]
struct ScratchArgs {
    filename: String,
}

#[derive(Parser, Debug)]
struct InfoArgs {
    #[arg(long, help = "Count events")]
    count: bool,
    #[arg(from_global, id = "data-directory")]
    data_directory: Option<String>,
    filename: Option<String>,
}

#[derive(Parser, Debug)]
struct OptimizeArgs {
    filename: String,
}

#[derive(Parser, Debug)]
struct FtsArgs {
    #[clap(subcommand)]
    command: FtsCommand,
}

#[derive(Subcommand, Debug)]
enum FtsCommand {
    /// Enable FTS
    Enable {
        #[arg(long)]
        force: bool,
        #[arg(value_name = "DB_FILENAME")]
        filename: String,
    },
    /// Disable FTS
    Disable {
        #[arg(long)]
        force: bool,
        #[arg(value_name = "DB_FILENAME")]
        filename: String,
    },
    /// Check FTS integrity
    Check {
        #[arg(value_name = "DB_FILENAME")]
        filename: String,
    },

    /// Optimize FTS data
    Optimize {
        #[arg(value_name = "DB_FILENAME")]
        filename: String,
    },
}

#[derive(Debug, Parser)]
struct LoadArgs {
    /// Limit the number of events to count
    #[arg(long, value_name = "COUNT")]
    count: Option<usize>,
    /// EVE file to load into database (.xz supported)
    #[arg(short, long)]
    input: String,
    /// Filename of SQLite database
    filename: String,
}

pub fn command() -> Command {
    Args::command()
}

pub async fn main(args: &ArgMatches) -> anyhow::Result<()> {
    let args = Args::from_arg_matches(args)?;
    match &args.command {
        Commands::Dump { filename } => dump(filename).await,
        Commands::Load(args) => load(args).await,
        Commands::Fts(args) => fts::fts(args).await,
        Commands::Query { filename, sql } => query(filename, sql).await,
        Commands::Info(args) => info(args).await,
        Commands::Optimize(args) => optimize(args).await,
        Commands::Analyze { filename } => analyze(filename).await,
        Commands::EnableAutoVacuum { filename } => enable_auto_vacuum(filename).await,
        Commands::Reindex(args) => reindex(args).await,
        Commands::Vacuum { filename } => vacuum(filename).await,
    }
}

async fn info(args: &InfoArgs) -> Result<()> {
    let filename = if let Some(filename) = &args.filename {
        filename.to_string()
    } else if let Some(dir) = &args.data_directory {
        format!("{dir}/events.sqlite")
    } else {
        bail!("a filename or data directory must be specified");
    };

    let connection_builder = ConnectionBuilder::filename(Some(&filename));
    let mut conn = connection_builder.open_connection(false).await?;
    let pool = connection_builder.open_pool(false).await?;

    let min_rowid: i64 = sqlx::query_scalar("SELECT MIN(rowid) FROM events")
        .fetch_optional(&mut conn)
        .await?
        .unwrap_or(0);
    let max_rowid: i64 = sqlx::query_scalar("SELECT MAX(rowid) FROM events")
        .fetch_optional(&mut conn)
        .await?
        .unwrap_or(0);

    let mut info = Info::new(&mut conn);

    println!("Filename: {filename}");
    println!("Auto vacuum: {}", info.get_auto_vacuum().await?);
    println!("Journal mode: {}", info.get_journal_mode().await?);
    println!("Synchronous: {}", info.get_synchronous().await?);
    println!("FTS enabled: {}", info.has_table("fts").await?);

    let page_size = info.pragma_i64("PRAGMA page_size").await?;
    let page_count = info.pragma_i64("PRAGMA page_count").await?;
    let freelist_count = info.pragma_i64("PRAGMA freelist_count").await?;

    println!("Page size: {page_size}");
    println!("Page count: {page_count}");
    println!("Free list count: {freelist_count}");
    println!(
        "Data size (page size * page count): {}",
        page_size * page_count
    );

    println!("Minimum rowid: {min_rowid}");
    println!("Maximum rowid: {max_rowid}");

    if args.count {
        let event_count: i64 = sqlx::query_scalar("SELECT count(*) FROM events")
            .fetch_one(&pool)
            .await?;
        println!("Number of events: {event_count}");
    } else {
        println!("Number of events (estimate): {}", max_rowid - min_rowid);
    }

    let schema_version = info.schema_version().await?;
    println!("Schema version: {schema_version}");

    let min_timestamp = sqlx::query("SELECT MIN(timestamp) FROM events")
        .try_map(|row: SqliteRow| {
            let timestamp: i64 = row.try_get(0)?;
            Ok(DateTime::from_nanos(timestamp))
        })
        .fetch_optional(&pool)
        .await?;

    let max_timestamp = sqlx::query("SELECT MAX(timestamp) FROM events")
        .try_map(|row: SqliteRow| {
            let timestamp: i64 = row.try_get(0)?;
            Ok(DateTime::from_nanos(timestamp))
        })
        .fetch_optional(&pool)
        .await?;

    println!("Oldest event: {min_timestamp:?}");
    println!("Latest event: {max_timestamp:?}");

    Ok(())
}

async fn dump(filename: &str) -> Result<()> {
    let mut conn = ConnectionBuilder::filename(Some(filename))
        .open_connection(false)
        .await?;
    let stdout = std::io::stdout();
    let mut out = std::io::BufWriter::new(stdout.lock());
    dump_events(&mut conn, &mut out).await?;
    out.flush()?;
    Ok(())
}

/// Write every event in the database to `out` as EVE JSON, one per line,
/// with the EveBox state (archived, escalated, history) merged back in.
/// Events are written in rowid order.
pub(crate) async fn dump_events<W: std::io::Write>(
    conn: &mut sqlx::SqliteConnection,
    out: &mut W,
) -> Result<usize> {
    let mut rows =
        sqlx::query("SELECT source, archived, escalated, history FROM events ORDER BY rowid")
            .fetch(conn);
    let mut count = 0;
    while let Some(row) = rows.try_next().await? {
        let source: String = row.try_get(0)?;
        let archived: i8 = row.try_get(1)?;
        let escalated: i8 = row.try_get(2)?;
        let history: Option<String> = row.try_get(3)?;
        let mut event: serde_json::Value = serde_json::from_str(&source)?;
        let history = history
            .map(|h| serde_json::from_str::<serde_json::Value>(&h))
            .transpose()?
            .and_then(|h| h.as_array().cloned())
            .unwrap_or_default();
        restore_event_state(&mut event, archived > 0, escalated > 0, history);
        writeln!(out, "{event}")?;
        count += 1;
    }
    Ok(count)
}

/// Merge the EveBox state columns (archived, escalated, history) back
/// into the event so it can be restored on load, either into SQLite or
/// Elasticsearch.
fn restore_event_state(
    event: &mut serde_json::Value,
    archived: bool,
    escalated: bool,
    history: Vec<serde_json::Value>,
) {
    if archived || escalated {
        ensure_has_tags(event);
        if let serde_json::Value::Array(tags) = &mut event["tags"] {
            for (set, tag) in [(archived, TAG_ARCHIVED), (escalated, TAG_ESCALATED)] {
                if set && !tags.iter().any(|t| t == tag) {
                    tags.push(tag.into());
                }
            }
        }
    }
    if !history.is_empty() {
        ensure_has_history(event);
        event["evebox"]["history"] = serde_json::Value::Array(history);
    }
}

async fn load(args: &LoadArgs) -> Result<()> {
    use std::io::{BufRead, BufReader};

    let input = File::open(&args.input)?;
    let reader: Box<dyn BufRead> = if args.input.ends_with(".xz") {
        let decoder = xz2::read::XzDecoder::new_multi_decoder(input);
        Box::new(BufReader::new(decoder))
    } else {
        Box::new(BufReader::new(input))
    };

    let connection_builder = ConnectionBuilder::filename(Some(&args.filename));
    let mut conn = connection_builder.open_connection(true).await?;
    init_event_db(&mut conn).await?;
    info!("Loading events");
    let count = load_events(reader, conn, args.count).await?;
    info!("Loaded {count} events");
    Ok(())
}

/// Load EVE JSON events, one per line, from `reader` into the database.
/// Returns the number of events loaded.
pub(crate) async fn load_events<R: std::io::BufRead>(
    reader: R,
    conn: sqlx::SqliteConnection,
    limit: Option<usize>,
) -> Result<usize> {
    let mut count = 0;

    let conn = Arc::new(tokio::sync::Mutex::new(conn));
    let mut importer = crate::sqlite::importer::SqliteEventSink::new(
        conn,
        Arc::new(crate::server::metrics::Metrics::default()),
    );

    // This could be improved if the importer exposed some more inner
    // details so the caller could control the transaction.
    for line in reader.lines() {
        let line = line?;
        let eve: serde_json::Value = serde_json::from_str(&line)?;
        importer.submit(eve).await?;
        count += 1;
        if let Some(limit) = limit
            && count >= limit
        {
            break;
        }
        if count > 0 && count % 1000 == 0 {
            importer.commit().await?;
        }
    }
    importer.commit().await?;
    Ok(count)
}

async fn query(filename: &str, sql: &str) -> Result<()> {
    let mut conn = ConnectionBuilder::filename(Some(filename))
        .open_connection(false)
        .await?;
    let mut count = 0;
    let timer = std::time::Instant::now();
    // This CLI command intentionally executes the operator's SQL verbatim.
    let mut rows = sqlx::query(sqlx::AssertSqlSafe(sql)).fetch(&mut conn);
    while let Some(_row) = rows.try_next().await? {
        count += 1;
    }
    println!("Query returned {count} rows in {:?}", timer.elapsed());
    Ok(())
}

async fn optimize(args: &OptimizeArgs) -> Result<()> {
    let conn = ConnectionBuilder::filename(Some(&args.filename))
        .open_connection(false)
        .await?;
    let conn = Arc::new(tokio::sync::Mutex::new(conn));
    let pool = crate::sqlite::connection::open_pool(Some(&args.filename), false).await?;
    let repo = SqliteEventRepo::new(conn, pool.clone(), Arc::new(Metrics::default()));

    info!("Running inbox style query");
    let gte = datetime::DateTime::now().sub(time::Duration::days(1));
    repo.alerts(AlertQueryOptions {
        timestamp_gte: Some(gte),
        ..Default::default()
    })
    .await
    .map_err(|err| anyhow::anyhow!(format!("{}", err)))?;

    info!("Optimizing");
    let mut conn = crate::sqlite::connection::open_connection(Some(&args.filename), false).await?;
    sqlx::query("PRAGMA analysis_limit = 400")
        .execute(&mut conn)
        .await?;
    sqlx::query("PRAGMA optmize").execute(&mut conn).await?;
    info!("Done. If EveBox is running, it is recommended to restart it.");
    Ok(())
}

async fn analyze(filename: &str) -> Result<()> {
    match inquire::Confirm::new("This could take a while, do you want to continue?")
        .with_default(true)
        .prompt()
    {
        Err(_) | Ok(false) => return Ok(()),
        Ok(true) => {}
    }

    let mut conn = ConnectionBuilder::filename(Some(filename))
        .open_connection(false)
        .await?;
    sqlx::query("analyze").execute(&mut conn).await?;
    info!("Done");
    Ok(())
}

async fn enable_auto_vacuum(filename: &str) -> Result<()> {
    println!("WARNING: Enabling auto-vacuum could take a while.");
    println!("- Database will be unavailable while this operation is in progress.");
    if !confirm("Do you wish to continue") {
        return Ok(());
    }

    let mut conn = ConnectionBuilder::filename(Some(filename))
        .open_connection(false)
        .await?;

    let auto_vacuum: i64 = sqlx::query_scalar("PRAGMA auto_vacuum")
        .fetch_one(&mut conn)
        .await?;
    if auto_vacuum == 1 {
        println!("Auto-vacuum already enabled");
        return Ok(());
    }
    crate::sqlite::util::enable_auto_vacuum(&mut conn).await?;
    let auto_vacuum: i64 = sqlx::query_scalar("PRAGMA auto_vacuum")
        .fetch_one(&mut conn)
        .await?;
    println!("Auto vacuum is now {auto_vacuum}");
    Ok(())
}

async fn reindex(args: &ReindexArgs) -> Result<()> {
    println!("WARNING: Reindexing can take a while.");
    println!("- Database availability will be limited.");
    if !args.force && !confirm("Do you wish to continue?") {
        return Ok(());
    }

    let mut conn = ConnectionBuilder::filename(Some(args.filename.to_string()))
        .open_connection(false)
        .await?;

    if args.remove {
        let rows: Vec<String> =
            sqlx::query_scalar("SELECT name FROM sqlite_master WHERE type = 'index'")
                .fetch_all(&mut conn)
                .await?;
        for index in &rows {
            if index.starts_with("sqlite") {
                continue;
            }
            info!("Dropping index {index}");
            crate::sqlite::connection::drop_index(&mut conn, index).await?;
        }
    }

    info!("Rebuilding indexes.");
    crate::sqlite::connection::update_indexes(&mut conn, true).await?;

    Ok(())
}

async fn vacuum(filename: &str) -> Result<()> {
    println!("WARNING: Vacuuming can take a while");
    println!("- Database availability will be limited.");
    if !confirm("Do you wish to continue?") {
        return Ok(());
    }

    let mut conn = ConnectionBuilder::filename(Some(filename))
        .open_connection(false)
        .await?;

    sqlx::query("VACUUM").execute(&mut conn).await?;

    Ok(())
}

fn confirm(msg: &str) -> bool {
    inquire::Confirm::new(msg).prompt().unwrap_or(false)
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn test_restore_event_state() {
        let mut event = serde_json::json!({"event_type": "alert", "tags": ["evebox.archived"]});
        let history = vec![serde_json::json!({"action": "archived"})];
        restore_event_state(&mut event, true, true, history);
        let tags = event["tags"].as_array().unwrap();
        assert_eq!(tags.len(), 2);
        assert!(tags.contains(&"evebox.archived".into()));
        assert!(tags.contains(&"evebox.escalated".into()));
        assert_eq!(event["evebox"]["history"][0]["action"], "archived");

        // No state: event is left untouched.
        let mut event = serde_json::json!({"event_type": "alert"});
        restore_event_state(&mut event, false, false, vec![]);
        assert!(event.get("tags").is_none());
        assert!(event.get("evebox").is_none());
    }
}
