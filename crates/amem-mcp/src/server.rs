//! Stateful MCP request handler decoupled from stdio for direct unit testing.

use crate::protocol::{
    INVALID_PARAMS, INVALID_REQUEST, JSONRPC_VERSION, METHOD_NOT_FOUND, PARSE_ERROR, err_response,
    negotiate_protocol_version, ok_response, sanitize_client_name,
};
use crate::tools;
#[cfg(feature = "semantic")]
use amem_core::Embedder;
use amem_core::{Store, now_ms};
use serde_json::{Value, json};
use std::path::PathBuf;

pub struct Server {
    store: Store,
    vault: Option<PathBuf>,
    #[cfg(feature = "semantic")]
    model_dir: Option<PathBuf>,
    #[cfg(feature = "semantic")]
    embedder: Option<Embedder>,
    session_id: String,
    pid: u32,
    start_ms: i64,
}

impl Server {
    pub fn new(store: Store) -> Self {
        Self::with_identity(store, std::process::id(), now_ms())
    }

    pub fn with_identity(store: Store, pid: u32, start_ms: i64) -> Self {
        let session_id = format!("mcp-client-{pid}-{start_ms}");
        Self {
            store,
            vault: None,
            #[cfg(feature = "semantic")]
            model_dir: None,
            #[cfg(feature = "semantic")]
            embedder: None,
            session_id,
            pid,
            start_ms,
        }
    }

    /// Folder that `memory_write` writes notes into (the markdown vault this DB is imported from).
    pub fn with_vault(mut self, vault: Option<PathBuf>) -> Self {
        self.vault = vault;
        self
    }

    /// Local embedding model folder resolved at startup; loaded lazily on the first semantic query.
    #[cfg(feature = "semantic")]
    pub fn with_model_dir(mut self, model_dir: Option<PathBuf>) -> Self {
        self.model_dir = model_dir;
        self.embedder = None;
        self
    }

    /// Local embedding model folder (unused when built without the `semantic` feature).
    #[cfg(not(feature = "semantic"))]
    pub fn with_model_dir(self, _model_dir: Option<PathBuf>) -> Self {
        self
    }

    #[cfg(all(test, feature = "semantic"))]
    pub fn has_loaded_embedder(&self) -> bool {
        self.embedder.is_some()
    }

    #[cfg(test)]
    pub fn session_id(&self) -> &str {
        &self.session_id
    }

    #[cfg(test)]
    pub fn store(&self) -> &Store {
        &self.store
    }

    /// Process one newline-delimited JSON-RPC frame. Returns `None` for notifications and blank lines.
    pub fn handle_line(&mut self, line: &str) -> Option<Value> {
        if line.trim().is_empty() {
            return None;
        }
        let msg: Value = match serde_json::from_str(line) {
            Ok(v) => v,
            Err(err) => {
                return Some(err_response(
                    Value::Null,
                    PARSE_ERROR,
                    format!("Parse error: {err}"),
                ));
            }
        };
        self.handle_value(msg)
    }

    pub fn handle_value(&mut self, msg: Value) -> Option<Value> {
        let Some(obj) = msg.as_object() else {
            return Some(err_response(
                Value::Null,
                INVALID_REQUEST,
                "Invalid Request: expected a JSON object",
            ));
        };

        let id = obj.get("id").cloned();
        if let Some(ref id_val) = id
            && !(id_val.is_string() || id_val.is_number() || id_val.is_null())
        {
            return Some(err_response(
                Value::Null,
                INVALID_REQUEST,
                "Invalid Request: 'id' must be a string, number, or null",
            ));
        }

        if obj.get("jsonrpc").and_then(Value::as_str) != Some(JSONRPC_VERSION) {
            return Some(err_response(
                id.unwrap_or(Value::Null),
                INVALID_REQUEST,
                "Invalid Request: 'jsonrpc' must be \"2.0\"",
            ));
        }

        let Some(method) = obj.get("method").and_then(Value::as_str) else {
            return Some(err_response(
                id.unwrap_or(Value::Null),
                INVALID_REQUEST,
                "Invalid Request: missing string 'method'",
            ));
        };

        // Notifications never receive a JSON-RPC reply.
        if method == "notifications/initialized" {
            return None;
        }
        let id = id?;

        let params = obj.get("params");
        match method {
            "initialize" => Some(self.handle_initialize(id, params)),
            "ping" => Some(ok_response(id, json!({}))),
            "tools/list" => Some(ok_response(
                id,
                json!({ "tools": tools::tool_definitions() }),
            )),
            "tools/call" => Some(self.handle_tools_call(id, params)),
            _ => Some(err_response(
                id,
                METHOD_NOT_FOUND,
                format!("Method not found: {method}"),
            )),
        }
    }

    fn handle_initialize(&mut self, id: Value, params: Option<&Value>) -> Value {
        if let Some(p) = params
            && !(p.is_object() || p.is_null())
        {
            return err_response(id, INVALID_PARAMS, "Invalid params: expected an object");
        }

        let requested_version = params
            .and_then(|p| p.get("protocolVersion"))
            .and_then(Value::as_str);
        let protocol_version = negotiate_protocol_version(requested_version);

        let client_name = sanitize_client_name(
            params
                .and_then(|p| p.get("clientInfo"))
                .and_then(|ci| ci.get("name"))
                .and_then(Value::as_str),
        );
        self.session_id = format!("mcp-{client_name}-{}-{}", self.pid, self.start_ms);

        ok_response(
            id,
            json!({
                "protocolVersion": protocol_version,
                "capabilities": {
                    "tools": {
                        "listChanged": false
                    }
                },
                "serverInfo": {
                    "name": "amem-mcp",
                    "version": env!("CARGO_PKG_VERSION"),
                },
                "instructions": "Afterthought stores local notes in a graph that learns from use. Search with memory_search, then call memory_open on notes you actually need; opening memories in a conversation teaches Afterthought which notes belong together and surfaces related notes in comes_to_mind.",
            }),
        )
    }

    fn handle_tools_call(&mut self, id: Value, params: Option<&Value>) -> Value {
        let Some(params_obj) = params.and_then(Value::as_object) else {
            return err_response(id, INVALID_PARAMS, "Invalid params: expected an object");
        };
        let Some(name) = params_obj.get("name").and_then(Value::as_str) else {
            return err_response(id, INVALID_PARAMS, "Invalid params: missing tool 'name'");
        };
        let args = params_obj.get("arguments");
        #[cfg(feature = "semantic")]
        let mut model = tools::ModelSlot::new(self.model_dir.as_deref(), &mut self.embedder);
        #[cfg(not(feature = "semantic"))]
        let mut model = tools::ModelSlot::disabled();
        match tools::call_tool(
            &self.store,
            self.vault.as_deref(),
            &mut model,
            &self.session_id,
            name,
            args,
        ) {
            Ok(result) => ok_response(id, result),
            Err(msg) => err_response(id, INVALID_PARAMS, msg),
        }
    }
}
