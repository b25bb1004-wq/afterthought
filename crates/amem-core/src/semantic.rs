//! Local semantic embeddings and hybrid (BM25 + dense RRF) search.
//!
//! Embeddings are synced lazily on demand: each memory is hashed with 64-bit FNV-1a over
//! `title + "\n" + body`, so any add, update, or import invalidates only changed rows.

use crate::{Hit, Store};
use anyhow::{Context, Result, bail};
use model2vec_rs::model::StaticModel;
use rusqlite::{Connection, OptionalExtension, params};
use std::collections::HashMap;
use std::path::Path;

const SYNC_BATCH: usize = 64;
const SNIPPET_CHARS: usize = 160;
const RRF_K: f64 = 60.0;
const RRF_POOL: usize = 50;

pub struct Embedder {
    name: String,
    model: StaticModel,
}

impl std::fmt::Debug for Embedder {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Embedder")
            .field("name", &self.name)
            .field("dim", &self.dim())
            .finish()
    }
}

impl Embedder {
    pub fn load(dir: &Path) -> Result<Embedder> {
        if !dir.is_dir() {
            bail!("embedding model directory not found: {}", dir.display());
        }
        let name = dir
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .or_else(|| {
                dir.canonicalize()
                    .ok()
                    .and_then(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()))
            })
            .unwrap_or_else(|| dir.to_string_lossy().into_owned());
        let model = StaticModel::from_pretrained(dir, None, Some(true), None)
            .with_context(|| format!("loading embedding model from {}", dir.display()))?;
        Ok(Embedder { name, model })
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    pub fn dim(&self) -> usize {
        self.model.dim()
    }

    pub fn embed(&self, texts: &[String]) -> Vec<Vec<f32>> {
        if texts.is_empty() {
            return Vec::new();
        }
        self.model.encode(texts)
    }
}

fn fnv1a_64_parts(title: &str, body: &str) -> i64 {
    const OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
    const PRIME: u64 = 0x0000_0100_0000_01b3;
    let mut h = OFFSET;
    for &b in title.as_bytes() {
        h ^= u64::from(b);
        h = h.wrapping_mul(PRIME);
    }
    h ^= u64::from(b'\n');
    h = h.wrapping_mul(PRIME);
    for &b in body.as_bytes() {
        h ^= u64::from(b);
        h = h.wrapping_mul(PRIME);
    }
    h as i64
}

fn embed_text(title: &str, body: &str) -> String {
    let mut out = String::with_capacity(title.len() + 1 + body.len());
    out.push_str(title);
    out.push('\n');
    out.push_str(body);
    out
}

fn f32s_to_le_bytes(v: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(v.len() * 4);
    for &x in v {
        out.extend_from_slice(&x.to_le_bytes());
    }
    out
}

fn dot_le_bytes(query: &[f32], blob: &[u8]) -> Option<f64> {
    let (chunks, rem) = blob.as_chunks::<4>();
    if !rem.is_empty() || chunks.len() != query.len() {
        return None;
    }
    let mut sum = 0.0_f64;
    for (&q, &chunk) in query.iter().zip(chunks) {
        let v = f32::from_le_bytes(chunk);
        sum += f64::from(q) * f64::from(v);
    }
    Some(if sum.is_finite() { sum } else { 0.0 })
}

fn semantic_snippet(body: &str) -> String {
    let mut out = String::new();
    let mut chars = body.chars().peekable();
    let mut count = 0;
    while count < SNIPPET_CHARS {
        let Some(ch) = chars.next() else {
            break;
        };
        match ch {
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                out.push(' ');
            }
            '\n' => out.push(' '),
            _ => out.push(ch),
        }
        count += 1;
    }
    out
}

fn has_stale_rows(c: &Connection, model_name: &str) -> Result<bool> {
    let mut st = c.prepare_cached(
        "SELECT m.title, m.body, e.model, e.hash
         FROM memories m
         LEFT JOIN embeddings e ON e.memory_id = m.id",
    )?;
    let mut rows = st.query([])?;
    while let Some(row) = rows.next()? {
        let title = row.get_ref(0)?.as_str()?;
        let body = row.get_ref(1)?.as_str()?;
        let cur_model = row.get_ref(2)?.as_str_or_null()?;
        let cur_hash = row.get_ref(3)?.as_i64_or_null()?;
        if cur_model != Some(model_name) || cur_hash != Some(fnv1a_64_parts(title, body)) {
            return Ok(true);
        }
    }
    Ok(false)
}

struct StaleBatch {
    meta: Vec<(i64, i64)>,
    texts: Vec<String>,
}

fn collect_stale(c: &Connection, model_name: &str) -> Result<StaleBatch> {
    let mut st = c.prepare_cached(
        "SELECT m.id, m.title, m.body, e.model, e.hash
         FROM memories m
         LEFT JOIN embeddings e ON e.memory_id = m.id
         ORDER BY m.id",
    )?;
    let mut rows = st.query([])?;
    let mut meta = Vec::new();
    let mut texts = Vec::new();
    while let Some(row) = rows.next()? {
        let id: i64 = row.get(0)?;
        let title = row.get_ref(1)?.as_str()?;
        let body = row.get_ref(2)?.as_str()?;
        let cur_model = row.get_ref(3)?.as_str_or_null()?;
        let cur_hash = row.get_ref(4)?.as_i64_or_null()?;
        let hash = fnv1a_64_parts(title, body);
        if cur_model != Some(model_name) || cur_hash != Some(hash) {
            meta.push((id, hash));
            texts.push(embed_text(title, body));
        }
    }
    Ok(StaleBatch { meta, texts })
}

impl Store {
    /// Embed every memory whose embedding row is missing or whose model or content hash differs.
    pub fn sync_embeddings(&self, e: &Embedder) -> Result<usize> {
        // Avoid taking a write lock on read-only searches when all rows are already current.
        if !has_stale_rows(&self.conn, e.name())? {
            return Ok(0);
        }
        self.write(|c| {
            let stale = collect_stale(c, e.name())?;
            if stale.meta.is_empty() {
                return Ok(0);
            }
            let mut upsert = c.prepare_cached(
                "INSERT INTO embeddings(memory_id, model, hash, vec)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(memory_id) DO UPDATE SET
                   model = excluded.model,
                   hash = excluded.hash,
                   vec = excluded.vec",
            )?;
            let mut count = 0usize;
            for (meta_chunk, text_chunk) in stale
                .meta
                .chunks(SYNC_BATCH)
                .zip(stale.texts.chunks(SYNC_BATCH))
            {
                let vecs = e.embed(text_chunk);
                if vecs.len() != meta_chunk.len() {
                    bail!(
                        "embedder returned {} vectors for {} texts",
                        vecs.len(),
                        meta_chunk.len()
                    );
                }
                for (&(id, hash), vec) in meta_chunk.iter().zip(vecs.iter()) {
                    let blob = f32s_to_le_bytes(vec);
                    upsert.execute(params![id, e.name(), hash, blob])?;
                    count += 1;
                }
            }
            Ok(count)
        })
    }

    /// Semantic search by cosine similarity (dot product over L2-normalised vectors).
    pub fn search_semantic(&self, e: &Embedder, query: &str, k: usize) -> Result<Vec<Hit>> {
        if k == 0 || query.trim().is_empty() {
            return Ok(vec![]);
        }
        self.sync_embeddings(e)?;
        let q_vecs = e.embed(&[query.to_string()]);
        let Some(q_vec) = q_vecs.first() else {
            return Ok(vec![]);
        };
        let mut scored: Vec<(i64, f64)> = {
            let mut st = self
                .conn
                .prepare_cached("SELECT memory_id, vec FROM embeddings WHERE model = ?1")?;
            let mut rows = st.query([e.name()])?;
            let mut out = Vec::new();
            while let Some(row) = rows.next()? {
                let id: i64 = row.get(0)?;
                let blob = row.get_ref(1)?.as_blob()?;
                if let Some(score) = dot_le_bytes(q_vec, blob) {
                    out.push((id, score));
                }
            }
            out
        };
        scored.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
        scored.truncate(k);

        let mut fetch = self
            .conn
            .prepare_cached("SELECT title, body FROM memories WHERE id = ?1")?;
        let mut hits = Vec::with_capacity(scored.len());
        for (id, score) in scored {
            let row: Option<(String, String)> = fetch
                .query_row([id], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?;
            if let Some((title, body)) = row {
                hits.push(Hit {
                    id,
                    title,
                    snippet: semantic_snippet(&body),
                    score,
                });
            }
        }
        Ok(hits)
    }

    /// Reciprocal rank fusion over BM25 top 50 and semantic top 50 (k = 60, 1-based ranks).
    pub fn search_hybrid(&self, e: &Embedder, query: &str, k: usize) -> Result<Vec<Hit>> {
        if k == 0 || query.trim().is_empty() {
            return Ok(vec![]);
        }
        let bm25_hits = self.search(query, RRF_POOL)?;
        let sem_hits = self.search_semantic(e, query, RRF_POOL)?;
        let mut fused: HashMap<i64, Hit> = HashMap::with_capacity(bm25_hits.len() + sem_hits.len());
        for (idx, mut hit) in bm25_hits.into_iter().enumerate() {
            hit.score = 1.0 / (RRF_K + (idx + 1) as f64);
            fused.insert(hit.id, hit);
        }
        for (idx, mut hit) in sem_hits.into_iter().enumerate() {
            let rrf = 1.0 / (RRF_K + (idx + 1) as f64);
            if let Some(existing) = fused.get_mut(&hit.id) {
                existing.score += rrf;
            } else {
                hit.score = rrf;
                fused.insert(hit.id, hit);
            }
        }
        let mut out: Vec<Hit> = fused.into_values().collect();
        out.sort_by(|a, b| b.score.total_cmp(&a.score).then(a.id.cmp(&b.id)));
        out.truncate(k);
        Ok(out)
    }
}
