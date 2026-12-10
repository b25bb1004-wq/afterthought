//! amem-mcp: stdio MCP server for Active Memory.

mod protocol;
mod server;
mod tools;

#[cfg(test)]
mod tests;

use amem_core::Store;
use anyhow::{Context, Result, bail};
use server::Server;
use std::io::{self, BufRead, Write};
use std::path::PathBuf;
use std::process::ExitCode;

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("amem-mcp: {err:#}");
            ExitCode::FAILURE
        }
    }
}

fn run() -> Result<()> {
    let (import_dir, rest) = split_flag(std::env::args().skip(1), "--import")?;
    let (vault, rest) = split_flag(rest, "--vault")?;
    let Some(db_path) = resolve_db_path(rest)? else {
        return Ok(());
    };
    if let Some(parent) = db_path.parent()
        && !parent.as_os_str().is_empty()
    {
        std::fs::create_dir_all(parent)
            .with_context(|| format!("creating {}", parent.display()))?;
    }

    let store = Store::open(&db_path)?;
    if let Some(dir) = import_dir {
        let r = store.import_markdown_dir(&dir)?;
        eprintln!(
            "amem-mcp: imported {}: {} added, {} updated, {} removed, {} links, {} skipped",
            dir.display(),
            r.added,
            r.updated,
            r.removed,
            r.links,
            r.skipped
        );
        return Ok(());
    }
    let mut server = Server::new(store).with_vault(vault);
    eprintln!("amem-mcp: serving {}", db_path.display());

    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = io::BufReader::new(stdin.lock());
    let mut writer = stdout.lock();
    let mut buf = Vec::new();

    loop {
        buf.clear();
        let read = reader
            .read_until(b'\n', &mut buf)
            .context("reading stdin")?;
        if read == 0 {
            break;
        }
        let reply = match std::str::from_utf8(&buf) {
            Ok(line) => server.handle_line(line),
            Err(err) => Some(protocol::err_response(
                serde_json::Value::Null,
                protocol::PARSE_ERROR,
                format!("Parse error: invalid UTF-8 ({err})"),
            )),
        };
        if let Some(reply) = reply {
            let encoded = serde_json::to_string(&reply).context("serializing reply")?;
            if let Err(err) = writeln!(writer, "{encoded}").and_then(|()| writer.flush()) {
                if err.kind() == io::ErrorKind::BrokenPipe {
                    break;
                }
                return Err(err).context("writing stdout");
            }
        }
    }

    Ok(())
}

/// Pull `<flag> <folder>` out of the args. `--import` re-imports a markdown folder and exits;
/// `--vault` is the folder `memory_write` writes notes into.
fn split_flag(
    args: impl IntoIterator<Item = String>,
    flag: &str,
) -> Result<(Option<PathBuf>, Vec<String>)> {
    let mut iter = args.into_iter();
    let (mut dir, mut rest) = (None, Vec::new());
    while let Some(arg) = iter.next() {
        if arg == flag {
            let Some(val) = iter.next().filter(|v| !v.is_empty()) else {
                bail!("{flag} requires a folder");
            };
            dir = Some(PathBuf::from(val));
        } else {
            rest.push(arg);
        }
    }
    Ok((dir, rest))
}

/// Resolve DB path from `--db <path>`, else `AMEM_DB`, else `amem_core::default_db_path()`.
/// Returns `Ok(None)` after printing `--help` or `--version` to stderr.
fn resolve_db_path(args: impl IntoIterator<Item = String>) -> Result<Option<PathBuf>> {
    let mut iter = args.into_iter();
    let mut cli_db: Option<PathBuf> = None;

    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--db" => {
                let Some(val) = iter.next() else {
                    bail!("--db requires a path");
                };
                if val.is_empty() {
                    bail!("--db path cannot be empty");
                }
                cli_db = Some(PathBuf::from(val));
            }
            "-h" | "--help" => {
                eprintln!("Usage: amem-mcp [--db <path>] [--import <folder>] [--vault <folder>]");
                return Ok(None);
            }
            "-V" | "--version" => {
                eprintln!("amem-mcp {}", env!("CARGO_PKG_VERSION"));
                return Ok(None);
            }
            _ => {
                if let Some(val) = arg.strip_prefix("--db=") {
                    if val.is_empty() {
                        bail!("--db path cannot be empty");
                    }
                    cli_db = Some(PathBuf::from(val));
                } else {
                    bail!("unknown argument: {arg}");
                }
            }
        }
    }

    if let Some(path) = cli_db {
        return Ok(Some(path));
    }
    if let Some(env_path) = std::env::var_os("AMEM_DB")
        && !env_path.is_empty()
    {
        return Ok(Some(PathBuf::from(env_path)));
    }
    Ok(Some(amem_core::default_db_path()?))
}
