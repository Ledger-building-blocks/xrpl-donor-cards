// SPDX-License-Identifier: Apache-2.0
/* The on-disk store's own rules, one test each. An outside review (Dec 24, 2026) switched checks off one at a time, and
   this file's rules were the ones this add-on's tests didn't notice: the owner-only folder, the one-record-per-call
   limit, the no-removal rule, the record-name check, and the stale-lock timeout. "BLOCKED" is good. */
import { mkdtempSync, rmSync, chmodSync, writeFileSync, readdirSync, renameSync, symlinkSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withCards } from "../blocks/file-store.js";
import { registerCard, addGift } from "../blocks/donor-card.js";
const results = [], controls = [];
function attack(a, n, fn) { let v; try { v = fn() ? "GOT THROUGH" : "BLOCKED"; } catch (e) { v = "GOT THROUGH"; console.log("   crashed: " + e.message); } results.push(v); console.log(`${v === "BLOCKED" ? "✓ BLOCKED    " : "✗ GOT THROUGH"}  [${a}] ${n}`); }
function control(n, fn) { let ok = false; try { ok = !!fn(); } catch (e) { console.log("   why: " + e.message); } controls.push(ok); console.log(`${ok ? "✓ WORKS      " : "✗ BROKEN     "}  [honest] ${n}`); }
const root = mkdtempSync(join(tmpdir(), "card-store-rules-")); let n = 0;
const fresh = () => join(root, "s" + n++);
const refused = (fn, re) => { try { fn(); return false; } catch (e) { return re.test(e.message) || re.test(String(e.code)); } };
const add = (dir, id) => withCards(dir, reg => registerCard(reg, id, { address: "rDonor" + id, nftId: "N" + id }));
const HASH = k => k.toString(16).toUpperCase().padStart(64, "A");
try {
  attack("folder", "A relative path (it would land wherever the program happens to be running)", () => !refused(() => add("relative/store", "a"), /use an absolute path/));
  attack("folder", "A folder other users can read", () => { const d = fresh(); mkdirSync(d, { mode: 0o755 }); chmodSync(d, 0o755); return !refused(() => add(d, "a"), /expected an owner-only directory/); });
  attack("folder", "A folder the group can write to", () => { const d = fresh(); mkdirSync(d, { mode: 0o770 }); chmodSync(d, 0o770); return !refused(() => add(d, "a"), /expected an owner-only directory/); });
  attack("folder", "A file where the folder should be", () => { const d = fresh(); writeFileSync(d, "x", { mode: 0o600 }); return !refused(() => add(d, "a"), /expected an owner-only directory/); });
  attack("folder", "A link pointing at somebody else's folder", () => { const real = fresh(), link = fresh(); mkdirSync(real, { mode: 0o700 }); symlinkSync(real, link); return !refused(() => add(link, "a"), /expected an owner-only directory/); });
  attack("records", "A card filed under a number instead of text", () => { const d = fresh(); return !refused(() => withCards(d, reg => { reg.set(7, { gifts: [] }); }), /expected a nonempty string ID/); });
  attack("records", "A card filed under an empty name", () => { const d = fresh(); return !refused(() => withCards(d, reg => { reg.set("", { gifts: [] }); }), /expected a nonempty string ID/); });
  attack("records", "A card's file renamed on disk to stand in for another donor", () => { const d = fresh(); add(d, "a"); const f = readdirSync(d).find(x => x.startsWith("card-")); renameSync(join(d, f), join(d, "card-" + "0".repeat(64) + ".json"));
    return !refused(() => withCards(d, () => {}), /unexpected record name/); });
  attack("records", "An operation that finishes later (so the lock is gone before it writes)", () => { const d = fresh(); return !refused(() => withCards(d, async reg => { reg.set("a", { gifts: [] }); }), /use a synchronous operation/); });
  attack("records", "A donor's card deleted from the store", () => { const d = fresh(); add(d, "a"); return !(refused(() => withCards(d, reg => { reg.delete("a"); }), /cannot remove records/) && withCards(d, reg => reg.has("a"))); });
  attack("records", "The whole register cleared", () => { const d = fresh(); add(d, "a"); return !refused(() => withCards(d, reg => { reg.clear(); }), /cannot remove records/); });
  attack("records", "Two donors' cards changed in one call (half of it could be lost in a crash)", () => { const d = fresh(); add(d, "a"); add(d, "b");
    return !(refused(() => withCards(d, reg => { reg.get("a").totalUSD = 999; reg.get("b").totalUSD = 999; }), /change only one record per call/) && withCards(d, reg => reg.get("a").totalUSD === 0 && reg.get("b").totalUSD === 0)); });
  attack("records", "A change that was refused is written anyway", () => { const d = fresh(); add(d, "a"); try { withCards(d, reg => { reg.get("a").totalUSD = 5000; reg.set("b", { gifts: [] }); }); } catch (_) {} return withCards(d, reg => reg.get("a").totalUSD !== 0 || reg.has("b")); });
  attack("records", "After a restart, a gift already counted for one donor is counted for another", () => { const d = fresh(); add(d, "a"); add(d, "b"); withCards(d, reg => addGift(reg, "a", { usd: 300, atMs: Date.now() - 1000, method: "ledger", ref: HASH(1) }));
    return !refused(() => withCards(d, reg => addGift(reg, "b", { usd: 300, atMs: Date.now() - 1000, method: "ledger", ref: HASH(1) })), /already counted/); });
  attack("lock", "A lock left behind by a crashed program: the next call waits for ever, or barges through", () => { const d = fresh(); add(d, "a"); writeFileSync(join(d, ".card.lock"), "", { mode: 0o600 });
    const real = Date.now; let calls = 0; Date.now = () => real() + (calls++ ? 11000 : 0);   // the wait is 10 seconds; skip ahead instead of sleeping
    try { return !refused(() => withCards(d, reg => { reg.get("a").totalUSD = 1; }), /EEXIST/); } finally { Date.now = real; } });
  attack("lock", "A failed call leaves its lock behind and blocks the store", () => { const d = fresh(); add(d, "a"); try { withCards(d, () => { throw new Error("boom"); }); } catch (_) {} return readdirSync(d).some(f => f.endsWith(".lock")) || !withCards(d, reg => reg.has("a")); });
  control("A gift recorded before a restart is still there after it, with the time it was recorded", () => { const d = fresh(); add(d, "a"); withCards(d, reg => addGift(reg, "a", { usd: 300, atMs: Date.now() - 1000, method: "card", ref: "ch_1" }));
    return withCards(d, reg => { const g = reg.get("a").gifts[0]; return reg.get("a").totalUSD === 300 && g.ref === "ch_1" && Number.isFinite(g.recordedMs); }); });
  attack("crash", "A half-finished update left behind by a crash: every later change to that record fails with a bare system error that names nothing", () => { const d = fresh(); add(d, "A");
    const f = readdirSync(d).find(x => x.startsWith("card-") && x.endsWith(".json")); writeFileSync(join(d, f + ".pending"), "{}", { mode: 0o600 });
    return !refused(() => withCards(d, reg => { reg.get("A").nftId = "N2"; }), /unfinished update of this record was left behind by a crash: card-[0-9a-f]+\.json\.pending/); });
} finally { rmSync(root, { recursive: true, force: true }); }
const t = results.filter(v => v !== "BLOCKED").length, b = controls.filter(x => !x).length;
console.log(`\n${results.length} store-rule attacks: ${results.length - t} blocked, ${t} got through · ${controls.length} honest checks: ${controls.length - b} work`);
process.exit(t || b ? 1 : 0);
