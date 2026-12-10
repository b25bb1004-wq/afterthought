//! amem-core: the memory store behind Afterthought.
//!
//! Memories live in one SQLite file. Search is SQLite FTS5 (BM25). Related memories "come to mind"
//! by spreading activation (personalised PageRank) over a graph with two kinds of edges:
//! `link` (static, e.g. `[[wikilinks]]`) and `hebb` (learned: memories used together in a session
//! get a stronger link, and the link fades with time). See docs/SPEC.md for the exact mechanism.

mod import;
mod recall;
#[cfg(feature = "semantic")]
pub mod semantic;
#[cfg(feature = "semantic")]
pub use semantic::Embedder;

use anyhow::{Context, Result, bail};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct Memory {
    pub id: i64,
    pub title: String,
    pub body: String,
    pub source: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub uses: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct MemorySummary {
    pub id: i64,
    pub title: String,
    pub updated_at: i64,
    pub uses: i64,
}

/// A search result. `score` is BM25 flipped so that higher is better.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct Hit {
    pub id: i64,
    pub title: String,
    pub snippet: String,
    pub score: f64,
}

/// What activation spreads from: the memories open now and/or a search query.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", default)]
pub struct Cue {
    pub query: Option<String>,
    pub open_ids: Vec<i64>,
    /// Never return these ids.
    pub exclude_ids: Vec<i64>,
    /// Drop every seed (open ids and search hits) from the output, leaving only what spread.
    pub exclude_seeds: bool,
}

/// Why a memory came to mind. kind: "linked" | "used_together" | "matches_search" | "via".
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct Reason {
    pub kind: String,
    pub with_id: Option<i64>,
    pub with_title: Option<String>,
    pub count: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct Suggestion {
    pub id: i64,
    pub title: String,
    pub snippet: String,
    pub activation: f64,
    pub reasons: Vec<Reason>,
}

/// An edge as seen from one memory. `weight` is the effective (decayed) weight at the time asked.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct Edge {
    pub other: i64,
    pub other_title: String,
    pub kind: String,
    pub weight: f64,
    pub count: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct ImportReport {
    pub added: usize,
    pub updated: usize,
    pub links: usize,
    pub skipped: usize,
    /// Memories whose file under the imported folder no longer exists.
    #[serde(default)]
    pub removed: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct Stats {
    pub memories: i64,
    pub links: i64,
    pub hebb_edges: i64,
    pub uses: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct Params {
    /// Hebbian learning rate: w += eta * (1 - w).
    pub eta: f64,
    /// Learned links fade with time constant tau (days).
    pub tau_days: f64,
    /// Uses within this many minutes in the same session wire together...
    pub window_min: f64,
    /// ...looking back at most this many uses.
    pub window_uses: usize,
    /// Spreading strength is 1 - alpha per hop (v1: PageRank restart probability).
    pub alpha: f64,
    /// Spreading iterations (= hops).
    pub steps: usize,
    pub w_link: f64,
    pub w_hebb: f64,
    /// How many search hits seed the activation.
    pub seed_hits: usize,
    /// Share of seed mass given to open memories when a query is also present.
    pub beta_open: f64,
    /// Rank spread nodes by activation / degree^hub_penalty (0 = off).
    pub hub_penalty: f64,
    /// false (default): additive spreading, a = a0 + g P^T a0 + ... (g = 1 - alpha).
    /// true: v1 personalised PageRank, kept only as a benchmark ablation (see recall.rs).
    pub conserve_mass: bool,
}

impl Default for Params {
    fn default() -> Self {
        Params {
            eta: 0.2,
            tau_days: 30.0,
            window_min: 30.0,
            window_uses: 10,
            alpha: 0.5,
            steps: 3,
            w_link: 1.0,
            w_hebb: 1.0,
            seed_hits: 20,
            beta_open: 0.7,
            hub_penalty: 0.0,
            conserve_mass: false,
        }
    }
}

impl Params {
    fn tau_ms(&self) -> f64 {
        self.tau_days * 86_400_000.0
    }
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// The one DB location the app, the MCP server and the "Connect AI" config all agree on.
pub fn default_db_path() -> Result<PathBuf> {
    let base = if cfg!(windows) {
        std::env::var_os("APPDATA").map(PathBuf::from)
    } else if cfg!(target_os = "macos") {
        std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Application Support"))
    } else {
        std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share")))
    };
    let dir = base
        .context("no home or app-data directory")?
        .join("active-memory");
    std::fs::create_dir_all(&dir).with_context(|| format!("creating {}", dir.display()))?;
    Ok(dir.join("memory.db"))
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS memories(
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, source TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, uses INTEGER NOT NULL DEFAULT 0);
CREATE UNIQUE INDEX IF NOT EXISTS memories_source ON memories(source) WHERE source IS NOT NULL;
CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
  title, body, content='memories', content_rowid='id', tokenize='porter unicode61');
CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
  INSERT INTO memories_fts(rowid, title, body) VALUES (new.id, new.title, new.body); END;
CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
  INSERT INTO memories_fts(memories_fts, rowid, title, body) VALUES ('delete', old.id, old.title, old.body); END;
CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE OF title, body ON memories BEGIN
  INSERT INTO memories_fts(memories_fts, rowid, title, body) VALUES ('delete', old.id, old.title, old.body);
  INSERT INTO memories_fts(rowid, title, body) VALUES (new.id, new.title, new.body); END;
CREATE TABLE IF NOT EXISTS edges(
  a INTEGER NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  b INTEGER NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('link', 'hebb', 'block')),
  weight REAL NOT NULL, count INTEGER NOT NULL DEFAULT 0, last_at INTEGER NOT NULL,
  PRIMARY KEY (a, b, kind), CHECK (a < b));
CREATE INDEX IF NOT EXISTS edges_b ON edges(b, a, kind);
CREATE TABLE IF NOT EXISTS uses(
  id INTEGER NOT NULL REFERENCES memories(id) ON DELETE CASCADE, session TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS uses_session ON uses(session, at);
CREATE INDEX IF NOT EXISTS uses_id ON uses(id);
CREATE TABLE IF NOT EXISTS embeddings(
  memory_id INTEGER PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE,
  model TEXT NOT NULL, hash INTEGER NOT NULL, vec BLOB NOT NULL);
";

pub struct Store {
    conn: Connection,
    params: Params,
}

fn pair(a: i64, b: i64) -> (i64, i64) {
    if a < b { (a, b) } else { (b, a) }
}

impl Store {
    pub fn open(path: &Path) -> Result<Store> {
        let conn = Connection::open(path).with_context(|| format!("opening {}", path.display()))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        Self::init(conn)
    }

    pub fn open_in_memory() -> Result<Store> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(conn: Connection) -> Result<Store> {
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.execute_batch(SCHEMA)?;
        Ok(Store {
            conn,
            params: Params::default(),
        })
    }

    pub fn params(&self) -> &Params {
        &self.params
    }

    pub fn set_params(&mut self, p: Params) {
        self.params = p;
    }

    /// Writes take the write lock up front (BEGIN IMMEDIATE) so the app and MCP servers
    /// sharing the file wait on busy_timeout instead of failing on a lock upgrade.
    fn write<T>(&self, f: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let out = f(&tx)?;
        tx.commit()?;
        Ok(out)
    }

    /// Changes when another connection commits; poll it to refresh a UI.
    pub fn data_version(&self) -> Result<i64> {
        Ok(self
            .conn
            .pragma_query_value(None, "data_version", |r| r.get(0))?)
    }

    pub fn add(&self, title: &str, body: &str, source: Option<&str>) -> Result<i64> {
        self.write(|c| add_tx(c, title, body, source, now_ms()))
    }

    pub fn update(&self, id: i64, title: &str, body: &str) -> Result<()> {
        self.write(|c| update_tx(c, id, title, body, now_ms()))
    }

    pub fn delete(&self, id: i64) -> Result<()> {
        self.write(|c| {
            if c.execute("DELETE FROM memories WHERE id = ?1", [id])? == 0 {
                bail!("memory {id} not found");
            }
            Ok(())
        })
    }

    pub fn get(&self, id: i64) -> Result<Option<Memory>> {
        Ok(self
            .conn
            .query_row(
                "SELECT id, title, body, source, created_at, updated_at, uses FROM memories WHERE id = ?1",
                [id],
                |r| {
                    Ok(Memory {
                        id: r.get(0)?,
                        title: r.get(1)?,
                        body: r.get(2)?,
                        source: r.get(3)?,
                        created_at: r.get(4)?,
                        updated_at: r.get(5)?,
                        uses: r.get(6)?,
                    })
                },
            )
            .optional()?)
    }

    pub fn list_recent(&self, limit: usize) -> Result<Vec<MemorySummary>> {
        let mut st = self.conn.prepare(
            "SELECT id, title, updated_at, uses FROM memories ORDER BY updated_at DESC, id DESC LIMIT ?1",
        )?;
        let rows = st.query_map([limit as i64], |r| {
            Ok(MemorySummary {
                id: r.get(0)?,
                title: r.get(1)?,
                updated_at: r.get(2)?,
                uses: r.get(3)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Full-text search. Never fails on odd user input: the query is reduced to plain terms.
    pub fn search(&self, query: &str, k: usize) -> Result<Vec<Hit>> {
        let Some(fts) = fts_query(query) else {
            return Ok(vec![]);
        };
        let mut st = self.conn.prepare(
            "SELECT m.id, m.title, snippet(memories_fts, 1, '', '', '...', 16), -bm25(memories_fts, 5.0, 1.0)
             FROM memories_fts JOIN memories m ON m.id = memories_fts.rowid
             WHERE memories_fts MATCH ?1 ORDER BY bm25(memories_fts, 5.0, 1.0), m.id LIMIT ?2",
        )?;
        let rows = st.query_map(params![fts, k as i64], |r| {
            Ok(Hit {
                id: r.get(0)?,
                title: r.get(1)?,
                snippet: r.get(2)?,
                score: r.get(3)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Static link (weight 1). Linking a memory to itself is a no-op. Clears a "not related" block.
    pub fn link(&self, a: i64, b: i64) -> Result<()> {
        self.write(|c| link_tx(c, a, b, now_ms(), true).map(|_| ()))
    }

    /// "Not related": remove every edge between a and b and stop them from re-learning one.
    pub fn unlink(&self, a: i64, b: i64) -> Result<()> {
        if a == b {
            return Ok(());
        }
        let (a, b) = pair(a, b);
        self.write(|c| {
            c.execute("DELETE FROM edges WHERE a = ?1 AND b = ?2", [a, b])?;
            c.execute(
                "INSERT INTO edges(a, b, kind, weight, count, last_at) VALUES (?1, ?2, 'block', 0, 0, ?3)",
                params![a, b, now_ms()],
            )?;
            Ok(())
        })
    }

    pub fn touch(&self, id: i64, session: &str) -> Result<()> {
        self.touch_at(id, session, now_ms())
    }

    /// Record a use and apply the Hebbian update with the other memories used in the same
    /// session within the window. `now` is explicit so the benchmark can run its own clock.
    pub fn touch_at(&self, id: i64, session: &str, now: i64) -> Result<()> {
        let p = self.params.clone();
        self.write(|c| {
            if c.execute("UPDATE memories SET uses = uses + 1 WHERE id = ?1", [id])? == 0 {
                bail!("memory {id} not found");
            }
            let since = now - (p.window_min * 60_000.0) as i64;
            let mut others: Vec<i64> = {
                let mut st = c.prepare(
                    "SELECT id FROM uses WHERE session = ?1 AND at >= ?2 ORDER BY at DESC LIMIT ?3",
                )?;
                let rows =
                    st.query_map(params![session, since, p.window_uses as i64], |r| r.get(0))?;
                rows.collect::<rusqlite::Result<_>>()?
            };
            others.sort_unstable();
            others.dedup();
            c.execute(
                "INSERT INTO uses(id, session, at) VALUES (?1, ?2, ?3)",
                params![id, session, now],
            )?;
            for j in others.into_iter().filter(|&j| j != id) {
                hebb_tx(c, id, j, now, &p)?;
            }
            Ok(())
        })
    }

    pub fn recall(&self, cue: &Cue, k: usize) -> Result<Vec<Suggestion>> {
        self.recall_at(cue, k, now_ms())
    }

    /// All edges of one memory with effective weights at `now`, strongest first.
    pub fn neighbors(&self, id: i64, now: i64) -> Result<Vec<Edge>> {
        let mut out = Vec::new();
        for e in self.edges_of(id, now)? {
            out.push(Edge {
                other: e.other,
                other_title: self.title(e.other)?,
                kind: e.kind.to_string(),
                weight: e.weight,
                count: e.count,
            });
        }
        out.sort_by(|x, y| y.weight.total_cmp(&x.weight).then(x.other.cmp(&y.other)));
        Ok(out)
    }

    pub fn stats(&self) -> Result<Stats> {
        let q = |sql: &str| -> Result<i64> { Ok(self.conn.query_row(sql, [], |r| r.get(0))?) };
        Ok(Stats {
            memories: q("SELECT count(*) FROM memories")?,
            links: q("SELECT count(*) FROM edges WHERE kind = 'link'")?,
            hebb_edges: q("SELECT count(*) FROM edges WHERE kind = 'hebb'")?,
            uses: q("SELECT count(*) FROM uses")?,
        })
    }

    fn title(&self, id: i64) -> Result<String> {
        Ok(self
            .conn
            .query_row("SELECT title FROM memories WHERE id = ?1", [id], |r| {
                r.get(0)
            })
            .optional()?
            .unwrap_or_default())
    }

    fn snippet(&self, id: i64) -> Result<String> {
        let body: String = self
            .conn
            .query_row("SELECT body FROM memories WHERE id = ?1", [id], |r| {
                r.get(0)
            })
            .optional()?
            .unwrap_or_default();
        let flat = body.split_whitespace().collect::<Vec<_>>().join(" ");
        Ok(flat.chars().take(140).collect())
    }

    /// Edges of `id` (not blocks) with effective weights at `now`.
    fn edges_of(&self, id: i64, now: i64) -> Result<Vec<RawEdge>> {
        let mut st = self.conn.prepare_cached(
            "SELECT a, b, kind, weight, count, last_at FROM edges WHERE a = ?1 AND kind != 'block'
             UNION ALL
             SELECT a, b, kind, weight, count, last_at FROM edges WHERE b = ?1 AND kind != 'block'",
        )?;
        let rows = st.query_map([id], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, f64>(3)?,
                r.get::<_, i64>(4)?,
                r.get::<_, i64>(5)?,
            ))
        })?;
        let p = &self.params;
        let mut out = Vec::new();
        for row in rows {
            let (a, b, kind, w, count, last) = row?;
            let other = if a == id { b } else { a };
            let (kind, weight) = if kind == "link" {
                ("link", p.w_link * w)
            } else {
                ("hebb", p.w_hebb * w * decay(now - last, p.tau_ms()))
            };
            if weight > 0.0 {
                out.push(RawEdge {
                    other,
                    kind,
                    weight,
                    count,
                });
            }
        }
        Ok(out)
    }
}

#[derive(Debug, Clone)]
struct RawEdge {
    other: i64,
    kind: &'static str,
    weight: f64,
    count: i64,
}

fn decay(dt_ms: i64, tau_ms: f64) -> f64 {
    (-(dt_ms.max(0) as f64) / tau_ms).exp()
}

fn clean_title(title: &str, body: &str) -> String {
    let t = title.trim();
    if !t.is_empty() {
        return t.to_string();
    }
    let first = body
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("Untitled");
    first
        .trim_start_matches('#')
        .trim()
        .chars()
        .take(80)
        .collect()
}

fn add_tx(c: &Connection, title: &str, body: &str, source: Option<&str>, now: i64) -> Result<i64> {
    c.execute(
        "INSERT INTO memories(title, body, source, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)",
        params![clean_title(title, body), body, source, now],
    )?;
    Ok(c.last_insert_rowid())
}

fn update_tx(c: &Connection, id: i64, title: &str, body: &str, now: i64) -> Result<()> {
    let n = c.execute(
        "UPDATE memories SET title = ?2, body = ?3, updated_at = ?4 WHERE id = ?1",
        params![id, clean_title(title, body), body, now],
    )?;
    if n == 0 {
        bail!("memory {id} not found");
    }
    Ok(())
}

/// Returns true when a new link was created. An explicit user link clears a "not related"
/// block; an import does not, so re-syncing a folder never resurrects a dismissed link.
fn link_tx(c: &Connection, a: i64, b: i64, now: i64, clear_block: bool) -> Result<bool> {
    if a == b {
        return Ok(false);
    }
    let (a, b) = pair(a, b);
    if clear_block {
        c.execute(
            "DELETE FROM edges WHERE a = ?1 AND b = ?2 AND kind = 'block'",
            [a, b],
        )?;
    } else if is_blocked(c, a, b)? {
        return Ok(false);
    }
    let n = c.execute(
        "INSERT OR IGNORE INTO edges(a, b, kind, weight, count, last_at) VALUES (?1, ?2, 'link', 1.0, 1, ?3)",
        params![a, b, now],
    )?;
    Ok(n == 1)
}

fn is_blocked(c: &Connection, a: i64, b: i64) -> Result<bool> {
    Ok(c.query_row(
        "SELECT 1 FROM edges WHERE a = ?1 AND b = ?2 AND kind = 'block'",
        [a, b],
        |_| Ok(()),
    )
    .optional()?
    .is_some())
}

fn hebb_tx(c: &Connection, x: i64, y: i64, now: i64, p: &Params) -> Result<()> {
    let (a, b) = pair(x, y);
    if is_blocked(c, a, b)? {
        return Ok(());
    }
    let old: Option<(f64, i64)> = c
        .query_row(
            "SELECT weight, last_at FROM edges WHERE a = ?1 AND b = ?2 AND kind = 'hebb'",
            [a, b],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let w0 = old.map_or(0.0, |(w, last)| w * decay(now - last, p.tau_ms()));
    let w = w0 + p.eta * (1.0 - w0);
    c.execute(
        "INSERT INTO edges(a, b, kind, weight, count, last_at) VALUES (?1, ?2, 'hebb', ?3, 1, ?4)
         ON CONFLICT(a, b, kind) DO UPDATE SET weight = excluded.weight, count = count + 1, last_at = excluded.last_at",
        params![a, b, w, now],
    )?;
    Ok(())
}

const STOPWORDS: &[&str] = &[
    "a", "an", "and", "are", "as", "at", "be", "by", "did", "do", "does", "for", "from", "has",
    "have", "how", "i", "in", "is", "it", "its", "me", "my", "of", "on", "or", "that", "the",
    "their", "they", "this", "to", "was", "were", "what", "when", "where", "which", "who", "why",
    "will", "with", "you", "your",
];

/// Reduce free text to an FTS5 OR-query of quoted terms, so no input can be a syntax error.
fn fts_query(q: &str) -> Option<String> {
    let mut terms: Vec<String> = q
        .split(|ch: char| !ch.is_alphanumeric())
        .map(str::to_lowercase)
        .filter(|t| !t.is_empty() && (t.len() > 1 || t.chars().all(|c| c.is_ascii_digit())))
        .filter(|t| !STOPWORDS.contains(&t.as_str()))
        .collect();
    terms.dedup();
    if terms.is_empty() {
        return None;
    }
    Some(
        terms
            .iter()
            .map(|t| format!("\"{t}\""))
            .collect::<Vec<_>>()
            .join(" OR "),
    )
}

#[cfg(test)]
mod tests;
#[cfg(all(test, feature = "semantic"))]
mod semantic_tests;
