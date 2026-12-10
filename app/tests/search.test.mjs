import test from "node:test";
import assert from "node:assert/strict";
import { mockInvoke } from "../src/mock.ts";

test("mock search_modes reports keyword, meaning, and hybrid", async () => {
  const modes = await mockInvoke("search_modes");
  assert.deepEqual(modes, ["keyword", "meaning", "hybrid"]);
});

test("mock search supports keyword, meaning, hybrid and rejects unknown mode", async () => {
  const kw = await mockInvoke("search", { query: "Hebbian", k: 5, mode: "keyword" });
  const meaning = await mockInvoke("search", { query: "HEBBIAN co activation", k: 5, mode: "meaning" });
  const hybrid = await mockInvoke("search", { query: "Hebbian dwell", k: 5, mode: "hybrid" });
  const defaulted = await mockInvoke("search", { query: "Hebbian", k: 5 });

  assert.ok(kw.length > 0);
  assert.deepEqual(defaulted, kw);
  assert.ok(meaning.some((h) => h.title === "Hebbian co-activation"));
  assert.ok(hybrid.some((h) => h.title === "Hebbian co-activation"));

  await assert.rejects(
    () => mockInvoke("search", { query: "Hebbian", k: 5, mode: "bogus" }),
    /unknown search mode/i,
  );
});
