use crate::protocol::{
    INVALID_PARAMS, INVALID_REQUEST, LATEST_PROTOCOL_VERSION, METHOD_NOT_FOUND, PARSE_ERROR,
};
use crate::server::Server;
use amem_core::Store;
use serde_json::{Value, json};
use std::collections::HashSet;

fn test_server() -> Server {
    let store = Store::open_in_memory().expect("in-memory store");
    Server::with_identity(store, 4242, 1_700_000_000_000)
}

fn call_tool(server: &mut Server, id: Value, name: &str, arguments: Value) -> Value {
    let req = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "tools/call",
        "params": {
            "name": name,
            "arguments": arguments,
        }
    });
    server.handle_value(req).expect("tools/call always replies")
}

fn parse_tool_json(resp: &Value) -> Value {
    let result = resp.get("result").expect("expected result");
    assert_eq!(result["isError"], Value::Bool(false), "tool failed: {resp}");
    let text = result["content"][0]["text"]
        .as_str()
        .expect("text content block");
    serde_json::from_str(text).expect("valid JSON in tool text")
}

#[test]
fn initialize_negotiates_version_and_sets_session() {
    let mut server = test_server();

    let resp = server
        .handle_value(json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-06-18",
                "capabilities": {},
                "clientInfo": { "name": "Claude Desktop", "version": "1.2.3" }
            }
        }))
        .expect("initialize replies");

    assert_eq!(resp["jsonrpc"], "2.0");
    assert_eq!(resp["id"], 1);
    assert_eq!(resp["result"]["protocolVersion"], "2025-06-18");
    assert!(resp["result"]["capabilities"]["tools"].is_object());
    assert_eq!(resp["result"]["serverInfo"]["name"], "amem-mcp");
    assert_eq!(
        resp["result"]["serverInfo"]["version"],
        env!("CARGO_PKG_VERSION")
    );
    assert_eq!(server.session_id(), "mcp-Claude-Desktop-4242-1700000000000");

    // Unsupported version falls back to our latest supported version; missing clientInfo uses "client".
    let resp2 = server
        .handle_value(json!({
            "jsonrpc": "2.0",
            "id": "init-2",
            "method": "initialize",
            "params": {
                "protocolVersion": "1999-01-01",
                "capabilities": {}
            }
        }))
        .expect("initialize replies");

    assert_eq!(resp2["id"], "init-2");
    assert_eq!(resp2["result"]["protocolVersion"], LATEST_PROTOCOL_VERSION);
    assert_eq!(server.session_id(), "mcp-client-4242-1700000000000");

    // notifications/initialized yields no response; ping yields empty object.
    assert!(
        server
            .handle_value(json!({
                "jsonrpc": "2.0",
                "method": "notifications/initialized"
            }))
            .is_none()
    );
    let pong = server
        .handle_value(json!({
            "jsonrpc": "2.0",
            "id": "p1",
            "method": "ping"
        }))
        .expect("ping replies");
    assert_eq!(pong["id"], "p1");
    assert_eq!(pong["result"], json!({}));
}

#[test]
fn tools_list_exposes_six_tools_with_valid_schemas() {
    let mut server = test_server();
    let resp = server
        .handle_value(json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/list"
        }))
        .expect("tools/list replies");

    let tools = resp["result"]["tools"].as_array().expect("tools array");
    assert_eq!(tools.len(), 6);

    let names: HashSet<&str> = tools
        .iter()
        .map(|t| t["name"].as_str().expect("tool name"))
        .collect();
    assert_eq!(
        names,
        HashSet::from([
            "memory_search",
            "memory_open",
            "memory_add",
            "memory_write",
            "memory_link",
            "memory_unlink",
        ])
    );

    for tool in tools {
        let desc = tool["description"].as_str().expect("description");
        assert!(!desc.trim().is_empty());

        let schema = tool["inputSchema"].as_object().expect("inputSchema object");
        assert_eq!(schema.get("type").and_then(Value::as_str), Some("object"));
        let props = schema
            .get("properties")
            .and_then(Value::as_object)
            .expect("properties object");
        assert!(!props.is_empty());
        for (prop_name, prop_def) in props {
            assert!(
                prop_def.get("type").and_then(Value::as_str).is_some(),
                "property {prop_name} missing type"
            );
        }
        let required = schema
            .get("required")
            .and_then(Value::as_array)
            .expect("required array");
        assert!(!required.is_empty());
        for req_key in required {
            let key = req_key.as_str().expect("required key string");
            assert!(
                props.contains_key(key),
                "required key {key} missing from properties"
            );
        }
    }
}

#[test]
fn add_search_open_link_unlink_round_trip() {
    let mut server = test_server();
    let _ = server.handle_value(json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2025-11-25",
            "capabilities": {},
            "clientInfo": { "name": "cursor" }
        }
    }));

    let add_a = parse_tool_json(&call_tool(
        &mut server,
        json!(2),
        "memory_add",
        json!({
            "title": "Rust WAL",
            "body": "SQLite WAL lets the desktop app and MCP server share one database."
        }),
    ));
    let id_a = add_a["id"].as_i64().expect("id_a");

    let add_b = parse_tool_json(&call_tool(
        &mut server,
        json!(3),
        "memory_add",
        json!({
            "body": "# Spreading Activation\nPersonalised PageRank surfaces related notes."
        }),
    ));
    let id_b = add_b["id"].as_i64().expect("id_b");

    let add_c = parse_tool_json(&call_tool(
        &mut server,
        json!(4),
        "memory_add",
        json!({
            "title": "Tauri Commands",
            "body": "Desktop UI polls data_version every 1.5 seconds."
        }),
    ));
    let id_c = add_c["id"].as_i64().expect("id_c");

    // Batch adds must not count as uses.
    assert_eq!(server.store().stats().expect("stats").uses, 0);

    // Search finds A and does not count as a use.
    let search_1 = parse_tool_json(&call_tool(
        &mut server,
        json!(5),
        "memory_search",
        json!({ "query": "SQLite WAL" }),
    ));
    let hits = search_1["hits"].as_array().expect("hits");
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0]["id"], id_a);
    assert_eq!(server.store().stats().expect("stats").uses, 0);

    // Open A, then open B in the same session: B's comes_to_mind shows A as used_together.
    let open_a = parse_tool_json(&call_tool(
        &mut server,
        json!(6),
        "memory_open",
        json!({ "id": id_a }),
    ));
    assert_eq!(open_a["memory"]["id"], id_a);
    assert_eq!(open_a["memory"]["uses"], 1);

    let open_b = parse_tool_json(&call_tool(
        &mut server,
        json!(7),
        "memory_open",
        json!({ "id": id_b }),
    ));
    assert_eq!(open_b["memory"]["id"], id_b);
    assert_eq!(open_b["memory"]["title"], "Spreading Activation");
    assert_eq!(open_b["memory"]["uses"], 1);

    let ctm_b = open_b["comes_to_mind"]
        .as_array()
        .expect("comes_to_mind array");
    let suggestion_a = ctm_b
        .iter()
        .find(|s| s["id"] == id_a)
        .expect("A should come to mind when opening B");
    let reasons = suggestion_a["reasons"].as_array().expect("reasons");
    assert!(
        reasons.iter().any(|r| r["kind"] == "used_together"),
        "expected used_together reason, got: {reasons:?}"
    );

    // Searching for A now surfaces B in comes_to_mind (with A excluded from comes_to_mind).
    let search_2 = parse_tool_json(&call_tool(
        &mut server,
        json!(8),
        "memory_search",
        json!({ "query": "SQLite WAL", "k": 5 }),
    ));
    let ctm_s = search_2["comes_to_mind"].as_array().expect("comes_to_mind");
    assert!(ctm_s.iter().all(|s| s["id"] != id_a));
    assert!(ctm_s.iter().any(|s| s["id"] == id_b));

    // Link A and C; unlink A and B.
    let linked = parse_tool_json(&call_tool(
        &mut server,
        json!(9),
        "memory_link",
        json!({ "a": id_a, "b": id_c }),
    ));
    assert_eq!(linked["ok"], true);

    let unlinked = parse_tool_json(&call_tool(
        &mut server,
        json!(10),
        "memory_unlink",
        json!({ "a": id_a, "b": id_b }),
    ));
    assert_eq!(unlinked["ok"], true);

    // Opening A now surfaces C ("linked") and does not surface B (unlinked & blocked).
    let open_a2 = parse_tool_json(&call_tool(
        &mut server,
        json!(11),
        "memory_open",
        json!({ "id": id_a }),
    ));
    let ctm_a2 = open_a2["comes_to_mind"].as_array().expect("comes_to_mind");
    assert!(ctm_a2.iter().all(|s| s["id"] != id_b));
    let suggestion_c = ctm_a2
        .iter()
        .find(|s| s["id"] == id_c)
        .expect("C should come to mind via link");
    assert!(
        suggestion_c["reasons"]
            .as_array()
            .expect("reasons")
            .iter()
            .any(|r| r["kind"] == "linked")
    );
}

#[test]
fn missing_id_and_bad_arguments_return_tool_is_error() {
    let mut server = test_server();

    let missing = call_tool(&mut server, json!(1), "memory_open", json!({ "id": 9999 }));
    assert!(missing.get("error").is_none());
    assert_eq!(missing["result"]["isError"], true);
    assert!(
        missing["result"]["content"][0]["text"]
            .as_str()
            .expect("error text")
            .contains("9999")
    );

    let missing_arg = call_tool(&mut server, json!(2), "memory_add", json!({}));
    assert!(missing_arg.get("error").is_none());
    assert_eq!(missing_arg["result"]["isError"], true);

    let bad_k = call_tool(
        &mut server,
        json!(3),
        "memory_search",
        json!({ "query": "test", "k": 0 }),
    );
    assert!(bad_k.get("error").is_none());
    assert_eq!(bad_k["result"]["isError"], true);

    let bad_link = call_tool(
        &mut server,
        json!(4),
        "memory_link",
        json!({ "a": 1, "b": 2 }),
    );
    assert!(bad_link.get("error").is_none());
    assert_eq!(bad_link["result"]["isError"], true);

    let unknown_tool = call_tool(&mut server, json!(5), "memory_nope", json!({}));
    assert_eq!(unknown_tool["error"]["code"], INVALID_PARAMS);
}

#[test]
fn unknown_method_and_garbage_lines_return_jsonrpc_errors() {
    let mut server = test_server();

    let unknown = server
        .handle_value(json!({
            "jsonrpc": "2.0",
            "id": 77,
            "method": "resources/list"
        }))
        .expect("unknown method replies");
    assert_eq!(unknown["id"], 77);
    assert_eq!(unknown["error"]["code"], METHOD_NOT_FOUND);

    let garbage = server
        .handle_line("{not valid json\n")
        .expect("garbage replies");
    assert_eq!(garbage["id"], Value::Null);
    assert_eq!(garbage["error"]["code"], PARSE_ERROR);

    let non_object = server.handle_line("[1, 2, 3]\n").expect("array replies");
    assert_eq!(non_object["id"], Value::Null);
    assert_eq!(non_object["error"]["code"], INVALID_REQUEST);

    assert!(server.handle_line("   \n").is_none());
}

#[test]
fn cli_db_flag_parsing() {
    let p1 = crate::resolve_db_path(["--db".to_string(), "test.db".to_string()])
        .expect("valid --db")
        .expect("path");
    assert_eq!(p1, std::path::PathBuf::from("test.db"));

    let p2 = crate::resolve_db_path(["--db=other.db".to_string()])
        .expect("valid --db=")
        .expect("path");
    assert_eq!(p2, std::path::PathBuf::from("other.db"));

    assert!(crate::resolve_db_path(["--db".to_string()]).is_err());
    assert!(crate::resolve_db_path(["--unknown".to_string()]).is_err());
}

#[test]
fn import_flag_is_split_from_db_args() {
    let args = ["--import", "vault", "--db", "x.db"].map(String::from);
    let (dir, rest) = crate::split_flag(args, "--import").unwrap();
    assert_eq!(dir.as_deref(), Some(std::path::Path::new("vault")));
    assert_eq!(rest, ["--db", "x.db"]);
    assert!(crate::split_flag(["--import".to_string()], "--import").is_err());
    assert!(crate::split_flag(["--import".to_string(), String::new()], "--import").is_err());
    let (v, rest) = crate::split_flag(
        ["--vault", "notes", "--db", "y.db"].map(String::from),
        "--vault",
    )
    .unwrap();
    assert_eq!(v.as_deref(), Some(std::path::Path::new("notes")));
    assert_eq!(rest, ["--db", "y.db"]);
}

fn vault_server(tag: &str) -> (Server, std::path::PathBuf) {
    // tag keeps parallel tests from sharing (and deleting) one folder
    let dir = std::env::temp_dir().join(format!(
        "amem-mcp-vault-{tag}-{}-{}",
        std::process::id(),
        amem_core::now_ms()
    ));
    std::fs::create_dir_all(dir.join("20 Career")).unwrap();
    std::fs::write(dir.join("20 Career").join("Jobs.md"), "old jobs note").unwrap();
    let store = Store::open_in_memory().expect("in-memory store");
    store.import_markdown_dir(&dir).unwrap();
    let server =
        Server::with_identity(store, 4242, 1_700_000_000_000).with_vault(Some(dir.clone()));
    (server, dir)
}

#[test]
fn memory_write_updates_vault_file_and_keeps_id() {
    let (mut server, dir) = vault_server("write");
    let jobs = server.store().search("jobs", 1).unwrap()[0].id;

    let resp = call_tool(
        &mut server,
        json!(1),
        "memory_write",
        json!({"title": "Jobs", "folder": "20 Career", "body": "new jobs note"}),
    );
    let out = parse_tool_json(&resp);
    assert_eq!(out["id"], json!(jobs), "same memory, not a duplicate");
    let file = dir.join("20 Career").join("Jobs.md");
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "new jobs note");

    let resp = call_tool(
        &mut server,
        json!(2),
        "memory_write",
        json!({"title": "Jobs", "folder": "20 Career", "body": "- line two", "append": true}),
    );
    parse_tool_json(&resp);
    assert_eq!(
        std::fs::read_to_string(&file).unwrap(),
        "new jobs note
- line two"
    );
    assert_eq!(
        server.store().get(jobs).unwrap().unwrap().body,
        "new jobs note
- line two"
    );

    // Default folder for new notes; a later re-import does not duplicate it.
    let resp = call_tool(
        &mut server,
        json!(3),
        "memory_write",
        json!({"title": "Fresh Fact", "body": "see [[Jobs]]"}),
    );
    let fresh = parse_tool_json(&resp)["id"].as_i64().unwrap();
    assert!(
        dir.join("90 Meta")
            .join("Claude Memory")
            .join("Fresh Fact.md")
            .exists()
    );
    let r = server.store().import_markdown_dir(&dir).unwrap();
    assert_eq!((r.added, r.updated), (0, 0));
    let edges = server
        .store()
        .neighbors(fresh, amem_core::now_ms())
        .unwrap();
    assert!(edges.iter().any(|e| e.other == jobs));
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn memory_write_refuses_paths_outside_the_vault() {
    let (mut server, dir) = vault_server("refuse");
    for args in [
        json!({"title": "../evil", "body": "x"}),
        json!({"title": "a/b", "body": "x"}),
        json!({"title": ".hidden", "body": "x"}),
        json!({"title": "", "body": "x"}),
        json!({"title": "ok", "folder": "../out", "body": "x"}),
        json!({"title": "ok", "folder": "/abs", "body": "x"}),
        json!({"title": "ok", "folder": "C:/abs", "body": "x"}),
        json!({"title": "ok", "folder": ".git", "body": "x"}),
        json!({"title": "ok", "body": "x", "append": "yes"}),
    ] {
        let resp = call_tool(&mut server, json!(1), "memory_write", args.clone());
        assert_eq!(
            resp["result"]["isError"],
            json!(true),
            "should refuse {args}"
        );
    }
    assert!(!dir.parent().unwrap().join("evil.md").exists());
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn memory_write_is_off_without_a_vault() {
    let mut server = test_server();
    let resp = call_tool(
        &mut server,
        json!(1),
        "memory_write",
        json!({"title": "t", "body": "b"}),
    );
    assert_eq!(resp["result"]["isError"], json!(true));
}
