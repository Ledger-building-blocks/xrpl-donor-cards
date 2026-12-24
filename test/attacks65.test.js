/* Round 65: donor cards, money that counts toward a vote. Real incidents copied:
   - Beanstalk (Apr 2022) and Build Finance DAO (Feb 2022): voting power acquired AFTER a vote was announced, used,
     then pulled back. Here: a gift made after the snapshot, or a refund hidden behind an imported total.
   - Double counting by reference tricks (duplicate-invoice fraud: "INV-100" and "INV-100 " paid twice).
   - A count run "in the future" so card gifts look cleared. "BLOCKED" is good. */
import * as card from "../blocks/donor-card.js";
const results = [], controls = [];
async function attack(a, n, fn) { let v; try { v = (await fn()) ? "GOT THROUGH" : "BLOCKED"; } catch (e) { v = "BLOCKED"; if (process.env.WHY) console.log("   why: " + e.message); } results.push(v); console.log(`${v === "BLOCKED" ? "✓ BLOCKED    " : "✗ GOT THROUGH"}  [${a}] ${n}`); }
async function control(n, fn) { let ok = false; try { ok = !!(await fn()); } catch (e) { console.log("   why: " + e.message); } controls.push(ok); console.log(`${ok ? "✓ WORKS      " : "✗ BROKEN     "}  [honest] ${n}`); }
const DAY = 86400e3, now = Date.now(), HASH = "A1B2C3D4E5F60718293A4B5C6D7E8F90A1B2C3D4E5F60718293A4B5C6D7E8F90";
const fresh = (id = "p1", extra = {}) => { const reg = card.createCardRegistry(); card.registerCard(reg, id, { address: "rA", nftId: "N", ...extra }); return reg; };
const tally = (reg, opts = {}) => card.tallyVotes([{ donorId: "p1", address: "rA", choice: "A" }], new Set(["p1"]), reg, { snapshotMs: Date.now() - 1,  ballot: ["A", "B"], snapshotMs: now - DAY, ...opts }).counted;

await attack("double count", "Same ledger gift added twice: once as its hash, once with an invisible character on the end", async () => {
  const reg = fresh(); card.addGift(reg, "p1", { usd: 150, atMs: now - 9 * DAY, method: "ledger", ref: HASH });
  card.addGift(reg, "p1", { usd: 150, atMs: now - 9 * DAY, method: "ledger", ref: HASH + "​" }); return true; });
await attack("double count", "Same ledger gift added twice: once as its hash, once as '0x' + hash", async () => {
  const reg = fresh(); card.addGift(reg, "p1", { usd: 150, atMs: now - 9 * DAY, method: "ledger", ref: HASH });
  card.addGift(reg, "p1", { usd: 150, atMs: now - 9 * DAY, method: "ledger", ref: "0x" + HASH }); return true; });
await attack("double count", "Same card charge added twice, the second time with a zero-width space in the middle", async () => {
  const reg = fresh(); card.addGift(reg, "p1", { usd: 150, atMs: now - 200 * DAY, method: "card", ref: "ch_3PqR8sT" });
  card.addGift(reg, "p1", { usd: 150, atMs: now - 200 * DAY, method: "card", ref: "ch_3Pq​R8sT" }); return true; });
await attack("hidden refund", "Card imported with a $1,000 lump total; a $300 gift clears, gets refunded, and still counts toward the vote", async () => {
  const reg = fresh("p1", { totalUSD: 1000 }); card.addGift(reg, "p1", { usd: 300, atMs: now - 200 * DAY, method: "card", ref: "ch_lump1" });
  card.applyChargeback(reg, "p1", 300); return tally(reg) > 0; });
await attack("power after the snapshot", "Donor below the minimum at the snapshot adds a $300 ledger gift during the vote, and votes", async () => {
  const reg = fresh(); card.addGift(reg, "p1", { usd: 20, atMs: now - 30 * DAY, method: "ledger", ref: HASH });
  card.addGift(reg, "p1", { usd: 300, atMs: now - 3600e3, method: "ledger", ref: HASH.replace("A1", "B1") }); return tally(reg) > 0; });
await attack("power after the snapshot", "Count run without saying when the snapshot was (so nothing can be checked against it)", async () => {
  const reg = fresh(); card.addGift(reg, "p1", { usd: 300, atMs: now - 3600e3, method: "ledger", ref: HASH });
  return card.tallyVotes([{ donorId: "p1", address: "rA", choice: "A" }], new Set(["p1"]), reg, { ballot: ["A"] }).counted > 0; });
await attack("clock", "Count run with a clock set 130 days ahead, so last week's card gift looks cleared", async () => {
  const reg = fresh(); card.addGift(reg, "p1", { usd: 300, atMs: now - 7 * DAY, method: "card", ref: "ch_new1" });
  return tally(reg, { nowMs: now + 130 * DAY, snapshotMs: now }) > 0; });

await control("Ledger gift before the snapshot counts; vote counted", () => { const reg = fresh(); card.addGift(reg, "p1", { usd: 300, atMs: now - 9 * DAY, method: "ledger", ref: HASH.toLowerCase() }); return tally(reg) === 1; });
await control("Card gift from 200 days ago (cleared, before the snapshot) counts", () => { const reg = fresh(); card.addGift(reg, "p1", { usd: 300, atMs: now - 200 * DAY, method: "card", ref: "ch_old1" }, { dateVerified: card.CHARGE_DATE_VERIFIED }); return tally(reg) === 1; });
await control("Two different card charges with ids that differ only in case are both kept", () => { const reg = fresh();
  card.addGift(reg, "p1", { usd: 150, atMs: now - 200 * DAY, method: "card", ref: "ch_aB1" }, { dateVerified: card.CHARGE_DATE_VERIFIED }); card.addGift(reg, "p1", { usd: 150, atMs: now - 200 * DAY, method: "card", ref: "ch_Ab1" }, { dateVerified: card.CHARGE_DATE_VERIFIED }); return tally(reg) === 1; });
const t = results.filter(v => v !== "BLOCKED").length, b = controls.filter(x => !x).length;
console.log(`\n${results.length} round-65 attacks: ${results.length - t} blocked, ${t} got through · ${controls.length} honest checks: ${controls.length - b} work`);
if (t || b) process.exitCode = 1;
