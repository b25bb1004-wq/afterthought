//! Import a folder of markdown notes (an Obsidian vault works): one memory per file,
//! `[[wikilinks]]` become static links. Re-importing the same folder is idempotent.

use crate::{ImportReport, Store, add_tx, link_tx, now_ms, update_tx};
use anyhow::{Context, Result};
use rusqlite::{Connection, OptionalExtension};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

fn collect_md(dir: &Path, out: &mut Vec<PathBuf>) -> Result<()> {
    for entry in std::fs::read_dir(dir).with_context(|| format!("reading {}", dir.display()))? {
        let path = entry?.path();
        let hidden = path
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.starts_with('.'));
        if hidden {
            continue; // .obsidian, .git, .trash
        }
        if path.is_dir() {
            collect_md(&path, out)?;
        } else if path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("md"))
        {
            out.push(path);
        }
    }
    Ok(())
}

/// Targets of `[[target]]`, `[[target|alias]]`, `[[folder/target#heading]]`.
pub(crate) fn wikilinks(body: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = body;
    while let Some(start) = rest.find("[[") {
        let after = &rest[start + 2..];
        let Some(end) = after.find("]]") else { break };
        let inner = &after[..end];
        let target = inner
            .split('|')
            .next()
            .unwrap_or("")
            .split('#')
            .next()
            .unwrap_or("");
        let target = target.rsplit('/').next().unwrap_or("").trim();
        let target = target.strip_suffix(".md").unwrap_or(target);
        if !target.is_empty() {
            out.push(target.to_string());
        }
        rest = &after[end + 2..];
    }
    out
}

#[derive(PartialEq)]
enum Change {
    Added,
    Updated,
    Unchanged,
}

fn file_title(f: &Path) -> String {
    f.file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Untitled")
        .to_string()
}

/// One file -> one memory, keyed by its path (`source`), so re-imports keep the id and learned links.
fn upsert_tx(c: &Connection, f: &Path, title: &str, body: &str, now: i64) -> Result<(i64, Change)> {
    let source = f.to_string_lossy().replace('\\', "/");
    let existing: Option<(i64, String)> = c
        .query_row(
            "SELECT id, body FROM memories WHERE source = ?1",
            [&source],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    Ok(match existing {
        Some((id, old)) if old != body => {
            update_tx(c, id, title, body, now)?;
            (id, Change::Updated)
        }
        Some((id, _)) => (id, Change::Unchanged),
        None => (add_tx(c, title, body, Some(&source), now)?, Change::Added),
    })
}

/// The folder is the source of truth: drop memories imported from under `dir` whose file is gone
/// (deleted, renamed, or moved into a hidden folder). Unreadable files still count as present.
fn prune_missing_tx(c: &Connection, dir: &Path, files: &[PathBuf]) -> Result<usize> {
    let mut prefix = dir.to_string_lossy().replace('\\', "/");
    if !prefix.ends_with('/') {
        prefix.push('/');
    }
    let present: HashSet<String> = files
        .iter()
        .map(|f| f.to_string_lossy().replace('\\', "/"))
        .collect();
    let mut stmt = c.prepare("SELECT id, source FROM memories WHERE source IS NOT NULL")?;
    let stale: Vec<i64> = stmt
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?
        .filter_map(|row| row.ok())
        .filter(|(_, s)| s.starts_with(&prefix) && !present.contains(s))
        .map(|(id, _)| id)
        .collect();
    for id in &stale {
        c.execute("DELETE FROM memories WHERE id = ?1", [id])?;
    }
    Ok(stale.len())
}

impl Store {
    /// Write-through for a single markdown file that already exists on disk: upsert it by path
    /// (same identity as `import_markdown_dir`) and link its `[[wikilinks]]` to memories with
    /// those titles. Returns the memory id.
    pub fn upsert_markdown_file(&self, f: &Path) -> Result<i64> {
        let body =
            std::fs::read_to_string(f).with_context(|| format!("reading {}", f.display()))?;
        let title = file_title(f);
        let now = now_ms();
        self.write(|c| {
            let (id, _) = upsert_tx(c, f, &title, &body, now)?;
            for target in wikilinks(&body) {
                let t: Option<i64> = c
                    .query_row(
                        "SELECT id FROM memories WHERE lower(title) = lower(?1) ORDER BY id LIMIT 1",
                        [&target],
                        |r| r.get(0),
                    )
                    .optional()?;
                if let Some(t) = t.filter(|&t| t != id) {
                    link_tx(c, id, t, now, false)?;
                }
            }
            Ok(id)
        })
    }

    pub fn import_markdown_dir(&self, dir: &Path) -> Result<ImportReport> {
        let mut files = Vec::new();
        collect_md(dir, &mut files)?;
        files.sort();
        let now = now_ms();
        self.write(|c| {
            let mut rep = ImportReport::default();
            let mut by_title: HashMap<String, i64> = HashMap::new();
            let mut bodies: Vec<(i64, String)> = Vec::new();
            for f in &files {
                let Ok(body) = std::fs::read_to_string(f) else {
                    rep.skipped += 1;
                    continue;
                };
                let title = file_title(f);
                let (id, change) = upsert_tx(c, f, &title, &body, now)?;
                match change {
                    Change::Added => rep.added += 1,
                    Change::Updated => rep.updated += 1,
                    Change::Unchanged => {}
                }
                by_title.insert(title.to_lowercase(), id);
                bodies.push((id, body));
            }
            rep.removed = prune_missing_tx(c, dir, &files)?;
            for (id, body) in &bodies {
                for target in wikilinks(body) {
                    if let Some(&t) = by_title.get(&target.to_lowercase())
                        && link_tx(c, *id, t, now, false)?
                    {
                        rep.links += 1;
                    }
                }
            }
            Ok(rep)
        })
    }
}
