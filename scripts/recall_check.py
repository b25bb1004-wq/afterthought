#!/usr/bin/env python3
"""Recall check CLI: query amem-mcp over stdio and print side-by-side results."""

from __future__ import annotations

import argparse
import json
import sys
import subprocess
from pathlib import Path
from typing import Any


def configure_stdout_stderr() -> None:
    """Reconfigure stdout/stderr for UTF-8 on Windows so Unicode titles never fail to print."""
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")


def send_json(proc: subprocess.Popen[str], payload: dict[str, Any]) -> None:
    """Send a single-line compact JSON-RPC message to the server."""
    assert proc.stdin is not None
    proc.stdin.write(json.dumps(payload, separators=(",", ":")) + "\n")
    proc.stdin.flush()


def recv_json(proc: subprocess.Popen[str]) -> dict[str, Any]:
    """Read one line from stdout and parse as JSON-RPC 2.0 response."""
    assert proc.stdout is not None
    raw = proc.stdout.readline()
    if not raw:
        raise RuntimeError("unexpected EOF from server")
    try:
        msg = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise RuntimeError("invalid JSON from server") from exc
    if not isinstance(msg, dict) or msg.get("jsonrpc") != "2.0":
        raise RuntimeError("invalid JSON-RPC envelope")
    return msg


def terminate_server(proc: subprocess.Popen[str] | None) -> None:
    """Cleanly terminate the server process and close streams."""
    if proc is None:
        return
    try:
        if proc.stdin is not None and not proc.stdin.closed:
            try:
                proc.stdin.close()
            except OSError:
                pass
    finally:
        # Wait briefly for clean EOF exit after closing stdin
        try:
            proc.wait(timeout=2)
        except subprocess.TimeoutExpired:
            try:
                proc.terminate()
            except OSError:
                pass
            else:
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    try:
                        proc.kill()
                    except OSError:
                        pass
                    else:
                        try:
                            proc.wait(timeout=5)
                        except subprocess.TimeoutExpired:
                            pass
        for stream in (proc.stdout, proc.stderr):
            if stream is not None and not stream.closed:
                try:
                    stream.close()
                except OSError:
                    pass


def main() -> int:
    configure_stdout_stderr()

    parser = argparse.ArgumentParser(description="Query amem-mcp and print recall results.")
    parser.add_argument("--exe", required=True, help="Path to amem-mcp executable")
    parser.add_argument("--db", required=True, help="Path to SQLite database file")
    parser.add_argument("--queries", required=True, help="Path to UTF-8 text file with one question per line")
    parser.add_argument("--k", type=int, default=5, help="Number of hits to request (default: 5)")
    parser.add_argument("--mode", choices=["keyword", "meaning", "hybrid"], default=None, help="Search mode")
    parser.add_argument("--json", dest="json_out", help="Optional output file for structured JSON results")
    args = parser.parse_args()

    if args.k < 1:
        print("error: --k must be >= 1", file=sys.stderr)
        return 1

    # Read queries
    queries_path = Path(args.queries)
    try:
        queries_text = queries_path.read_text(encoding="utf-8")
    except OSError as exc:
        print(f"error: cannot read queries file: {exc}", file=sys.stderr)
        return 1
    queries = [line.strip() for line in queries_text.splitlines() if line.strip()]

    if not queries:
        print("error: no non-empty queries found", file=sys.stderr)
        return 1

    proc: subprocess.Popen[str] | None = None
    results_for_json: list[dict[str, Any]] = []

    try:
        proc = subprocess.Popen(
            [args.exe, "--db", args.db],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            bufsize=1,
        )

        # 1. initialize (id 1)
        send_json(proc, {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-11-25",
                "capabilities": {},
                "clientInfo": {"name": "recall-check", "version": "1.0"},
            },
        })
        init_resp = recv_json(proc)
        if init_resp.get("id") != 1 or "error" in init_resp or not isinstance(init_resp.get("result"), dict):
            print("error: initialize handshake failed", file=sys.stderr)
            return 1

        # 2. notifications/initialized (no reply)
        send_json(proc, {"jsonrpc": "2.0", "method": "notifications/initialized"})

        # 3. tools/list (id 2) if --mode given
        if args.mode is not None:
            send_json(proc, {"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
            list_resp = recv_json(proc)
            if list_resp.get("id") != 2 or "error" in list_resp:
                print("error: tools/list failed", file=sys.stderr)
                return 1
            result = list_resp.get("result")
            if not isinstance(result, dict):
                print("error: tools/list result not a dict", file=sys.stderr)
                return 1
            tools = result.get("tools", [])
            if not isinstance(tools, list):
                print("error: tools list not a list", file=sys.stderr)
                return 1
            memory_search_tool = next((t for t in tools if isinstance(t, dict) and t.get("name") == "memory_search"), None)
            if memory_search_tool is None:
                print("Server does not support --mode.", file=sys.stderr)
                return 2
            input_schema = memory_search_tool.get("inputSchema")
            if not isinstance(input_schema, dict):
                print("Server does not support --mode.", file=sys.stderr)
                return 2
            props = input_schema.get("properties")
            if not isinstance(props, dict):
                print("Server does not support --mode.", file=sys.stderr)
                return 2
            if "mode" not in props:
                print("Server does not support --mode.", file=sys.stderr)
                return 2
            mode_prop = props["mode"]
            enum_vals = mode_prop.get("enum") if isinstance(mode_prop, dict) else None
            if enum_vals is not None and (not isinstance(enum_vals, list) or args.mode not in enum_vals):
                print("Server does not support --mode.", file=sys.stderr)
                return 2

        # 4. Per query: tools/call (incrementing ids starting at 3)
        req_id = 3
        for query in queries:
            call_args: dict[str, Any] = {"query": query, "k": args.k}
            if args.mode is not None:
                call_args["mode"] = args.mode

            send_json(proc, {
                "jsonrpc": "2.0",
                "id": req_id,
                "method": "tools/call",
                "params": {"name": "memory_search", "arguments": call_args},
            })
            resp = recv_json(proc)

            resp_id = resp.get("id")
            if not isinstance(resp_id, (int, str, type(None))) or resp_id != req_id:
                print("error: response id mismatch", file=sys.stderr)
                return 1

            if "error" in resp:
                if args.mode is not None:
                    print("Server does not support --mode.", file=sys.stderr)
                    return 2
                else:
                    print("error: memory_search failed", file=sys.stderr)
                    return 1

            result = resp.get("result")
            if not isinstance(result, dict):
                print("error: unexpected response format", file=sys.stderr)
                return 1
            if result.get("isError"):
                if args.mode is not None:
                    print("Server does not support --mode.", file=sys.stderr)
                    return 2
                else:
                    print("error: memory_search failed", file=sys.stderr)
                    return 1
            content = result.get("content")
            if not isinstance(content, list) or not content:
                print("error: unexpected response format", file=sys.stderr)
                return 1
            first_content = content[0]
            if not isinstance(first_content, dict) or first_content.get("type") != "text":
                print("error: unexpected response format", file=sys.stderr)
                return 1
            text = first_content.get("text")
            if not isinstance(text, str):
                print("error: tool result text not a string", file=sys.stderr)
                return 1

            try:
                data = json.loads(text)
            except json.JSONDecodeError:
                print("error: tool result text not valid JSON", file=sys.stderr)
                return 1
            if not isinstance(data, dict):
                print("error: tool result JSON is not an object", file=sys.stderr)
                return 1

            hits = data.get("hits")
            if not isinstance(hits, list):
                hits = []
            comes_to_mind = data.get("comes_to_mind")
            if not isinstance(comes_to_mind, list):
                comes_to_mind = []

            # Print to stdout
            print(query)
            if hits:
                for i, hit in enumerate(hits, 1):
                    if not isinstance(hit, dict):
                        continue
                    title = hit.get("title", "")
                    mem_id = hit.get("id", "")
                    print(f"  {i}. {title} (id {mem_id})")
            else:
                print("  (no hits)")

            ctm_titles = []
            for c in comes_to_mind:
                if isinstance(c, dict):
                    title = c.get("title")
                    if title:
                        ctm_titles.append(title)
            if ctm_titles:
                print(f"  comes to mind: {', '.join(ctm_titles)}")
            else:
                print("  comes to mind: (none)")

            # Collect for JSON output
            hit_titles = []
            for h in hits:
                if isinstance(h, dict):
                    title = h.get("title")
                    if title:
                        hit_titles.append(title)
            results_for_json.append({
                "query": query,
                "mode": args.mode,
                "hits": hit_titles,
                "comes_to_mind": ctm_titles,
            })
            req_id += 1

        # Write JSON output if requested
        if args.json_out:
            try:
                Path(args.json_out).write_text(
                    json.dumps(results_for_json, indent=2, ensure_ascii=False) + "\n",
                    encoding="utf-8",
                )
            except OSError as exc:
                print(f"error: cannot write JSON output: {exc}", file=sys.stderr)
                return 1

        return 0

    except Exception as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    finally:
        terminate_server(proc)


if __name__ == "__main__":
    raise SystemExit(main())
