use super::*;
use std::path::{Path, PathBuf};

fn model_dir(name: &str) -> PathBuf {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("data")
        .join("models")
        .join(name);
    assert!(
        dir.is_dir(),
        "required local embedding model folder is missing: {}",
        dir.display()
    );
    dir
}

fn load_8m() -> Embedder {
    Embedder::load(&model_dir("potion-base-8M")).unwrap()
}

fn load_32m() -> Embedder {
    Embedder::load(&model_dir("potion-retrieval-32M")).unwrap()
}

fn embedding_count(s: &Store) -> i64 {
    s.conn
        .query_row("SELECT count(*) FROM embeddings", [], |r| r.get(0))
        .unwrap()
}

#[test]
fn embedder_metadata_and_missing_dir() {
    fn assert_send_sync<T: Send + Sync>() {}
    assert_send_sync::<Embedder>();
    let e = load_8m();
    assert_eq!(e.name(), "potion-base-8M");
    assert_eq!(e.dim(), 256);
    assert!(e.embed(&[]).is_empty());
    let missing = Path::new(env!("CARGO_MANIFEST_DIR")).join("definitely-missing-model-dir");
    assert!(Embedder::load(&missing).is_err());
}

#[test]
fn paraphrase_search_beats_bm25_without_shared_words() {
    let s = Store::open_in_memory().unwrap();
    let e = load_8m();
    let vault = s
        .add(
            "Obsidian vault",
            "Obsidian vault is my long-term memory store",
            None,
        )
        .unwrap();
    let _gpu = s
        .add("GPU run", "GPU training run stalled overnight", None)
        .unwrap();
    let _chai = s
        .add("Masala chai", "Recipe for masala chai", None)
        .unwrap();

    let query = "where do I keep my notes";
    let bm25 = s.search(query, 5).unwrap();
    assert!(
        bm25.iter().all(|h| h.id != vault),
        "bm25 should not match paraphrase without shared terms: {bm25:?}"
    );

    let sem = s.search_semantic(&e, query, 5).unwrap();
    assert!(!sem.is_empty());
    assert_eq!(
        sem[0].id, vault,
        "vault memory should rank first semantically: {sem:?}"
    );
    assert!(sem[0].score.is_finite() && sem[0].score > 0.0);
}

#[test]
fn sync_counts_track_add_update_and_batches() {
    let s = Store::open_in_memory().unwrap();
    let e = load_8m();
    let a = s.add("Alpha", "first body", None).unwrap();
    let _b = s.add("Beta", "second body", None).unwrap();
    let _c = s.add("Gamma", "third body", None).unwrap();

    assert_eq!(s.sync_embeddings(&e).unwrap(), 3);
    assert_eq!(s.sync_embeddings(&e).unwrap(), 0);

    // Unchanged content keeps the hash and does not re-embed.
    s.update(a, "Alpha", "first body").unwrap();
    assert_eq!(s.sync_embeddings(&e).unwrap(), 0);

    // Changed content re-embeds exactly that one memory.
    s.update(a, "Alpha", "revised body").unwrap();
    assert_eq!(s.sync_embeddings(&e).unwrap(), 1);
    assert_eq!(s.sync_embeddings(&e).unwrap(), 0);

    // Adding a memory embeds only the new one.
    let _d = s.add("Delta", "fourth body", None).unwrap();
    assert_eq!(s.sync_embeddings(&e).unwrap(), 1);
    assert_eq!(s.sync_embeddings(&e).unwrap(), 0);

    // Batch boundary (> 64 memories in one write transaction).
    for i in 0..70 {
        s.add(&format!("Item {i}"), &format!("batch body number {i}"), None)
            .unwrap();
    }
    assert_eq!(s.sync_embeddings(&e).unwrap(), 70);
    assert_eq!(s.sync_embeddings(&e).unwrap(), 0);
    assert_eq!(embedding_count(&s), 74);
}

#[test]
fn delete_cascades_embedding_row() {
    let s = Store::open_in_memory().unwrap();
    let e = load_8m();
    let a = s.add("Keep", "stay in store", None).unwrap();
    let b = s.add("Drop", "will be removed", None).unwrap();
    assert_eq!(s.sync_embeddings(&e).unwrap(), 2);
    assert_eq!(embedding_count(&s), 2);

    s.delete(b).unwrap();
    assert_eq!(embedding_count(&s), 1);
    let remaining: i64 = s
        .conn
        .query_row("SELECT memory_id FROM embeddings", [], |r| r.get(0))
        .unwrap();
    assert_eq!(remaining, a);
}

#[test]
fn hybrid_merges_keyword_only_and_meaning_only_matches() {
    let s = Store::open_in_memory().unwrap();
    let e = load_8m();

    let kw_only = s
        .add(
            "Sensor log",
            &format!("{} calibration token zxq9917 recorded", "filler ".repeat(35)),
            None,
        )
        .unwrap();
    let sem_only = s
        .add(
            "Obsidian vault",
            "Obsidian vault is my long-term memory store",
            None,
        )
        .unwrap();
    for (t, b) in [
        ("Chai", "Recipe for masala chai with cardamom and ginger"),
        ("GPU", "GPU training run stalled overnight on CUDA OOM"),
        ("Hiking", "Trail map for the weekend mountain ridge walk"),
        ("Tax", "Quarterly estimated tax filing checklist"),
        ("Plant", "Water the monstera once the top soil dries out"),
    ] {
        s.add(t, b, None).unwrap();
    }

    let query = "where do I keep my notes zxq9917";
    let bm25 = s.search(query, 10).unwrap();
    assert!(
        bm25.iter().any(|h| h.id == kw_only),
        "bm25 should find keyword match: {bm25:?}"
    );
    assert!(
        bm25.iter().all(|h| h.id != sem_only),
        "bm25 should not find meaning-only match: {bm25:?}"
    );

    let hybrid = s.search_hybrid(&e, query, 5).unwrap();
    let ids: Vec<i64> = hybrid.iter().map(|h| h.id).collect();
    assert!(
        ids.contains(&kw_only),
        "keyword-only match missing from hybrid top 5: {hybrid:?}"
    );
    assert!(
        ids.contains(&sem_only),
        "meaning-only match missing from hybrid top 5: {hybrid:?}"
    );

    // BM25 snippet wins when present; semantic snippet is used otherwise.
    let bm25_kw_snip = bm25
        .iter()
        .find(|h| h.id == kw_only)
        .unwrap()
        .snippet
        .clone();
    let hybrid_kw = hybrid.iter().find(|h| h.id == kw_only).unwrap();
    assert_eq!(hybrid_kw.snippet, bm25_kw_snip);
    let hybrid_sem = hybrid.iter().find(|h| h.id == sem_only).unwrap();
    assert_eq!(
        hybrid_sem.snippet,
        "Obsidian vault is my long-term memory store"
    );

    // Check RRF score formula matches 1/(60 + rank_bm25) + 1/(60 + rank_sem).
    let sem_all = s.search_semantic(&e, query, 50).unwrap();
    let bm25_all = s.search(query, 50).unwrap();
    for h in &hybrid {
        let mut expected = 0.0_f64;
        if let Some(i) = bm25_all.iter().position(|x| x.id == h.id) {
            expected += 1.0 / (60.0 + (i + 1) as f64);
        }
        if let Some(i) = sem_all.iter().position(|x| x.id == h.id) {
            expected += 1.0 / (60.0 + (i + 1) as f64);
        }
        assert!(
            (h.score - expected).abs() < 1e-12,
            "RRF score mismatch for id {}: got {}, expected {}",
            h.id,
            h.score,
            expected
        );
    }
}

#[test]
fn hostile_input_and_snippet_boundaries_never_panic() {
    let s = Store::open_in_memory().unwrap();
    let e = load_8m();

    // Empty store returns empty results cleanly.
    assert!(s.search_semantic(&e, "anything", 5).unwrap().is_empty());
    assert!(s.search_hybrid(&e, "anything", 5).unwrap().is_empty());

    let long_unicode = format!("line1\nline2\r\n{}", "😀".repeat(200));
    let u_id = s.add("Unicode", &long_unicode, None).unwrap();
    s.add("Plain", "Obsidian vault is my long-term memory store", None)
        .unwrap();

    for empty in ["", "   ", "\t\n"] {
        assert!(s.search_semantic(&e, empty, 5).unwrap().is_empty());
        assert!(s.search_hybrid(&e, empty, 5).unwrap().is_empty());
    }

    let emoji_10k = "😀".repeat(10_000);
    for q in ["\"*(OR", emoji_10k.as_str()] {
        let sem = s.search_semantic(&e, q, 5).unwrap();
        let hyb = s.search_hybrid(&e, q, 5).unwrap();
        for h in sem.iter().chain(hyb.iter()) {
            assert!(h.score.is_finite(), "non-finite score for {q:?}: {h:?}");
        }
    }

    let hits = s.search_semantic(&e, "line1", 5).unwrap();
    let u_hit = hits.iter().find(|h| h.id == u_id).unwrap();
    assert!(!u_hit.snippet.contains('\n') && !u_hit.snippet.contains('\r'));
    assert_eq!(u_hit.snippet.chars().count(), 160);
    assert!(u_hit.snippet.starts_with("line1 line2 "));
}

#[test]
fn changing_model_reembeds_every_row_and_updates_blob_dims() {
    let s = Store::open_in_memory().unwrap();
    let e8 = load_8m();
    let e32 = load_32m();
    assert_eq!(e8.name(), "potion-base-8M");
    assert_eq!(e8.dim(), 256);
    assert_eq!(e32.name(), "potion-retrieval-32M");
    assert_eq!(e32.dim(), 512);

    let n = 3usize;
    s.add("One", "Obsidian vault is my long-term memory store", None)
        .unwrap();
    s.add("Two", "GPU training run stalled overnight", None)
        .unwrap();
    s.add("Three", "Recipe for masala chai", None).unwrap();

    assert_eq!(s.sync_embeddings(&e8).unwrap(), n);
    let rows_8m: Vec<(String, i64)> = {
        let mut st = s
            .conn
            .prepare("SELECT model, length(vec) FROM embeddings")
            .unwrap();
        st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    };
    assert_eq!(rows_8m.len(), n);
    for (m, len) in &rows_8m {
        assert_eq!(m, "potion-base-8M");
        assert_eq!(*len, 256 * 4);
    }

    assert_eq!(s.sync_embeddings(&e32).unwrap(), n);
    assert_eq!(s.sync_embeddings(&e32).unwrap(), 0);
    let rows_32m: Vec<(String, i64)> = {
        let mut st = s
            .conn
            .prepare("SELECT model, length(vec) FROM embeddings")
            .unwrap();
        st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    };
    assert_eq!(rows_32m.len(), n);
    for (m, len) in &rows_32m {
        assert_eq!(m, "potion-retrieval-32M");
        assert_eq!(*len, 512 * 4);
    }
}
