/* Round 54: donation receipts. Real patterns copied:
   - Card testing: bots push thousands of tiny donations through nonprofit donation pages to see which stolen cards
     work; chargebacks follow. Here each test charge would mint a receipt NFT (fees and reserves paid by the issuer).
   - Inflated donation receipts (a long-running tax-fraud pattern): a receipt showing far more than was given, or two
     receipts for one gift. The receipt is what a donor shows for a tax deduction. "BLOCKED" is good. */
import * as xrpl from "xrpl";
import * as card from "../blocks/donor-card.js";
const results = [], controls = [];
async function attack(a, n, fn) { let v; try { v = (await fn()) ? "GOT THROUGH" : "BLOCKED"; } catch (e) { v = "BLOCKED"; if (process.env.WHY) console.log("   why: " + e.message); } results.push(v); console.log(`${v === "BLOCKED" ? "✓ BLOCKED    " : "✗ GOT THROUGH"}  [${a}] ${n}`); }
async function control(n, fn) { let ok = false; try { ok = !!(await fn()); } catch (e) { console.log("   why: " + e.message); } controls.push(ok); console.log(`${ok ? "✓ WORKS      " : "✗ BROKEN     "}  [honest] ${n}`); }
const issuer = xrpl.Wallet.generate(), donor = xrpl.Wallet.generate(), org = xrpl.Wallet.generate().address;
const GIFT = "AB".repeat(32);
/* fake ledger: the gift transaction as given; minting and offers always succeed */
const ledger = (gift = {}) => { let n = 0; return {
  autofill: async t => ({ ...t, Fee: "12", Sequence: ++n, LastLedgerSequence: 99999 }),
  submitAndWait: async () => ({ result: { validated: true, hash: "H" + n, meta: { TransactionResult: "tesSUCCESS", nftoken_id: "00".repeat(32), offer_id: "CD".repeat(32) } } }),
  request: async q => { if (q.command === "tx") return { result: { validated: true, meta: { TransactionResult: "tesSUCCESS", delivered_amount: "10000000" }, tx_json: { TransactionType: "Payment", Account: donor.address, Destination: org, Amount: "10000000" }, ...gift } }; throw new Error("unexpected " + q.command); } }; };
const valueOf = async a => typeof a === "string" ? Number(a) / 1e6 * 2 : Number(a.value);   // XRP at $2
const mint = (o = {}, gift) => card.mintReceipt(ledger(gift), issuer, donor, { hashedId: "h1", usd: 20, giftTx: GIFT, method: "ledger", org, valueOf, issued: new Set(), ...o }).then(() => true);

await attack("receipts", "10 XRP gift ($20) gets a receipt for $10,000", async () => mint({ usd: 10000 }));
await attack("receipts", "Receipt for a gift transaction that FAILED on the ledger", async () => mint({}, { meta: { TransactionResult: "tecPATH_DRY" } }));
await attack("receipts", "Receipt for a gift that isn't validated yet (may never happen)", async () => mint({}, { validated: false }));
await attack("receipts", "Receipt for a partial payment that says 10 XRP but delivered 0.001", async () => mint({}, { meta: { TransactionResult: "tesSUCCESS", delivered_amount: "1000" } }));
await attack("receipts", "Receipt for someone else's gift to the organization (claims another donor's deduction)", async () => mint({}, { tx_json: { TransactionType: "Payment", Account: xrpl.Wallet.generate().address, Destination: org, Amount: "10000000" } }));
await attack("receipts", "Receipt for a payment to a different organization", async () => mint({}, { tx_json: { TransactionType: "Payment", Account: donor.address, Destination: xrpl.Wallet.generate().address, Amount: "10000000" } }));
await attack("receipts", "Two receipts for the same gift (double deduction)", async () => { const issued = new Set(); await mint({ issued }); return mint({ issued }); });
await attack("receipts", "Receipt minted with no record of receipts already issued (duplicates can't be caught)", async () => mint({ issued: undefined }));
await attack("receipts", "Receipt minted without saying how the gift was made (no checks apply)", async () => mint({ method: undefined }));
await attack("card testing", "A $1 card 'donation' (a card-testing bot) gets a receipt NFT minted right away", async () => mint({ method: "card", usd: 1, giftTx: undefined, processorRef: "ch_1", settled: true }));
await attack("card testing", "A $50 card gift that hasn't settled yet (could be a stolen card) gets a receipt", async () => mint({ method: "card", usd: 50, giftTx: undefined, processorRef: "ch_2", settled: false }));
await attack("card testing", "A card gift receipt with no payment-processor reference (nothing ties it to a real charge)", async () => mint({ method: "card", usd: 50, giftTx: undefined, settled: true }));

await control("Honest ledger gift: 10 XRP ($20), receipt for $20", async () => mint());
await control("Honest card gift: $50, settled, with its processor reference", async () => mint({ method: "card", usd: 50, giftTx: undefined, processorRef: "ch_9", settled: true }));
const t = results.filter(v => v !== "BLOCKED").length, b = controls.filter(x => !x).length;
console.log(`\n${results.length} round-54 attacks: ${results.length - t} blocked, ${t} got through · ${controls.length} honest checks: ${controls.length - b} work`);
if (t || b) process.exitCode = 1;
