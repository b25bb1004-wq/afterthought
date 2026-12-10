# Fix Round 2 (Final): `scripts/recall_check.py`

## Rules (strict)
- Write every path with forward slashes (your terminal is bash; repo root is the current working directory).
- Edit ONLY `scripts/recall_check.py`. Do NOT create or edit any other file.
- Do NOT run git or commit. Do NOT build Rust or run Cargo.
- Standard-library Python 3 ONLY. No network calls, no personal paths or data.
- Keep the trailing newline at EOF.
- Finish with a plain report of AT MOST 6 lines total (including blank lines).

## Defects to fix (exact, 3 pinpoint edits)

1. **False rejection when `mode` schema omits `enum` (lines 177-180)**:
   - Defect: `if not isinstance(enum_vals, list) or args.mode not in enum_vals:` exits 2 whenever `properties["mode"]` does not include an `"enum"` field (because `enum_vals` is `None`). A server that declares `"mode": {"type": "string"}` without `"enum"` should be allowed to proceed to `tools/call`.
   - Fix: Only reject when `"enum"` is present:
     ```python
     if enum_vals is not None and (not isinstance(enum_vals, list) or args.mode not in enum_vals):
         print("Server does not support --mode.", file=sys.stderr)
         return 2
     ```

2. **`result` checked as `dict` after `.get("isError")` (lines 202-213)**:
   - Defect: Line 202 calls `resp.get("result", {}).get("isError")` BEFORE line 211 checks `isinstance(result, dict)`. If `"result"` is `null` or not a dict, line 202 raises `AttributeError`.
   - Fix: Handle `"error" in resp` first, then extract `result = resp.get("result")` and verify `isinstance(result, dict)`, and THEN check `if result.get("isError"):` (exiting 2 with `"Server does not support --mode."` when `args.mode is not None`, else exiting 1).

3. **Missing `isinstance(data, dict)` check after `json.loads(text)` (lines 228-233)**:
   - Defect: If tool result text is valid JSON but not an object (e.g. a list or number), `data.get("hits")` on line 233 raises `AttributeError`.
   - Fix: Immediately after `data = json.loads(text)`, check `if not isinstance(data, dict):` and print `"error: tool result JSON is not an object"` to stderr and return 1.

## Verification you may do
Run `python -m py_compile scripts/recall_check.py` only. Do not touch any other files.
