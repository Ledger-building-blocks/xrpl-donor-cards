/* Round 45: vote buying. Real incident copied: LobbyFi (2025) ran an open market buying DAO votes; bribe platforms
   pay voters on-chain. Here, long-time donors sell their vote: they hand control of their card wallet to a buyer
   (a regular key or a signer list), or the buyer pays them on the ledger around the vote. The donors' cards are old,
   so the "many new cards" alarm can't see it. "BLOCKED" (flagged for review) is good. */
import * as xrpl from "xrpl";
import * as card from "../blocks/donor-card.js";
const results = [], controls = [];
async function attack(a, n, fn) { let v; try { v = (await fn()) ? "GOT THROUGH" : "BLOCKED"; } catch (e) { v = "BLOCKED"; if (process.env.WHY) console.log("   why: " + e.message); } results.push(v); console.log(`${v === "BLOCKED" ? "✓ BLOCKED    " : "✗ GOT THROUGH"}  [${a}] ${n}`); }
async function control(n, fn) { let ok = false; try { ok = !!(await fn()); } catch (e) { console.log("   why: " + e.message); } controls.push(ok); console.log(`${ok ? "✓ WORKS      " : "✗ BROKEN     "}  [honest] ${n}`); }
const W = () => xrpl.Wallet.generate().address, RE = 946684800, voteAt = Date.now() - 2 * 86400e3, issuer = W();
/* fake ledger: per-wallet settings and payment history */
function ledger(accts) { return { async request(q) {
  const a = accts[q.account] || {};
  if (q.command === "account_info") return { result: { account_data: { Account: q.account, Flags: a.flags || 0, ...(a.regularKey ? { RegularKey: a.regularKey } : {}) } } };
  if (q.command === "account_objects") return { result: { account_objects: a.signers ? [{ LedgerEntryType: "SignerList", SignerEntries: a.signers.map(s => ({ SignerEntry: { Account: s, SignerWeight: 1 } })), SignerQuorum: 1 }] : [] } };
  if (q.command === "account_tx") return { result: { transactions: (a.incoming || []).map((p, i) => ({ tx_json: { TransactionType: "Payment", Account: p.from, Destination: q.account, DeliverMax: String(p.drops || 5e6), date: Math.floor(p.atMs / 1000) - RE }, meta: { TransactionResult: "tesSUCCESS", delivered_amount: String(p.drops || 5e6) }, hash: "T" + i + q.account.slice(1, 6) })) } };
  throw new Error("unexpected " + q.command); } }; }
const voters = n => Array.from({ length: n }, (_, i) => ({ donorId: "d" + i, address: W(), choice: i % 2 ? "Org A" : "Org B" }));
const flagged = async (votes, accts, extra = {}) => (await card.flagVoteSelling(ledger(accts), votes, { voteAtMs: voteAt, ignore: [issuer], ...extra })).length > 0;

await attack("vote buying", "25 old donors set the SAME regular key (the buyer's) on their card wallets; buyer votes Org B for all", async () => {
  const v = voters(25).map(x => ({ ...x, choice: "Org B" })), buyer = W(), accts = {}; for (const x of v) accts[x.address] = { regularKey: buyer };
  return !(await flagged(v, accts));
});
await attack("vote buying", "Buyer adds itself as the only signer (signer list) on 25 donors' wallets", async () => {
  const v = voters(25), buyer = W(), accts = {}; for (const x of v) accts[x.address] = { signers: [buyer] };
  return !(await flagged(v, accts));
});
await attack("vote buying", "Bribes on the ledger: one account pays 30 voters 5 XRP each the day after the vote", async () => {
  const v = voters(30), briber = W(), accts = {}; for (const x of v) accts[x.address] = { incoming: [{ from: briber, atMs: voteAt + 86400e3 }] };
  return !(await flagged(v, accts));
});
await attack("vote buying", "Bribes split across 10 paying accounts (3 voters each) that were all funded by one account", async () => {
  const v = voters(30), boss = W(), payers = Array.from({ length: 10 }, W), accts = {};
  v.forEach((x, i) => accts[x.address] = { incoming: [{ from: payers[i % 10], atMs: voteAt + 3600e3 * i }] });
  for (const p of payers) accts[p] = { incoming: [{ from: boss, atMs: voteAt - 5 * 86400e3, drops: 500e6 }] };
  return !(await flagged(v, accts, { traceFunders: true }));
});
await attack("vote buying", "Buyer sets 3 different regular keys, each on 8 wallets, to stay under a 'same key' alarm", async () => {
  const v = voters(24), keys = [W(), W(), W()], accts = {}; v.forEach((x, i) => accts[x.address] = { regularKey: keys[i % 3] });
  return !(await flagged(v, accts));
});

await control("Normal vote: 40 voters, a few use their own regular keys, a few got paid by an exchange; nobody flagged", async () => {
  const v = voters(40), ex = W(), accts = {}; v.forEach((x, i) => accts[x.address] = { regularKey: i % 10 === 0 ? W() : undefined, incoming: i % 7 === 0 ? [{ from: ex, atMs: voteAt }] : [] });
  return !(await flagged(v, accts, { exchanges: [ex] }));
});
await control("The organization's own receipts (from the card issuer) to many voters are not a bribe", async () => {
  const v = voters(30), accts = {}; for (const x of v) accts[x.address] = { incoming: [{ from: issuer, atMs: voteAt + 1000, drops: 1 }] };
  return !(await flagged(v, accts));
});
const t = results.filter(v => v !== "BLOCKED").length, b = controls.filter(x => !x).length;
console.log(`\n${results.length} round-45 attacks: ${results.length - t} blocked, ${t} got through · ${controls.length} honest checks: ${controls.length - b} work`);
if (t || b) process.exitCode = 1;
