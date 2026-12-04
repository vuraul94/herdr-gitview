// The list's selection rules (filelist.js): which row stays selected when
// a new status comes, and J/K's next file.
import "./stub.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
const { FileList } = await import("../mods/gitview/filelist.js");

const f = (path) => ({ path, kind: "modified", letter: "M", add: 1, del: 1, rev: `rev-${path}` });
const status = (changes, staged = []) => ({
  sections: [
    ...(staged.length ? [{ id: "staged", title: "Staged", cached: true, files: staged.map(f) }] : []),
    { id: "changes", title: "Changes", files: changes.map(f) },
  ],
});
const WHERE = { root: "/r", on: null, base: null };
const list = (st, tree = false) => {
  const l = new FileList(st, WHERE);
  l.rebuild(tree);
  return l;
};
const sel = (l) => l.row()?.key ?? null;

test("a file just staged stays selected, in its new section (the pane follows it)", () => {
  const l = list(status(["a.rs", "b.rs"]));
  l.select(l.find("b.rs"));
  l.update(status(["a.rs"], ["b.rs"]), WHERE);
  assert.equal(sel(l), "staged:b.rs");
});

test("a file that went (discarded): the file now where it was, else the last one", () => {
  const l = list(status(["a.rs", "b.rs", "c.rs"]));
  l.select(l.find("b.rs"));
  l.update(status(["a.rs", "c.rs"]), WHERE);
  assert.equal(sel(l), "changes:c.rs");
  l.update(status(["a.rs"]), WHERE);
  assert.equal(sel(l), "changes:a.rs");
  l.update(status([]), WHERE);
  assert.equal(sel(l), null);
});

test("a partly staged file: each section's row is its own (findFile by section)", () => {
  const l = list(status(["a.rs"], ["a.rs"]));
  assert.equal(l.findFile("a.rs", "changes").key, "changes:a.rs");
  assert.equal(l.findFile("a.rs", "staged").key, "staged:a.rs");
});

test("J on the last file is null (the pane says \"last file\"), K on the first too", () => {
  const l = list(status(["a.rs", "b.rs"]));
  const view = (p) => l.viewFor(l.find(p));
  assert.equal(l.stepFile(view("a.rs"), 1).key, "changes:b.rs");
  assert.equal(l.stepFile(view("b.rs"), 1), null);
  assert.equal(l.stepFile(view("a.rs"), -1), null);
});

test("J goes on across sections, in the order the list shows", () => {
  const l = list(status(["c.rs"], ["a.rs"]));
  assert.equal(l.stepFile(l.viewFor(l.find("in:staged:a.rs")), 1).key, "changes:c.rs");
});

test("J into a folded folder (tree mode) unfolds it and selects the file", () => {
  const l = list(status(["src/x.rs", "src/y.rs", "z.rs"]), true);
  l.toggleFold(l.find("src/"));
  assert.equal(l.rows.some((r) => r.key === "changes:src/x.rs"), false);
  const first = l.stepFile({ path: "z.rs", section: "changes" }, -1);
  assert.equal(first.key, "changes:src/y.rs");
  assert.ok(l.rows.includes(first));
});

// The header's "+A −D" (v1's rule: one entry per section, binary adds nothing).
test("line totals count a file in both sections twice and skip binary files", async () => {
  const { lineTotals } = await import("../mods/gitview/model.js");
  const sections = [
    { id: "staged", files: [{ path: "a.rs", add: 3, del: 1 }, { path: "logo.png", add: null, del: null }] },
    { id: "changes", files: [{ path: "a.rs", add: 2, del: 0 }, { path: "b.rs", add: 0, del: 4 }] },
  ];
  assert.deepEqual(lineTotals(sections), { add: 5, del: 5 });
  assert.deepEqual(lineTotals([{ id: "changes", files: [{ path: "x.bin" }] }]), { add: 0, del: 0 });
  assert.deepEqual(lineTotals(undefined), { add: 0, del: 0 });
});

import { viewTarget, viewOf, entryOf } from "../mods/gitview/model.js";

test("a file of a list of several repos is diffed and opened through its own repo", () => {
  const file = { path: "apps/web/src/a.js", orig: null, kind: "modified", letter: "M", repo: "apps/web" };
  const entry = entryOf({ file, section: { id: "changes", cached: false } });
  const view = viewOf(entry, { root: "/work", on: null, multi: true });
  assert.equal(view.path, "apps/web/src/a.js"); // as the list names it
  assert.equal(view.multi, true);
  assert.deepEqual(viewTarget(view), { root: "/work/apps/web", path: "src/a.js", orig: null });
  const one = viewOf(entryOf({ file: { path: "a.js", kind: "modified" }, section: { id: "changes" } }), { root: "/r" });
  assert.deepEqual(viewTarget(one), { root: "/r", path: "a.js", orig: null });
});

import { listRows } from "../mods/gitview/model.js";

test("a list of several repos shows each repo as a folder row that folds", () => {
  const file = (repo, rest) => ({ path: `${repo}/${rest}`, repo, kind: "modified", letter: "M" });
  const status = {
    multi: true,
    repos: [{ path: "api", branch: "main" }, { path: "web", branch: "dev" }],
    sections: [{ id: "changes", title: "Changes", files: [file("web", "x.js"), file("api", "src/a.rs"), file("api", "b.rs")] }],
  };
  const flat = listRows(status).map((r) => `${r.kind}:${r.depth ?? ""}:${r.path ?? r.file?.path ?? ""}`);
  assert.deepEqual(flat, ["header::", "dir:0:api/", "file:1:api/b.rs", "file:1:api/src/a.rs", "dir:0:web/", "file:1:web/x.js"]);
  const tree = listRows(status, { tree: true }).map((r) => `${r.kind}:${r.depth ?? ""}:${r.path ?? r.file?.path ?? ""}`);
  assert.deepEqual(tree, ["header::", "dir:0:api/", "dir:1:api/src/", "file:2:api/src/a.rs", "file:1:api/b.rs", "dir:0:web/", "file:1:web/x.js"]);
  const [, api] = listRows(status);
  assert.equal(api.branch, "main");
  const folded = listRows(status, { collapsed: new Set(["d:changes:api/"]) }).filter((r) => r.kind !== "header");
  assert.deepEqual(folded.map((r) => r.path ?? r.file.path), ["api/", "web/", "web/x.js"]);
});
