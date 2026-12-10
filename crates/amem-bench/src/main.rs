//! LoCoMo retrieval benchmark for Afterthought (spec: docs/SPEC.md "Benchmark").
//! Each turn is a memory; questions are a stream; arms differ in how they rank turns and what
//! they learn from earlier questions. Writes one JSON line per (arm, order, conversation, question).
//! Parameters are amem-core defaults, fixed before any run (no tuning on the test data).

#[cfg(feature = "semantic")]
use amem_core::Embedder;
use amem_core::{Cue, Store};
use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::io::{BufWriter, Write};

struct Turn {
    dia: String,
    text: String,
    session: usize,
}

struct Qa {
    question: String,
    cat: i64,
    evidence: Vec<String>,
}

struct Conv {
    turns: Vec<Turn>,
    qa: Vec<Qa>,
}

#[derive(Clone, Copy, PartialEq)]
enum Retr {
    Bm25,
    Bm25Adj,
    Spread,
    Freq,
    #[cfg(feature = "semantic")]
    Dense,
    #[cfg(feature = "semantic")]
    Hybrid,
}

#[derive(Clone, Copy, PartialEq)]
enum Feedback {
    None,
    Gold,
    Own,
}

#[derive(Clone, Copy)]
struct Arm {
    name: &'static str,
    retr: Retr,
    adj: bool,
    feedback: Feedback,
}

const ARMS: &[Arm] = &[
    Arm {
        name: "bm25",
        retr: Retr::Bm25,
        adj: false,
        feedback: Feedback::None,
    },
    Arm {
        name: "bm25_adj",
        retr: Retr::Bm25Adj,
        adj: false,
        feedback: Feedback::None,
    },
    Arm {
        name: "spread_adj",
        retr: Retr::Spread,
        adj: true,
        feedback: Feedback::None,
    },
    Arm {
        name: "freq_gold",
        retr: Retr::Freq,
        adj: false,
        feedback: Feedback::Gold,
    },
    Arm {
        name: "hebb_gold",
        retr: Retr::Spread,
        adj: false,
        feedback: Feedback::Gold,
    },
    Arm {
        name: "hebb_self",
        retr: Retr::Spread,
        adj: false,
        feedback: Feedback::Own,
    },
    Arm {
        name: "spread_adj_hebb_gold",
        retr: Retr::Spread,
        adj: true,
        feedback: Feedback::Gold,
    },
    Arm {
        name: "spread_adj_hebb_self",
        retr: Retr::Spread,
        adj: true,
        feedback: Feedback::Own,
    },
];

#[cfg(feature = "semantic")]
const SEMANTIC_ARMS: &[Arm] = &[
    Arm {
        name: "dense",
        retr: Retr::Dense,
        adj: false,
        feedback: Feedback::None,
    },
    Arm {
        name: "hybrid",
        retr: Retr::Hybrid,
        adj: false,
        feedback: Feedback::None,
    },
];

fn available_arms() -> Vec<Arm> {
    #[cfg(feature = "semantic")]
    {
        let mut all = ARMS.to_vec();
        all.extend_from_slice(SEMANTIC_ARMS);
        all
    }
    #[cfg(not(feature = "semantic"))]
    {
        ARMS.to_vec()
    }
}

fn select_arms(spec: Option<&str>) -> Result<Vec<Arm>> {
    let Some(raw) = spec else {
        return Ok(ARMS.to_vec());
    };
    let all = available_arms();
    let mut chosen = Vec::new();
    let mut seen = HashSet::new();
    for tok in raw.split(',').map(str::trim).filter(|s| !s.is_empty()) {
        let Some(&arm) = all.iter().find(|a| a.name == tok) else {
            let names: Vec<&str> = all.iter().map(|a| a.name).collect();
            bail!("unknown arm '{tok}' (available: {})", names.join(", "));
        };
        if seen.insert(arm.name) {
            chosen.push(arm);
        }
    }
    if chosen.is_empty() {
        bail!("--arms list is empty");
    }
    Ok(chosen)
}

const K: usize = 10;
const HOUR: i64 = 3_600_000;

fn is_dia(s: &str) -> bool {
    let Some(rest) = s.strip_prefix('D') else {
        return false;
    };
    let mut parts = rest.split(':');
    let ok =
        |p: Option<&str>| p.is_some_and(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()));
    ok(parts.next()) && ok(parts.next()) && parts.next().is_none()
}

fn load(path: &str) -> Result<(Vec<Conv>, usize)> {
    let raw: Value = serde_json::from_str(
        &std::fs::read_to_string(path).with_context(|| format!("reading {path}"))?,
    )?;
    let mut convs = Vec::new();
    let mut malformed = 0;
    for c in raw.as_array().context("top level is not a list")? {
        let conv = &c["conversation"];
        let mut sessions: Vec<(usize, &Vec<Value>)> = conv
            .as_object()
            .context("conversation is not an object")?
            .iter()
            .filter_map(|(k, v)| Some((k.strip_prefix("session_")?.parse().ok()?, v.as_array()?)))
            .collect();
        sessions.sort_by_key(|s| s.0);
        let mut turns = Vec::new();
        for (n, ts) in sessions {
            for t in ts {
                let mut text = format!(
                    "{}: {}",
                    t["speaker"].as_str().unwrap_or(""),
                    t["text"].as_str().unwrap_or("")
                );
                if let Some(cap) = t["blip_caption"].as_str() {
                    text.push_str(&format!(" [shares an image: {cap}]"));
                }
                turns.push(Turn {
                    dia: t["dia_id"].as_str().unwrap_or("").to_string(),
                    text,
                    session: n,
                });
            }
        }
        let mut qa = Vec::new();
        for q in c["qa"].as_array().context("qa is not a list")? {
            let mut evidence = Vec::new();
            for e in q["evidence"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
            {
                for tok in e.split([' ', ';', ',']).filter(|t| !t.is_empty()) {
                    if is_dia(tok) {
                        evidence.push(tok.to_string())
                    } else {
                        malformed += 1
                    }
                }
            }
            qa.push(Qa {
                question: q["question"].as_str().unwrap_or("").to_string(),
                cat: q["category"].as_i64().unwrap_or(0),
                evidence,
            });
        }
        convs.push(Conv { turns, qa });
    }
    Ok((convs, malformed))
}

/// Deterministic shuffle (xorshift) so orders are reproducible without a rand dependency.
fn order(n: usize, seed: u64) -> Vec<usize> {
    let mut v: Vec<usize> = (0..n).collect();
    if seed == 0 {
        return v;
    }
    let mut x = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
    for i in (1..n).rev() {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        v.swap(i, (x % (i as u64 + 1)) as usize);
    }
    v
}

fn rank(
    store: &Store,
    arm: Arm,
    q: &str,
    now: i64,
    nbr: &HashMap<i64, Vec<i64>>,
    #[cfg(feature = "semantic")] embedder: Option<&Embedder>,
) -> Result<Vec<i64>> {
    Ok(match arm.retr {
        Retr::Bm25 => store.search(q, K)?.into_iter().map(|h| h.id).collect(),
        Retr::Bm25Adj => {
            let mut out: Vec<i64> = Vec::new();
            for h in store.search(q, K)? {
                for id in std::iter::once(h.id).chain(nbr.get(&h.id).into_iter().flatten().copied())
                {
                    if out.len() < K && !out.contains(&id) {
                        out.push(id);
                    }
                }
            }
            out
        }
        Retr::Spread => store
            .recall_at(
                &Cue {
                    query: Some(q.to_string()),
                    ..Default::default()
                },
                K,
                now,
            )?
            .into_iter()
            .map(|s| s.id)
            .collect(),
        Retr::Freq => {
            // ACT-R base level stand-in: BM25 boosted by how often a turn was used before, no pairwise links.
            let hits = store.search(q, 50)?;
            let max = hits.iter().map(|h| h.score).fold(0.0_f64, f64::max);
            let mut scored = Vec::with_capacity(hits.len());
            for h in hits {
                let uses = store.get(h.id)?.map_or(0, |m| m.uses) as f64;
                scored.push((h.id, (h.score / max.max(1e-12)) * (1.0 + (1.0 + uses).ln())));
            }
            scored.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
            scored.into_iter().take(K).map(|s| s.0).collect()
        }
        #[cfg(feature = "semantic")]
        Retr::Dense => {
            let e = embedder.context("embedder required for dense arm")?;
            store
                .search_semantic(e, q, K)?
                .into_iter()
                .map(|h| h.id)
                .collect()
        }
        #[cfg(feature = "semantic")]
        Retr::Hybrid => {
            let e = embedder.context("embedder required for hybrid arm")?;
            store
                .search_hybrid(e, q, K)?
                .into_iter()
                .map(|h| h.id)
                .collect()
        }
    })
}

fn run(
    conv: &Conv,
    ci: usize,
    arm: Arm,
    seed: u64,
    v1: bool,
    #[cfg(feature = "semantic")] embedder: Option<&Embedder>,
) -> Result<Vec<Value>> {
    let mut store = Store::open_in_memory()?;
    let mut p = store.params().clone();
    p.tau_days = 1e9; // one question per hour of fake time: no decay inside a conversation
    p.window_uses = 64; // all gold turns of one question wire together; the next question is 1 h later
    p.conserve_mass = v1; // --v1: the original PageRank spreading, kept as an ablation
    store.set_params(p);

    let mut id_of: HashMap<&str, i64> = HashMap::new();
    let mut ids = Vec::with_capacity(conv.turns.len());
    for t in &conv.turns {
        let id = store.add(&t.dia, &t.text, None)?;
        id_of.insert(t.dia.as_str(), id);
        ids.push(id);
    }
    let mut nbr: HashMap<i64, Vec<i64>> = HashMap::new();
    for i in 1..conv.turns.len() {
        if conv.turns[i].session == conv.turns[i - 1].session {
            nbr.entry(ids[i]).or_default().push(ids[i - 1]);
            nbr.entry(ids[i - 1]).or_default().push(ids[i]);
            if arm.adj {
                store.link(ids[i - 1], ids[i])?;
            }
        }
    }

    let mut rows = Vec::new();
    let mut co_used: HashSet<(i64, i64)> = HashSet::new();
    let mut last_feedback: Option<usize> = None;
    for (t, qi) in order(conv.qa.len(), seed).into_iter().enumerate() {
        let q = &conv.qa[qi];
        let mut gold: Vec<i64> = q
            .evidence
            .iter()
            .filter_map(|e| id_of.get(e.as_str()).copied())
            .collect();
        gold.sort_unstable();
        gold.dedup();
        if gold.is_empty() {
            continue;
        }
        let now = t as i64 * HOUR;
        assert!(
            last_feedback.is_none_or(|f| f < t),
            "prequential: feedback must come after scoring"
        );
        let ranking = rank(
            &store,
            arm,
            &q.question,
            now,
            &nbr,
            #[cfg(feature = "semantic")]
            embedder,
        )?;
        let hit = |k: usize| {
            gold.iter()
                .filter(|g| ranking.iter().take(k).any(|r| r == *g))
                .count()
        };
        let seen_pair = gold
            .iter()
            .enumerate()
            .any(|(i, &a)| gold[i + 1..].iter().any(|&b| co_used.contains(&(a, b))));
        rows.push(json!({
            "arm": arm.name, "order": seed, "conv": ci, "q": qi, "cat": q.cat, "n_ev": gold.len(),
            "r5": hit(5) as f64 / gold.len() as f64, "r10": hit(10) as f64 / gold.len() as f64,
            "f5": (hit(5) == gold.len()) as u8, "f10": (hit(10) == gold.len()) as u8, "seen_pair": seen_pair,
        }));
        if q.cat == 5 {
            continue; // adversarial questions never feed learning
        }
        for (i, &a) in gold.iter().enumerate() {
            for &b in &gold[i + 1..] {
                co_used.insert((a, b));
            }
        }
        let fb: Vec<i64> = match arm.feedback {
            Feedback::None => vec![],
            Feedback::Gold => gold.clone(),
            Feedback::Own => ranking.iter().take(3).copied().collect(),
        };
        for (j, id) in fb.into_iter().enumerate() {
            store.touch_at(id, "bench", now + j as i64)?;
        }
        last_feedback = Some(t);
    }
    Ok(rows)
}

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().collect();
    let get = |flag: &str, default: &str| -> String {
        args.iter()
            .position(|a| a == flag)
            .and_then(|i| args.get(i + 1))
            .cloned()
            .unwrap_or(default.to_string())
    };
    let opt = |flag: &str| -> Result<Option<String>> {
        let Some(i) = args.iter().position(|a| a == flag) else {
            return Ok(None);
        };
        let val = args
            .get(i + 1)
            .with_context(|| format!("missing value for {flag}"))?;
        Ok(Some(val.clone()))
    };
    let data = get("--data", "data/locomo/locomo10.json");
    let out = get("--out", "results/raw/locomo.jsonl");
    let orders: u64 = get("--orders", "5").parse()?;
    let threads: usize = get("--threads", "6").parse()?;
    let v1 = args.iter().any(|a| a == "--v1");
    let arms_arg = opt("--arms")?;
    let model_arg = opt("--model")?;
    let selected_arms = select_arms(arms_arg.as_deref())?;
    #[cfg(feature = "semantic")]
    let embedder: Option<Embedder> = {
        let needs_model = selected_arms
            .iter()
            .any(|a| matches!(a.retr, Retr::Dense | Retr::Hybrid));
        if needs_model {
            let dir = model_arg
                .as_deref()
                .context("--model <dir> is required when running dense or hybrid arms")?;
            Some(Embedder::load(std::path::Path::new(dir))?)
        } else {
            None
        }
    };
    #[cfg(feature = "semantic")]
    let embedder_ref = embedder.as_ref();
    #[cfg(not(feature = "semantic"))]
    if model_arg.is_some() {
        bail!("--model requires building amem-bench with --features semantic");
    }
    let (convs, malformed) = load(&data)?;
    if convs.is_empty() {
        bail!("no conversations in {data}");
    }
    eprintln!(
        "{} conversations, {} turns, {} questions, {} malformed evidence tokens dropped",
        convs.len(),
        convs.iter().map(|c| c.turns.len()).sum::<usize>(),
        convs.iter().map(|c| c.qa.len()).sum::<usize>(),
        malformed
    );
    let mut jobs: Vec<(usize, Arm, u64)> = Vec::new();
    for ci in 0..convs.len() {
        for &arm in &selected_arms {
            let n = if arm.feedback == Feedback::None {
                1
            } else {
                orders
            };
            jobs.extend((0..n).map(|s| (ci, arm, s)));
        }
    }
    let total = jobs.len();
    let jobs = std::sync::Mutex::new(jobs);
    let rows = std::sync::Mutex::new(Vec::new());
    std::thread::scope(|sc| -> Result<()> {
        let workers: Vec<_> = (0..threads)
            .map(|_| {
                sc.spawn(|| -> Result<()> {
                    loop {
                        let Some((ci, arm, seed)) = jobs.lock().unwrap().pop() else {
                            return Ok(());
                        };
                        let r = run(
                            &convs[ci],
                            ci,
                            arm,
                            seed,
                            v1,
                            #[cfg(feature = "semantic")]
                            embedder_ref,
                        )?;
                        rows.lock().unwrap().extend(r);
                    }
                })
            })
            .collect();
        for w in workers {
            w.join().map_err(|_| anyhow::anyhow!("worker panicked"))??;
        }
        Ok(())
    })?;
    let rows = rows.into_inner().unwrap();
    if let Some(dir) = std::path::Path::new(&out).parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut w = BufWriter::new(std::fs::File::create(&out)?);
    for r in &rows {
        writeln!(w, "{r}")?;
    }
    eprintln!("{total} runs, {} rows -> {out}", rows.len());
    Ok(())
}
