use super::*;
use std::collections::HashMap;

const MIN: i64 = 60_000;

fn store() -> Store {
    Store::open_in_memory().unwrap()
}

fn hebb_weight(s: &Store, x: i64, y: i64) -> Option<(f64, i64)> {
    let (a, b) = pair(x, y);
    s.conn
        .query_row(
            "SELECT weight, count FROM edges WHERE a = ?1 AND b = ?2 AND kind = 'hebb'",
            [a, b],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .unwrap()
}

fn cue_open(ids: &[i64]) -> Cue {
    Cue {
        open_ids: ids.to_vec(),
        ..Default::default()
    }
}

#[test]
fn hebbian_update_math_and_decay() {
    let s = store();
    let (a, b) = (
        s.add("a", "x", None).unwrap(),
        s.add("b", "y", None).unwrap(),
    );
    s.touch_at(a, "s1", 0).unwrap();
    s.touch_at(b, "s1", MIN).unwrap();
    let (w1, c1) = hebb_weight(&s, a, b).unwrap();
    assert!((w1 - 0.2).abs() < 1e-12, "first co-use gives eta: {w1}");
    assert_eq!(c1, 1);
    s.touch_at(a, "s1", 2 * MIN).unwrap();
    let tau = s.params().tau_ms();
    let w0 = 0.2 * (-(MIN as f64) / tau).exp();
    let (w2, c2) = hebb_weight(&s, a, b).unwrap();
    assert!((w2 - (w0 + 0.2 * (1.0 - w0))).abs() < 1e-12, "{w2}");
    assert_eq!(c2, 2);
    // effective weight one tau later is w * e^-1
    let later = 2 * MIN + tau as i64;
    let e = s.neighbors(a, later).unwrap();
    assert_eq!(e.len(), 1);
    assert!((e[0].weight - w2 * (-1.0f64).exp()).abs() < 1e-9);
    assert_eq!(e[0].kind, "hebb");
}

#[test]
fn window_session_and_self_edges() {
    let s = store();
    let ids: Vec<i64> = (0..3)
        .map(|i| s.add(&format!("m{i}"), "x", None).unwrap())
        .collect();
    s.touch_at(ids[0], "s1", 0).unwrap();
    s.touch_at(ids[0], "s1", MIN).unwrap(); // same memory twice: no self edge
    s.touch_at(ids[1], "s2", 2 * MIN).unwrap(); // other session: no edge
    s.touch_at(ids[2], "s1", 30 * MIN).unwrap(); // both uses of ids[0] are inside the window
    assert!(hebb_weight(&s, ids[0], ids[1]).is_none());
    assert_eq!(
        hebb_weight(&s, ids[0], ids[2]).unwrap().1,
        1,
        "dedup within window"
    );
    s.touch_at(ids[1], "s1", 61 * MIN).unwrap(); // last s1 use was 31 min ago: outside
    assert!(hebb_weight(&s, ids[1], ids[2]).is_none());
    let n: i64 = s
        .conn
        .query_row("SELECT count(*) FROM edges WHERE a = b", [], |r| r.get(0))
        .unwrap();
    assert_eq!(n, 0);
    assert!(s.touch_at(999, "s1", 0).is_err());
}

#[test]
fn activation_mass_is_conserved_and_spreads_along_a_chain() {
    let s = store();
    let ids: Vec<i64> = (0..4)
        .map(|i| s.add(&format!("m{i}"), "x", None).unwrap())
        .collect();
    for w in ids.windows(2) {
        s.link(w[0], w[1]).unwrap();
    }
    let mut v1 = Store::open_in_memory().unwrap();
    let v1_ids: Vec<i64> = (0..4)
        .map(|i| v1.add(&format!("m{i}"), "x", None).unwrap())
        .collect();
    for w in v1_ids.windows(2) {
        v1.link(w[0], w[1]).unwrap();
    }
    v1.set_params(Params {
        conserve_mass: true,
        ..Params::default()
    });
    let total: f64 = v1
        .recall_at(&cue_open(&[v1_ids[0]]), 10, 0)
        .unwrap()
        .iter()
        .map(|x| x.activation)
        .sum();
    assert!(
        (total - 1.0).abs() < 1e-9,
        "v1 PageRank conserves mass: {total}"
    );
    let all = s.recall_at(&cue_open(&[ids[0]]), 10, 0).unwrap();
    assert_eq!(all.len(), 4, "3 steps reach 3 hops");
    let act: HashMap<i64, f64> = all.iter().map(|x| (x.id, x.activation)).collect();
    assert!(act[&ids[1]] > act[&ids[2]] && act[&ids[2]] > act[&ids[3]]);
    let far = all.iter().find(|x| x.id == ids[2]).unwrap();
    assert_eq!(far.reasons[0].kind, "via");
    assert_eq!(far.reasons[0].with_id, Some(ids[1]));
}

#[test]
fn exclusion_and_reasons() {
    let s = store();
    let (a, b, c) = (
        s.add("a", "x", None).unwrap(),
        s.add("b", "y", None).unwrap(),
        s.add("c", "z", None).unwrap(),
    );
    s.link(a, b).unwrap();
    s.touch_at(a, "s", 0).unwrap();
    s.touch_at(c, "s", 1).unwrap();
    let cue = Cue {
        open_ids: vec![a],
        exclude_seeds: true,
        ..Default::default()
    };
    let out = s.recall_at(&cue, 10, 2).unwrap();
    assert!(out.iter().all(|x| x.id != a));
    let rb = &out.iter().find(|x| x.id == b).unwrap().reasons[0];
    assert_eq!((rb.kind.as_str(), rb.with_id), ("linked", Some(a)));
    let rc = &out.iter().find(|x| x.id == c).unwrap().reasons[0];
    assert_eq!((rc.kind.as_str(), rc.count), ("used_together", Some(1)));
    let cue = Cue {
        open_ids: vec![a],
        exclude_ids: vec![b],
        ..Default::default()
    };
    assert!(s.recall_at(&cue, 10, 2).unwrap().iter().all(|x| x.id != b));
    assert!(s.recall_at(&Cue::default(), 10, 2).unwrap().is_empty());
}

#[test]
fn query_seeds_and_open_seeds_are_mixed_by_beta() {
    let s = store();
    let a = s.add("alpha", "notes about rust", None).unwrap();
    let hits: Vec<i64> = (0..5)
        .map(|i| s.add(&format!("h{i}"), "zebra stripes", None).unwrap())
        .collect();
    let cue = Cue {
        query: Some("zebra".into()),
        open_ids: vec![a],
        ..Default::default()
    };
    let out = s.recall_at(&cue, 10, 0).unwrap();
    let act: HashMap<i64, f64> = out.iter().map(|x| (x.id, x.activation)).collect();
    assert!(
        (act[&a] - 0.7).abs() < 1e-9,
        "open id keeps beta_open of the mass: {}",
        act[&a]
    );
    let ra = &out.iter().find(|x| x.id == hits[0]).unwrap().reasons;
    assert!(ra.iter().any(|r| r.kind == "matches_search"));
}

#[test]
fn delete_cascades_and_fts_follows_updates() {
    let s = store();
    let (a, b) = (
        s.add("a", "apple pie", None).unwrap(),
        s.add("b", "banana", None).unwrap(),
    );
    s.link(a, b).unwrap();
    s.touch_at(b, "s", 0).unwrap();
    s.delete(b).unwrap();
    let st = s.stats().unwrap();
    assert_eq!((st.memories, st.links, st.uses), (1, 0, 0));
    assert!(s.delete(b).is_err());
    s.update(a, "a", "cherry tart").unwrap();
    assert!(s.search("apple", 5).unwrap().is_empty());
    assert_eq!(s.search("cherry", 5).unwrap()[0].id, a);
    assert!(s.update(999, "x", "y").is_err());
}

#[test]
fn search_survives_hostile_input() {
    let s = store();
    let a = s
        .add("C++ notes", "templates and \"quotes\"", None)
        .unwrap();
    for q in [
        "C++ \"foo\" -bar: OR",
        "\"",
        "-",
        "NEAR(",
        "*",
        "",
        "   ",
        "the a of",
    ] {
        s.search(q, 5).unwrap();
    }
    assert_eq!(s.search("notes: C++?", 5).unwrap()[0].id, a);
    assert_eq!(fts_query("the a of"), None);
}

#[test]
fn unlink_blocks_relearning_and_link_clears_it() {
    let s = store();
    let (a, b) = (
        s.add("a", "x", None).unwrap(),
        s.add("b", "y", None).unwrap(),
    );
    s.link(a, b).unwrap();
    s.unlink(a, b).unwrap();
    s.touch_at(a, "s", 0).unwrap();
    s.touch_at(b, "s", 1).unwrap();
    assert!(hebb_weight(&s, a, b).is_none());
    assert!(s.neighbors(a, 2).unwrap().is_empty());
    s.link(a, b).unwrap();
    assert_eq!(s.neighbors(a, 2).unwrap().len(), 1);
    s.link(a, a).unwrap();
}

#[test]
fn markdown_import_is_idempotent_and_respects_blocks() {
    let dir = std::env::temp_dir().join(format!("amem-import-{}-{}", std::process::id(), now_ms()));
    std::fs::create_dir_all(dir.join("sub")).unwrap();
    std::fs::create_dir_all(dir.join(".obsidian")).unwrap();
    std::fs::write(
        dir.join("Alpha.md"),
        "see [[Beta]] and [[sub/Gamma#part|g]] and [[Missing]]",
    )
    .unwrap();
    std::fs::write(dir.join("sub").join("Gamma.md"), "gamma").unwrap();
    std::fs::write(dir.join("Beta.md"), "beta").unwrap();
    std::fs::write(dir.join(".obsidian").join("x.md"), "hidden").unwrap();
    let s = store();
    let r1 = s.import_markdown_dir(&dir).unwrap();
    assert_eq!((r1.added, r1.updated, r1.links, r1.skipped), (3, 0, 2, 0));
    let r2 = s.import_markdown_dir(&dir).unwrap();
    assert_eq!((r2.added, r2.updated, r2.links), (0, 0, 0));
    let alpha = s.search("alpha", 1).unwrap()[0].id;
    let beta = s.search("beta", 1).unwrap()[0].id;
    s.unlink(alpha, beta).unwrap();
    std::fs::write(dir.join("Alpha.md"), "see [[Beta]] again").unwrap();
    let r3 = s.import_markdown_dir(&dir).unwrap();
    assert_eq!(
        (r3.added, r3.updated, r3.links),
        (0, 1, 0),
        "re-sync keeps the dismissal"
    );
    // A file moved into a hidden folder leaves the store; a hand-added memory stays.
    let manual = s.add("manual", "typed by hand", None).unwrap();
    std::fs::create_dir_all(dir.join(".archive")).unwrap();
    std::fs::rename(dir.join("Beta.md"), dir.join(".archive").join("Beta.md")).unwrap();
    let r4 = s.import_markdown_dir(&dir).unwrap();
    assert_eq!((r4.added, r4.removed), (0, 1));
    assert!(s.get(beta).unwrap().is_none());
    assert!(s.get(alpha).unwrap().is_some() && s.get(manual).unwrap().is_some());
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn upsert_markdown_file_shares_identity_with_import() {
    let dir = std::env::temp_dir().join(format!("amem-upsert-{}-{}", std::process::id(), now_ms()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("Beta.md"), "beta").unwrap();
    std::fs::write(dir.join("Alpha.md"), "first").unwrap();
    let s = store();
    s.import_markdown_dir(&dir).unwrap();
    let alpha = s.search("first", 1).unwrap()[0].id;
    let beta = s.search("beta", 1).unwrap()[0].id;

    // Edit through write-through: same id, new body, wikilink becomes a link.
    std::fs::write(dir.join("Alpha.md"), "second, see [[beta]]").unwrap();
    assert_eq!(
        s.upsert_markdown_file(&dir.join("Alpha.md")).unwrap(),
        alpha
    );
    assert_eq!(s.get(alpha).unwrap().unwrap().body, "second, see [[beta]]");
    let edges = s.neighbors(alpha, now_ms()).unwrap();
    assert!(
        edges.iter().any(|e| e.other == beta),
        "wikilink linked: {edges:?}"
    );

    // New file: added once; a later full import neither duplicates nor reports a change.
    std::fs::write(dir.join("Gamma.md"), "gamma").unwrap();
    let gamma = s.upsert_markdown_file(&dir.join("Gamma.md")).unwrap();
    let r = s.import_markdown_dir(&dir).unwrap();
    assert_eq!((r.added, r.updated), (0, 0));
    assert_eq!(s.search("gamma", 5).unwrap().len(), 1);
    assert_eq!(s.search("gamma", 1).unwrap()[0].id, gamma);

    // Self-link is skipped, missing file is an error.
    std::fs::write(dir.join("Gamma.md"), "gamma [[Gamma]]").unwrap();
    s.upsert_markdown_file(&dir.join("Gamma.md")).unwrap();
    assert!(s.upsert_markdown_file(&dir.join("Nope.md")).is_err());
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn second_connection_sees_writes_through_data_version() {
    let path = std::env::temp_dir().join(format!("amem-dv-{}-{}.db", std::process::id(), now_ms()));
    let s1 = Store::open(&path).unwrap();
    let s2 = Store::open(&path).unwrap();
    let v0 = s1.data_version().unwrap();
    s2.add("t", "b", None).unwrap();
    assert_ne!(s1.data_version().unwrap(), v0);
    assert_eq!(s1.stats().unwrap().memories, 1);
    drop((s1, s2));
    for ext in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(format!("{}{ext}", path.display()));
    }
}

#[test]
fn wikilink_parser() {
    assert_eq!(
        import::wikilinks("[[a]] [[b|x]] [[f/c#h]] [[d.md]] [[]] [[unclosed"),
        vec!["a", "b", "c", "d"]
    );
}

#[test]
fn linked_memories_never_lose_their_own_score() {
    // The v1 flaw: an unlinked search hit kept all its mass, a linked one gave half away,
    // so memories that had been used (and so had links) sank. Additive spreading fixes it.
    let s = store();
    let hit_linked = s.add("zebra one", "zebra", None).unwrap();
    let hit_alone = s.add("zebra two", "zebra", None).unwrap();
    let other = s.add("unrelated", "giraffe", None).unwrap();
    s.link(hit_linked, other).unwrap();
    let out = s
        .recall_at(
            &Cue {
                query: Some("zebra".into()),
                ..Default::default()
            },
            10,
            0,
        )
        .unwrap();
    let act: HashMap<i64, f64> = out.iter().map(|x| (x.id, x.activation)).collect();
    assert!(act[&hit_linked] >= act[&hit_alone] - 1e-12, "{act:?}");
    assert!(act[&other] > 0.0 && act[&other] < act[&hit_alone]);
    let mut v1 = s;
    v1.set_params(Params {
        conserve_mass: true,
        ..Params::default()
    });
    let out = v1
        .recall_at(
            &Cue {
                query: Some("zebra".into()),
                ..Default::default()
            },
            10,
            0,
        )
        .unwrap();
    let act: HashMap<i64, f64> = out.iter().map(|x| (x.id, x.activation)).collect();
    assert!(
        act[&hit_linked] < act[&hit_alone],
        "the test must catch the v1 flaw: {act:?}"
    );
}
