#!/usr/bin/env python3
"""End-to-end stdio smoke test for amem-mcp using the Python standard library only."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any


EXPECTED_TOOLS = {
    "memory_search",
    "memory_open",
    "memory_add",
    "memory_link",
    "memory_unlink",
    "memory_write",
}


def find_binary() -> Path:
    repo_root = Path(__file__).resolve().parent.parent
    exe = "amem-mcp.exe" if os.name == "nt" else "amem-mcp"
    path = repo_root / "target" / "debug" / exe
    if not path.is_file():
        raise FileNotFoundError(f"amem-mcp binary not found at {path}")
    return path


def send_raw(proc: subprocess.Popen[str], line: str) -> None:
    assert proc.stdin is not None
    proc.stdin.write(line + "\n")
    proc.stdin.flush()


def send_json(proc: subprocess.Popen[str], payload: dict[str, Any]) -> None:
    send_raw(proc, json.dumps(payload, separators=(",", ":")))


def recv_json(proc: subprocess.Popen[str], label: str) -> dict[str, Any]:
    assert proc.stdout is not None
    raw = proc.stdout.readline()
    if not raw:
        err_out = proc.stderr.read() if proc.stderr is not None else ""
        raise AssertionError(
            f"{label}: unexpected EOF from server (stderr={err_out.strip()!r})"
        )
    try:
        msg = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise AssertionError(f"{label}: stdout line was not valid JSON: {raw!r}") from exc
    if not isinstance(msg, dict) or msg.get("jsonrpc") != "2.0":
        raise AssertionError(f"{label}: invalid JSON-RPC 2.0 envelope: {msg!r}")
    return msg


def parse_tool_result(
    resp: dict[str, Any], expected_id: Any, *, expect_error: bool = False
) -> Any:
    if resp.get("id") != expected_id:
        raise AssertionError(f"id mismatch: expected {expected_id!r}, got {resp.get('id')!r}")
    if "error" in resp:
        raise AssertionError(f"expected tool result, got JSON-RPC error: {resp['error']!r}")
    result = resp.get("result")
    if not isinstance(result, dict):
        raise AssertionError(f"missing result object: {resp!r}")
    if result.get("isError") is not expect_error:
        raise AssertionError(
            f"expected isError={expect_error}, got {result.get('isError')!r} in {result!r}"
        )
    content = result.get("content")
    if not isinstance(content, list) or not content:
        raise AssertionError(f"expected non-empty content list: {result!r}")
    first = content[0]
    if not isinstance(first, dict) or first.get("type") != "text" or not isinstance(first.get("text"), str):
        raise AssertionError(f"expected text content block: {first!r}")
    text = first["text"]
    if expect_error:
        if not text.strip():
            raise AssertionError("expected non-empty error message")
        return text
    try:
        return json.loads(text)
    except json.JSONDecodeError as exc:
        raise AssertionError(f"tool text was not valid JSON: {text!r}") from exc


def report(name: str, detail: str) -> None:
    print(f"PASS {name}: {detail}")


def run_session(proc: subprocess.Popen[str]) -> None:
    # 1. initialize
    send_json(
        proc,
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-11-25",
                "capabilities": {},
                "clientInfo": {"name": "mcp-smoke", "version": "1.0"},
            },
        },
    )
    init_resp = recv_json(proc, "initialize")
    assert init_resp.get("id") == 1, f"bad id: {init_resp}"
    init_res = init_resp.get("result", {})
    assert init_res.get("protocolVersion") == "2025-11-25", f"bad version: {init_res}"
    assert isinstance(init_res.get("capabilities", {}).get("tools"), dict), f"bad caps: {init_res}"
    server_info = init_res.get("serverInfo", {})
    assert server_info.get("name") == "amem-mcp", f"bad serverInfo: {server_info}"
    assert isinstance(server_info.get("version"), str) and server_info["version"], f"bad version: {server_info}"
    report("initialize", f"protocol={init_res['protocolVersion']} server={server_info['name']}@{server_info['version']}")

    # 2. notifications/initialized (no reply) + ping (verifies no spurious reply)
    send_json(proc, {"jsonrpc": "2.0", "method": "notifications/initialized"})
    send_json(proc, {"jsonrpc": "2.0", "id": "ping-1", "method": "ping"})
    ping_resp = recv_json(proc, "ping")
    assert ping_resp.get("id") == "ping-1", f"expected ping reply after notification: {ping_resp}"
    assert ping_resp.get("result") == {}, f"expected empty ping result: {ping_resp}"
    report("initialized+ping", "notifications/initialized silent; ping returned {}")

    # 3. tools/list
    send_json(proc, {"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
    list_resp = recv_json(proc, "tools/list")
    assert list_resp.get("id") == 2, f"bad id: {list_resp}"
    tools = list_resp.get("result", {}).get("tools")
    assert isinstance(tools, list) and len(tools) == 6, f"expected 6 tools: {list_resp}"
    names = {t.get("name") for t in tools if isinstance(t, dict)}
    assert names == EXPECTED_TOOLS, f"unexpected tool names: {names}"
    for tool in tools:
        assert isinstance(tool.get("description"), str) and tool["description"].strip(), f"empty description: {tool}"
        schema = tool.get("inputSchema")
        assert isinstance(schema, dict) and schema.get("type") == "object", f"bad inputSchema: {tool}"
    report("tools/list", f"6 tools with valid schemas ({', '.join(sorted(names))})")

    # 4. add 3 memories
    add_payloads = [
        (3, {"title": "SQLite WAL", "body": "WAL mode lets the app and MCP server share one file safely."}),
        (4, {"title": "Hebbian Learning", "body": "Memories opened in one session wire together automatically."}),
        (5, {"body": "# Spreading Activation\nPersonalised PageRank recalls linked notes."}),
    ]
    ids: list[int] = []
    for req_id, arguments in add_payloads:
        send_json(
            proc,
            {
                "jsonrpc": "2.0",
                "id": req_id,
                "method": "tools/call",
                "params": {"name": "memory_add", "arguments": arguments},
            },
        )
        data = parse_tool_result(recv_json(proc, f"memory_add#{req_id}"), req_id)
        mem_id = data.get("id")
        assert isinstance(mem_id, int), f"expected int id: {data}"
        ids.append(mem_id)
    assert len(set(ids)) == 3, f"duplicate memory ids: {ids}"
    id1, id2, id3 = ids
    report("memory_add", f"added 3 memories (ids={ids})")

    # 5. open two of them in the same session
    send_json(
        proc,
        {
            "jsonrpc": "2.0",
            "id": 6,
            "method": "tools/call",
            "params": {"name": "memory_open", "arguments": {"id": id1}},
        },
    )
    open1 = parse_tool_result(recv_json(proc, "memory_open#1"), 6)
    assert open1.get("memory", {}).get("id") == id1, f"bad open1 memory: {open1}"
    assert open1.get("memory", {}).get("uses") == 1, f"expected uses=1: {open1}"
    assert isinstance(open1.get("comes_to_mind"), list), f"bad open1 comes_to_mind: {open1}"

    send_json(
        proc,
        {
            "jsonrpc": "2.0",
            "id": 7,
            "method": "tools/call",
            "params": {"name": "memory_open", "arguments": {"id": id2}},
        },
    )
    open2 = parse_tool_result(recv_json(proc, "memory_open#2"), 7)
    assert open2.get("memory", {}).get("id") == id2, f"bad open2 memory: {open2}"
    assert open2.get("memory", {}).get("uses") == 1, f"expected uses=1: {open2}"
    ctm2 = open2.get("comes_to_mind", [])
    match1 = next((s for s in ctm2 if s.get("id") == id1), None)
    assert match1 is not None, f"expected id {id1} in comes_to_mind: {ctm2}"
    assert any(
        r.get("kind") == "used_together" for r in match1.get("reasons", [])
    ), f"expected used_together reason: {match1}"
    report("memory_open", f"opened {id1} then {id2}; {id1} surfaced with reason=used_together")

    # 6. search
    send_json(
        proc,
        {
            "jsonrpc": "2.0",
            "id": 8,
            "method": "tools/call",
            "params": {"name": "memory_search", "arguments": {"query": "SQLite WAL", "k": 5}},
        },
    )
    search_data = parse_tool_result(recv_json(proc, "memory_search"), 8)
    hits = search_data.get("hits", [])
    ctm_search = search_data.get("comes_to_mind", [])
    assert any(h.get("id") == id1 for h in hits), f"expected {id1} in hits: {hits}"
    assert all(s.get("id") != id1 for s in ctm_search), f"hit {id1} leaked into comes_to_mind: {ctm_search}"
    assert any(s.get("id") == id2 for s in ctm_search), f"expected {id2} in comes_to_mind: {ctm_search}"
    report("memory_search", f"hit id={id1}, comes_to_mind surfaced co-used id={id2}")

    # 6b. search with explicit mode=keyword
    send_json(
        proc,
        {
            "jsonrpc": "2.0",
            "id": "search-keyword",
            "method": "tools/call",
            "params": {
                "name": "memory_search",
                "arguments": {"query": "SQLite WAL", "k": 5, "mode": "keyword"},
            },
        },
    )
    search_kw = parse_tool_result(recv_json(proc, "memory_search#keyword"), "search-keyword")
    assert search_kw.get("mode") == "keyword", f"expected mode=keyword: {search_kw}"
    assert search_kw.get("hits") == hits, f"keyword mode hits diverged from default: {search_kw}"
    assert search_kw.get("comes_to_mind") == ctm_search, f"keyword mode comes_to_mind diverged: {search_kw}"
    report("memory_search_mode", f"mode=keyword accepted and matched default (hit id={id1})")

    # 7. open missing id -> tool isError=true
    send_json(
        proc,
        {
            "jsonrpc": "2.0",
            "id": 9,
            "method": "tools/call",
            "params": {"name": "memory_open", "arguments": {"id": 999999}},
        },
    )
    missing_msg = parse_tool_result(recv_json(proc, "memory_open#missing"), 9, expect_error=True)
    assert "999999" in missing_msg, f"expected id in error message: {missing_msg!r}"
    report("memory_open_missing", f"isError=true ({missing_msg})")

    # 8. link and unlink
    send_json(
        proc,
        {
            "jsonrpc": "2.0",
            "id": 10,
            "method": "tools/call",
            "params": {"name": "memory_link", "arguments": {"a": id1, "b": id3}},
        },
    )
    link_data = parse_tool_result(recv_json(proc, "memory_link"), 10)
    assert link_data == {"ok": True}, f"bad link result: {link_data}"

    send_json(
        proc,
        {
            "jsonrpc": "2.0",
            "id": 11,
            "method": "tools/call",
            "params": {"name": "memory_unlink", "arguments": {"a": id1, "b": id2}},
        },
    )
    unlink_data = parse_tool_result(recv_json(proc, "memory_unlink"), 11)
    assert unlink_data == {"ok": True}, f"bad unlink result: {unlink_data}"

    send_json(
        proc,
        {
            "jsonrpc": "2.0",
            "id": 12,
            "method": "tools/call",
            "params": {"name": "memory_open", "arguments": {"id": id1}},
        },
    )
    open_after = parse_tool_result(recv_json(proc, "memory_open#after_unlink"), 12)
    ctm_after = open_after.get("comes_to_mind", [])
    assert all(s.get("id") != id2 for s in ctm_after), f"unlinked {id2} still recalled: {ctm_after}"
    assert any(s.get("id") == id3 for s in ctm_after), f"linked {id3} missing from recall: {ctm_after}"
    report("memory_link+unlink", f"linked ({id1},{id3}) recalled; unlinked ({id1},{id2}) suppressed")

    # 9. unknown method -> -32601
    send_json(proc, {"jsonrpc": "2.0", "id": 13, "method": "no/such_method"})
    unk_resp = recv_json(proc, "unknown_method")
    assert unk_resp.get("id") == 13, f"bad id: {unk_resp}"
    assert unk_resp.get("error", {}).get("code") == -32601, f"expected -32601: {unk_resp}"
    report("unknown_method", "returned JSON-RPC error -32601 with matching id")

    # 10. garbage line -> -32700 with id null
    send_raw(proc, "not valid json {{{")
    garb_resp = recv_json(proc, "garbage_line")
    assert garb_resp.get("id") is None, f"expected id=null: {garb_resp}"
    assert garb_resp.get("error", {}).get("code") == -32700, f"expected -32700: {garb_resp}"
    report("garbage_line", "returned JSON-RPC parse error -32700 with id=null")


def main() -> int:
    binary = find_binary()
    tmpdir = Path(tempfile.mkdtemp(prefix="amem-mcp-smoke-"))
    db_path = tmpdir / "smoke.db"
    proc: subprocess.Popen[str] | None = None

    try:
        proc = subprocess.Popen(
            [str(binary), "--db", str(db_path)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            bufsize=1,
        )
        run_session(proc)

        assert proc.stdin is not None and proc.stdout is not None
        proc.stdin.close()
        extra_stdout = proc.stdout.read()
        rc = proc.wait(timeout=10)
        assert rc == 0, f"server exited with code {rc}"
        assert extra_stdout == "", f"unexpected trailing stdout: {extra_stdout!r}"
        report("shutdown", "clean EOF exit (code 0, no trailing stdout)")
        return 0
    except Exception as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        if proc is not None and proc.stderr is not None:
            try:
                if proc.poll() is None:
                    proc.terminate()
                    proc.wait(timeout=5)
                stderr_text = proc.stderr.read().strip()
                if stderr_text:
                    print(f"server stderr:\n{stderr_text}", file=sys.stderr)
            except Exception:
                pass
        return 1
    finally:
        if proc is not None:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=5)
            for stream in (proc.stdin, proc.stdout, proc.stderr):
                if stream is not None and not stream.closed:
                    stream.close()
        shutil.rmtree(tmpdir, ignore_errors=False)


if __name__ == "__main__":
    raise SystemExit(main())
