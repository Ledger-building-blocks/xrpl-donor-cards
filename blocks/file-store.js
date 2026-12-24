// SPDX-License-Identifier: Apache-2.0
import * as fs from "node:fs";
import { join, isAbsolute } from "node:path";
import { createHash } from "node:crypto";

function directory(dir) {
  if (!isAbsolute(dir)) throw new Error("use an absolute path under a trusted parent");
  try { fs.mkdirSync(dir, { mode: 0o700 }); }
  catch (e) { if (e.code !== "EEXIST") throw e; }
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077))
    throw new Error("expected an owner-only directory");
  return dir;
}

function filename(dir, kind, id) {
  if (typeof id !== "string" || !id) throw new Error("expected a nonempty string ID");
  return join(dir, kind + "-" + createHash("sha256").update(JSON.stringify(id)).digest("hex") + ".json");
}

function syncDirectory(dir) {
  const fd = fs.openSync(dir, "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

// Serialize local operations, including the duplicate check and any nested mutations.
// Leave a stale lock for manual reconciliation if a process dies during a write.
function transact(dir, kind, operation) {
  const lock = join(directory(dir), "." + kind + ".lock");
  const deadline = Date.now() + 10000;
  const delay = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    try { fs.closeSync(fs.openSync(lock, "wx", 0o600)); break; }
    catch (e) {
      if (e.code !== "EEXIST" || Date.now() >= deadline) throw e;
      Atomics.wait(delay, 0, 0, 10);
    }
  }
  try {
    const records = new Map(), before = new Map();
    for (const name of fs.readdirSync(dir).sort()) {
      if (!name.startsWith(kind + "-") || !name.endsWith(".json")) continue;
      const path = join(dir, name);
      const text = fs.readFileSync(path, "utf8");
      const [id, value] = JSON.parse(text);
      if (filename(dir, kind, id) !== path) throw new Error("unexpected record name");
      records.set(id, value);
      before.set(id, text);
    }
    const result = operation(records);
    if (result?.then) throw new Error("use a synchronous operation");
    for (const id of before.keys()) if (!records.has(id)) throw new Error("cannot remove records");
    const changes = [];
    for (const [id, value] of records) {
      const text = JSON.stringify([id, value]);
      if (before.get(id) !== text) changes.push({ id, text });
    }
    if (changes.length > 1) throw new Error("change only one record per call");
    for (const { id, text } of changes) {
      const target = filename(dir, kind, id);
      const path = before.has(id) ? target + ".pending" : target;
      let fd;
      try { fd = fs.openSync(path, "wx", 0o600); }
      catch (error) {
        // outside review (Dec 24): after a crash mid-update, every later update of that record failed with a bare
        // "EEXIST" and no hint of which file to look at
        if (error?.code === "EEXIST" && path !== target) throw new Error(`an unfinished update of this record was left behind by a crash: ${path.slice(dir.length + 1)}. Compare it with the record, then remove it (README: after a crash)`);
        throw error;
      }
      try { fs.writeFileSync(fd, text); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); }
      if (path !== target) fs.renameSync(path, target);
      syncDirectory(dir);
    }
    return result;
  } finally { fs.unlinkSync(lock); }
}

import { restoreGiftRefs } from "./donor-card.js";

export function withCards(dir, operation) {
  return transact(dir, "card", cards => {
    restoreGiftRefs(cards);
    return operation(cards);
  });
}
