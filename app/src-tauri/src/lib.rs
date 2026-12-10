use amem_core::{
    Cue, Edge, Embedder, Hit, ImportReport, Memory, MemorySummary, Stats, Store, Suggestion,
    default_db_path, now_ms,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use tauri::{Manager, State};

struct AppState {
    store: Mutex<Store>,
    embedder: Mutex<Option<Embedder>>,
    session: String,
    db_path: PathBuf,
    model_dir: PathBuf,
    settings_path: PathBuf,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Settings {
    last_import_dir: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct McpConfig {
    pub exe: Option<String>,
    pub db: String,
    pub claude_desktop: String,
    pub claude_code: String,
    pub cursor: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct GraphNode {
    pub id: i64,
    pub title: String,
    pub uses: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct GraphEdge {
    pub a: i64,
    pub b: i64,
    pub kind: &'static str,
    pub weight: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct GraphData {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
}

fn err_str(err: impl std::fmt::Display) -> String {
    err.to_string()
}

fn lock_store(state: &AppState) -> Result<MutexGuard<'_, Store>, String> {
    state
        .store
        .lock()
        .map_err(|_| "memory store lock poisoned".to_string())
}

fn resolve_model_dir(db_path: &Path) -> PathBuf {
    if let Some(val) = std::env::var_os("AMEM_MODEL") {
        let text = val.to_string_lossy();
        if !text.trim().is_empty() {
            return PathBuf::from(val);
        }
    }
    db_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("models")
        .join("potion-base-8M")
}

fn read_settings(path: &Path) -> Settings {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return Settings::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn write_settings(path: &Path, settings: &Settings) -> Result<(), String> {
    let json = serde_json::to_string_pretty(settings).map_err(err_str)?;
    std::fs::write(path, json).map_err(err_str)
}

fn display_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    raw.strip_prefix(r"\\?\").unwrap_or(&raw).to_string()
}

fn find_mcp_exe() -> Option<PathBuf> {
    let current = std::env::current_exe().ok()?;
    let dir = current.parent()?;
    let name = if cfg!(windows) {
        "amem-mcp.exe"
    } else {
        "amem-mcp"
    };
    let candidate = dir.join(name);
    candidate.is_file().then_some(candidate)
}

fn build_mcp_config(exe: Option<PathBuf>, db: &Path) -> Result<McpConfig, String> {
    let db_str = display_path(db);
    let exe_str = exe.map(|p| display_path(&p));
    let cmd = exe_str.as_deref().unwrap_or("amem-mcp");
    let json_obj = serde_json::json!({
        "mcpServers": {
            "active-memory": {
                "command": cmd,
                "args": ["--db", &db_str],
            }
        }
    });
    let json_pretty = serde_json::to_string_pretty(&json_obj).map_err(err_str)?;
    let claude_code = format!(r#"claude mcp add active-memory -- "{cmd}" --db "{db_str}""#);
    Ok(McpConfig {
        exe: exe_str,
        db: db_str,
        claude_desktop: json_pretty.clone(),
        claude_code,
        cursor: json_pretty,
    })
}

#[tauri::command]
fn search(
    query: String,
    k: usize,
    mode: Option<String>,
    state: State<'_, AppState>,
) -> Result<Vec<Hit>, String> {
    let mode_str = mode.as_deref().unwrap_or("keyword");
    match mode_str {
        "keyword" => {
            let store = lock_store(&state)?;
            store.search(&query, k).map_err(err_str)
        }
        "meaning" | "hybrid" => {
            let mut embedder_guard = state
                .embedder
                .lock()
                .map_err(|_| "embedder lock poisoned".to_string())?;
            if embedder_guard.is_none() {
                let loaded = Embedder::load(&state.model_dir).map_err(err_str)?;
                *embedder_guard = Some(loaded);
            }
            let embedder = embedder_guard
                .as_ref()
                .ok_or_else(|| "embedding model is not loaded".to_string())?;
            let store = lock_store(&state)?;
            if mode_str == "meaning" {
                store.search_semantic(embedder, &query, k).map_err(err_str)
            } else {
                store.search_hybrid(embedder, &query, k).map_err(err_str)
            }
        }
        other => Err(format!(
            "unknown search mode '{other}' (expected keyword, meaning, or hybrid)"
        )),
    }
}

#[tauri::command]
fn search_modes(state: State<'_, AppState>) -> Vec<String> {
    let mut modes = vec!["keyword".to_string()];
    if state.model_dir.is_dir() {
        modes.push("meaning".to_string());
        modes.push("hybrid".to_string());
    }
    modes
}

#[tauri::command]
fn list_recent(limit: usize, state: State<'_, AppState>) -> Result<Vec<MemorySummary>, String> {
    let store = lock_store(&state)?;
    store.list_recent(limit).map_err(err_str)
}

#[tauri::command]
fn get_memory(id: i64, state: State<'_, AppState>) -> Result<Option<Memory>, String> {
    let store = lock_store(&state)?;
    store.get(id).map_err(err_str)
}

#[tauri::command]
fn mark_used(id: i64, state: State<'_, AppState>) -> Result<(), String> {
    let store = lock_store(&state)?;
    store.touch(id, &state.session).map_err(err_str)
}

#[tauri::command]
fn recall(cue: Cue, k: usize, state: State<'_, AppState>) -> Result<Vec<Suggestion>, String> {
    let store = lock_store(&state)?;
    store.recall(&cue, k).map_err(err_str)
}

#[tauri::command]
fn add_memory(title: String, body: String, state: State<'_, AppState>) -> Result<i64, String> {
    let store = lock_store(&state)?;
    store.add(&title, &body, None).map_err(err_str)
}

#[tauri::command]
fn update_memory(
    id: i64,
    title: String,
    body: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let store = lock_store(&state)?;
    store.update(id, &title, &body).map_err(err_str)
}

#[tauri::command]
fn delete_memory(id: i64, state: State<'_, AppState>) -> Result<(), String> {
    let store = lock_store(&state)?;
    store.delete(id).map_err(err_str)
}

#[tauri::command]
fn link(a: i64, b: i64, state: State<'_, AppState>) -> Result<(), String> {
    let store = lock_store(&state)?;
    store.link(a, b).map_err(err_str)
}

#[tauri::command]
fn unlink(a: i64, b: i64, state: State<'_, AppState>) -> Result<(), String> {
    let store = lock_store(&state)?;
    store.unlink(a, b).map_err(err_str)
}

#[tauri::command]
fn neighbors(id: i64, state: State<'_, AppState>) -> Result<Vec<Edge>, String> {
    let store = lock_store(&state)?;
    store.neighbors(id, now_ms()).map_err(err_str)
}

#[tauri::command]
fn import_dir(path: String, state: State<'_, AppState>) -> Result<ImportReport, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("folder path is empty".to_string());
    }
    let store = lock_store(&state)?;
    let report = store
        .import_markdown_dir(Path::new(trimmed))
        .map_err(err_str)?;
    let settings = Settings {
        last_import_dir: Some(trimmed.to_string()),
    };
    write_settings(&state.settings_path, &settings)?;
    Ok(report)
}

#[tauri::command]
fn resync(state: State<'_, AppState>) -> Result<ImportReport, String> {
    let store = lock_store(&state)?;
    let dir = read_settings(&state.settings_path)
        .last_import_dir
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "no folder has been imported yet".to_string())?;
    store.import_markdown_dir(Path::new(&dir)).map_err(err_str)
}

#[tauri::command]
fn last_import_dir(state: State<'_, AppState>) -> Result<Option<String>, String> {
    let _guard = lock_store(&state)?;
    Ok(read_settings(&state.settings_path)
        .last_import_dir
        .filter(|s| !s.trim().is_empty()))
}

#[tauri::command]
fn stats(state: State<'_, AppState>) -> Result<Stats, String> {
    let store = lock_store(&state)?;
    store.stats().map_err(err_str)
}

#[tauri::command]
fn data_version(state: State<'_, AppState>) -> Result<i64, String> {
    let store = lock_store(&state)?;
    store.data_version().map_err(err_str)
}

fn collect_subgraph_edges(
    store: &Store,
    selected: &HashSet<i64>,
    cached: &HashMap<i64, Vec<Edge>>,
    now: i64,
) -> Result<Vec<GraphEdge>, String> {
    let mut merged: BTreeMap<(i64, i64, &'static str), f64> = BTreeMap::new();
    let mut ids: Vec<i64> = selected.iter().copied().collect();
    ids.sort_unstable();

    for id in ids {
        let fetched;
        let edges = match cached.get(&id) {
            Some(list) => list.as_slice(),
            None => {
                fetched = store.neighbors(id, now).map_err(err_str)?;
                fetched.as_slice()
            }
        };
        for edge in edges {
            if edge.other == id || !selected.contains(&edge.other) {
                continue;
            }
            let (a, b) = if id < edge.other {
                (id, edge.other)
            } else {
                (edge.other, id)
            };
            let kind = match edge.kind.as_str() {
                "link" => "linked",
                "hebb" => "learned",
                _ => continue,
            };
            merged
                .entry((a, b, kind))
                .and_modify(|w| *w = w.max(edge.weight))
                .or_insert(edge.weight);
        }
    }

    Ok(merged
        .into_iter()
        .map(|((a, b, kind), weight)| GraphEdge { a, b, kind, weight })
        .collect())
}

fn ranked_neighbors(edges: &[Edge]) -> Vec<(i64, f64)> {
    let mut weights: HashMap<i64, f64> = HashMap::new();
    for edge in edges {
        *weights.entry(edge.other).or_insert(0.0) += edge.weight;
    }
    let mut list: Vec<(i64, f64)> = weights.into_iter().collect();
    list.sort_by(|x, y| y.1.total_cmp(&x.1).then(x.0.cmp(&y.0)));
    list
}

fn build_graph(store: &Store, focus: Option<i64>, limit: usize) -> Result<GraphData, String> {
    if limit == 0 {
        return Ok(GraphData {
            nodes: Vec::new(),
            edges: Vec::new(),
        });
    }
    let now = now_ms();

    if let Some(focus_id) = focus {
        let Some(focus_mem) = store.get(focus_id).map_err(err_str)? else {
            return Ok(GraphData {
                nodes: Vec::new(),
                edges: Vec::new(),
            });
        };

        let mut selected: HashSet<i64> = HashSet::new();
        let mut cached: HashMap<i64, Vec<Edge>> = HashMap::new();
        selected.insert(focus_id);

        let focus_edges = store.neighbors(focus_id, now).map_err(err_str)?;
        let mut hop1: Vec<i64> = Vec::new();
        for (other, _) in ranked_neighbors(&focus_edges) {
            if selected.len() >= limit {
                break;
            }
            if selected.insert(other) {
                hop1.push(other);
            }
        }
        cached.insert(focus_id, focus_edges);

        if selected.len() < limit {
            let mut hop2_scores: HashMap<i64, f64> = HashMap::new();
            for n1 in &hop1 {
                let n1_edges = store.neighbors(*n1, now).map_err(err_str)?;
                for edge in &n1_edges {
                    if !selected.contains(&edge.other) {
                        *hop2_scores.entry(edge.other).or_insert(0.0) += edge.weight;
                    }
                }
                cached.insert(*n1, n1_edges);
            }
            let mut hop2: Vec<(i64, f64)> = hop2_scores.into_iter().collect();
            hop2.sort_by(|x, y| y.1.total_cmp(&x.1).then(x.0.cmp(&y.0)));
            for (other, _) in hop2 {
                if selected.len() >= limit {
                    break;
                }
                selected.insert(other);
            }
        }

        let mut nodes = Vec::with_capacity(selected.len());
        let mut ordered_ids: Vec<i64> = selected.iter().copied().collect();
        ordered_ids.sort_unstable();
        for id in ordered_ids {
            if id == focus_id {
                nodes.push(GraphNode {
                    id: focus_mem.id,
                    title: focus_mem.title.clone(),
                    uses: focus_mem.uses,
                });
            } else if let Some(mem) = store.get(id).map_err(err_str)? {
                nodes.push(GraphNode {
                    id: mem.id,
                    title: mem.title,
                    uses: mem.uses,
                });
            }
        }
        let valid_ids: HashSet<i64> = nodes.iter().map(|n| n.id).collect();
        let edges = collect_subgraph_edges(store, &valid_ids, &cached, now)?;
        return Ok(GraphData { nodes, edges });
    }

    let total = store.stats().map_err(err_str)?.memories.max(0) as usize;
    if total == 0 {
        return Ok(GraphData {
            nodes: Vec::new(),
            edges: Vec::new(),
        });
    }
    let mut all = store.list_recent(total).map_err(err_str)?;
    all.sort_by(|a, b| {
        b.uses
            .cmp(&a.uses)
            .then(b.updated_at.cmp(&a.updated_at))
            .then(a.id.cmp(&b.id))
    });
    all.truncate(limit);
    all.sort_by_key(|m| m.id);

    let selected: HashSet<i64> = all.iter().map(|m| m.id).collect();
    let nodes: Vec<GraphNode> = all
        .into_iter()
        .map(|m| GraphNode {
            id: m.id,
            title: m.title,
            uses: m.uses,
        })
        .collect();
    let cached = HashMap::new();
    let edges = collect_subgraph_edges(store, &selected, &cached, now)?;
    Ok(GraphData { nodes, edges })
}

#[tauri::command]
fn memory_by_title(
    title: String,
    state: State<'_, AppState>,
) -> Result<Option<MemorySummary>, String> {
    let needle = title.trim().to_lowercase();
    if needle.is_empty() {
        return Ok(None);
    }
    let store = lock_store(&state)?;
    let total = store.stats().map_err(err_str)?.memories.max(0) as usize;
    if total == 0 {
        return Ok(None);
    }
    let all = store.list_recent(total).map_err(err_str)?;
    Ok(all
        .into_iter()
        .find(|m| m.title.trim().to_lowercase() == needle))
}

#[tauri::command]
fn graph(
    focus: Option<i64>,
    limit: usize,
    state: State<'_, AppState>,
) -> Result<GraphData, String> {
    let store = lock_store(&state)?;
    build_graph(&store, focus, limit)
}

#[tauri::command]
fn mcp_config(state: State<'_, AppState>) -> Result<McpConfig, String> {
    build_mcp_config(find_mcp_exe(), &state.db_path)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let result = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let db_path = default_db_path()?;
            let model_dir = resolve_model_dir(&db_path);
            let settings_path = db_path.with_file_name("settings.json");
            let store = Store::open(&db_path)?;
            let session = format!("app-{}-{}", std::process::id(), now_ms());
            app.manage(AppState {
                store: Mutex::new(store),
                embedder: Mutex::new(None),
                session,
                db_path,
                model_dir,
                settings_path,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            search,
            search_modes,
            list_recent,
            get_memory,
            mark_used,
            recall,
            add_memory,
            update_memory,
            delete_memory,
            link,
            unlink,
            neighbors,
            import_dir,
            resync,
            last_import_dir,
            stats,
            data_version,
            mcp_config,
            memory_by_title,
            graph,
        ])
        .run(tauri::generate_context!());

    if let Err(err) = result {
        eprintln!("active-memory failed to start: {err}");
        std::process::exit(1);
    }
}
