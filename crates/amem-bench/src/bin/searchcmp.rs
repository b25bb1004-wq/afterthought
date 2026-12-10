//! Compare keyword, meaning and hybrid search on one database: searchcmp <db> <model dir> <queries.txt> [k]
//! Prints titles only. Needs `--features semantic`.
#[cfg(feature = "semantic")]
fn main() -> anyhow::Result<()> {
    use amem_core::{Embedder, Store};
    let a: Vec<String> = std::env::args().collect();
    let store = Store::open(std::path::Path::new(&a[1]))?;
    let e = Embedder::load(std::path::Path::new(&a[2]))?;
    let k: usize = a.get(4).map_or(Ok(5), |s| s.parse())?;
    let n = store.sync_embeddings(&e)?;
    eprintln!("embedded {n} memories with {}", e.name());
    for q in std::fs::read_to_string(&a[3])?.lines().filter(|l| !l.trim().is_empty()) {
        println!("\nQ: {q}");
        let show = |name: &str, hits: Vec<amem_core::Hit>| {
            let t: Vec<String> = hits.into_iter().map(|h| h.title).collect();
            println!("  {name:8} {}", t.join(" | "));
        };
        show("keyword", store.search(q, k)?);
        show("meaning", store.search_semantic(&e, q, k)?);
        show("hybrid", store.search_hybrid(&e, q, k)?);
    }
    Ok(())
}
#[cfg(not(feature = "semantic"))]
fn main() {
    eprintln!("build with --features semantic");
}
