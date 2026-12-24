/* Round 84: the first outside review by a second AI (Dec 24, 2026), donor cards.
   What got through:
   - A card gift's 120-day clearing clock ran from whatever date the caller gave, and that date was only checked for
     being in the future. A charge entered today as "from 200 days ago" cleared at once and could vote.
   - A donor whose card was revoked for fraud could get a new one through the lost-wallet path (replaceCard), which
     never read why the old card was revoked. And a revoked card kept collecting gifts.
   - A registry rebuilt by hand from saved data forgot which gifts were already counted.
   The review's mutation sweep found that the fraud appeal gate itself could be deleted with no test noticing, as could
   the rule that spots refunds hidden behind a lump total; and that nothing tested the donor-side offer check at all.
   One of the review's findings was checked and NOT accepted: it said the donor-side check tests the wrong flag for a
   sell offer. The ledger's own definitions give lsfSellNFToken = 1, which is what the check uses; the tests below pin
   that down with a real sell offer and a real buy offer.
   Each attack must be refused FOR ITS OWN REASON. "BLOCKED" is good. */
import * as xrpl from "xrpl";
import * as card from "../blocks/donor-card.js";
const results = [], controls = [];
async function attack(a, n, fn) { let v; try { v = (await fn()) ? "GOT THROUGH" : "BLOCKED"; } catch (e) { v = "GOT THROUGH"; console.log("   crashed: " + e.message); } results.push(v); console.log(`${v === "BLOCKED" ? "✓ BLOCKED    " : "✗ GOT THROUGH"}  [${a}] ${n}`); }
async function control(n, fn) { let ok = false; try { ok = !!(await fn()); } catch (e) { console.log("   why: " + e.message); } controls.push(ok); console.log(`${ok ? "✓ WORKS      " : "✗ BROKEN     "}  [honest] ${n}`); }
const DAY = 86400e3, now = Date.now(), W = () => xrpl.Wallet.generate();
const throws = (fn, re) => { try { fn(); return false; } catch (e) { return re.test(e.message); } };
const rejects = async (fn, re) => { try { await fn(); return false; } catch (e) { return re.test(e.message); } };
const HASH = n => n.toString(16).toUpperCase().padStart(64, "A");
const D1 = xrpl.Wallet.generate().address, D2 = xrpl.Wallet.generate().address, NFT = n => n.toString(16).toUpperCase().padStart(64, "0");
const reg1 = (id = "p1", extra = {}) => { const r = card.createCardRegistry(); card.registerCard(r, id, { address: D1, nftId: NFT(1), ...extra }); return r; };
const snap = id => new Set([id]);
const votes = (r, id = "p1") => card.tallyVotes([{ donorId: id, address: r.get(id).address, choice: "A" }], snap(id), r, { ballot: ["A", "B"], snapshotMs: now, nowMs: now });
const counted = (r, id) => votes(r, id).counted === 1, below = (r, id) => votes(r, id).rejected.some(x => /below the voting minimum/.test(x.why));

/* ---------- a back-dated card gift ---------- */
await attack("back-dated", "A $300 card charge entered today as 'from 200 days ago' is cleared at once and votes", async () => { const r = reg1(); card.addGift(r, "p1", { usd: 300, atMs: now - 200 * DAY, method: "card", ref: "ch_1" }); return !below(r); });
await attack("back-dated", "The same, dated ten years back", async () => { const r = reg1(); card.addGift(r, "p1", { usd: 300, atMs: now - 3650 * DAY, method: "card", ref: "ch_1" }); return !below(r); });
await attack("back-dated", "Its voting value is read directly, 119 days after it was recorded", async () => { const r = reg1(); card.addGift(r, "p1", { usd: 300, atMs: now - 200 * DAY, method: "card", ref: "ch_1" }); return card.votingUSD(r.get("p1"), now + 119 * DAY) !== 0; });
for (const [label, v] of [["true", true], ["the word 'yes'", "yes"], ["1", 1], ["an object", {}]])
  await attack("back-dated", `The 'date was verified' switch set loosely (${label}) instead of the exact words`, async () => { const r = reg1(); return !throws(() => card.addGift(r, "p1", { usd: 300, atMs: now - 200 * DAY, method: "card", ref: "ch_1" }, { dateVerified: v }), /dateVerified can only be the exact words/); });
for (const [label, at] of [["missing", undefined], ["NaN", NaN], ["text", String(now)], ["zero", 0], ["negative", -1], ["a year ahead", now + 365 * DAY], ["Infinity", Infinity]])
  await attack("back-dated", `A gift date that is ${label}`, async () => { const r = reg1(); return !throws(() => card.addGift(r, "p1", { usd: 300, atMs: at, method: "card", ref: "ch_1" }), /gift date is missing or in the future/); });
await control("A card gift recorded now clears and votes 120 days later, not before", async () => { const r = reg1(); card.addGift(r, "p1", { usd: 300, atMs: now, method: "card", ref: "ch_1" }); const c = r.get("p1");
  return card.votingUSD(c, now + 119 * DAY) === 0 && card.votingUSD(c, now + 121 * DAY) === 300; });
await control("An old charge the processor has confirmed (the exact words) clears by its own date", async () => { const r = reg1(); card.addGift(r, "p1", { usd: 300, atMs: now - 200 * DAY, method: "card", ref: "ch_1" }, { dateVerified: card.CHARGE_DATE_VERIFIED }); return counted(r); });
await control("A gift made on the ledger is final and counts at once", async () => { const r = reg1(); card.addGift(r, "p1", { usd: 300, atMs: now - DAY, method: "ledger", ref: HASH(1) }); return counted(r); });

/* ---------- a card revoked for fraud ---------- */
const issuer = W(), kyc = W().address;
/* a pretend ledger: mints and burns succeed; the KYC credential for a wallet is whatever `cred` says */
const L = (cred = null) => { let seq = 1, n = 0; const sent = [];
  return { sent, autofill: async t => ({ Fee: "12", Sequence: seq++, LastLedgerSequence: 999, ...t }),
    submitAndWait: async blob => { const d = xrpl.decode(blob); sent.push(d); return { result: { hash: xrpl.hashes.hashSignedTx(blob), validated: true, meta: { TransactionResult: "tesSUCCESS", nftoken_id: NFT(1000 + (++n)), offer_id: NFT(5000 + n) } } }; },
    request: async q => { if (q.command === "ledger_entry" && q.credential) { if (!cred) throw new Error("entryNotFound"); return { result: { node: cred(q.credential) } }; } throw new Error("not mocked " + q.command); } }; };
const goodCred = id => () => ({ Flags: 0x00010000, URI: xrpl.convertStringToHex("kyc:" + String(id).slice(0, 16)) });
const fraud = async (id = "donor-0000000001") => { const r = reg1(id), c = L(goodCred(id)); await card.revokeWithReason(c, issuer, r, id, { reason: "chargeback fraud" }); return { r, c, id }; };
await attack("revoked", "A donor revoked for fraud 'replaces' the card through the lost-wallet path and is back", async () => { const { r, c, id } = await fraud();
  return !(await rejects(() => card.replaceCard(c, issuer, r, id, W(), {}, { kycIssuer: kyc }), /card was revoked \(chargeback fraud\); a new card needs an approved appeal/) && r.get(id).revoked === true); });
await attack("revoked", "The same, with the appeal switch set loosely ('yes' instead of true)", async () => { const { r, c, id } = await fraud();
  return !(await rejects(() => card.replaceCard(c, issuer, r, id, W(), {}, { kycIssuer: kyc, appealApproved: "yes" }), /needs an approved appeal/)); });
await attack("revoked", "A donor revoked for fraud registers a fresh card with no appeal", async () => { const { r, id } = await fraud(); return !throws(() => card.registerCard(r, id, { address: D2, nftId: NFT(2) }), /card was revoked \(chargeback fraud\); a new card needs an approved appeal/); });
await attack("revoked", "The same, with the appeal switch set to the text 'true'", async () => { const { r, id } = await fraud(); return !throws(() => card.registerCard(r, id, { address: D2, nftId: NFT(2), appealApproved: "true" }), /needs an approved appeal/); });
await attack("revoked", "A revoked card goes on collecting gifts", async () => { const { r, id } = await fraud(); return !throws(() => card.addGift(r, id, { usd: 300, atMs: now, method: "ledger", ref: HASH(2) }), /this card is revoked/); });
await attack("revoked", "A revoked donor's vote is counted", async () => { const { r, id } = await fraud(); return !votes(r, id).rejected.some(x => /card revoked before the count/.test(x.why)); });
await attack("revoked", "A second card for someone who already has an active one", async () => { const r = reg1(); return !throws(() => card.registerCard(r, "p1", { address: D2, nftId: NFT(9) }), /already has an active card/); });
await attack("revoked", "A revocation with no reason given", async () => { const r = reg1(); return !(await rejects(() => card.revokeWithReason(L(), issuer, r, "p1", { reason: "" }), /must state its reason/)); });
await attack("revoked", "A card revoked twice", async () => { const { r, c, id } = await fraud(); return !(await rejects(() => card.revokeWithReason(c, issuer, r, id, { reason: "again" }), /no active card/)); });
await attack("revoked", "A lost-wallet replacement to a wallet with no KYC credential", async () => { const r = reg1("donor-0000000001"); return !(await rejects(() => card.replaceCard(L(null), issuer, r, "donor-0000000001", W(), {}, { kycIssuer: kyc }), /hasn't been re-verified as this donor/)); });
await attack("revoked", "A lost-wallet replacement to a wallet whose KYC credential names another person", async () => { const r = reg1("donor-0000000001"); return !(await rejects(() => card.replaceCard(L(goodCred("someone-else-0001")), issuer, r, "donor-0000000001", W(), {}, { kycIssuer: kyc }), /hasn't been re-verified as this donor/)); });
await attack("revoked", "A lost-wallet replacement with a credential the donor never accepted", async () => { const r = reg1("donor-0000000001"); return !(await rejects(() => card.replaceCard(L(() => ({ Flags: 0, URI: xrpl.convertStringToHex("kyc:donor-0000000001") })), issuer, r, "donor-0000000001", W(), {}, { kycIssuer: kyc }), /hasn't been re-verified/)); });
await attack("revoked", "A lost-wallet replacement with an expired credential", async () => { const r = reg1("donor-0000000001"); return !(await rejects(() => card.replaceCard(L(() => ({ Flags: 0x00010000, Expiration: 1, URI: xrpl.convertStringToHex("kyc:donor-0000000001") })), issuer, r, "donor-0000000001", W(), {}, { kycIssuer: kyc }), /hasn't been re-verified/)); });
await attack("revoked", "A lost-wallet replacement with no KYC issuer named", async () => { const r = reg1("donor-0000000001"); return !(await rejects(() => card.replaceCard(L(goodCred("donor-0000000001")), issuer, r, "donor-0000000001", W(), {}, {}), /needs the KYC issuer/)); });
await control("An honest lost-wallet replacement keeps the total and the gifts, and the old wallet's vote no longer counts", async () => { const id = "donor-0000000001", r = reg1(id), c = L(goodCred(id)), nw = W();
  card.addGift(r, id, { usd: 300, atMs: now - DAY, method: "ledger", ref: HASH(3) }); await card.replaceCard(c, issuer, r, id, nw, {}, { kycIssuer: kyc }); const x = r.get(id);
  const old = card.tallyVotes([{ donorId: id, address: D1, choice: "A" }], snap(id), r, { ballot: ["A"], snapshotMs: now, nowMs: now });
  return x.address === nw.address && x.totalUSD === 300 && x.gifts.length === 1 && x.revoked === false && counted(r, id) && old.rejected.some(v => /replaced wallet/.test(v.why)); });
await control("After an approved appeal, a donor revoked for fraud can be given a card again (either path)", async () => { const a = await fraud(), b = await fraud();
  card.registerCard(a.r, a.id, { address: D2, nftId: NFT(2), appealApproved: true }); await card.replaceCard(b.c, issuer, b.r, b.id, W(), {}, { kycIssuer: kyc, appealApproved: true });
  return a.r.get(a.id).revoked === false && b.r.get(b.id).revoked === false && a.r.get(a.id).history.length === 1; });

/* ---------- a gift counted twice ---------- */
await attack("counted twice", "A registry rebuilt by hand from saved data counts the same gift again", async () => { const r = reg1(); card.addGift(r, "p1", { usd: 300, atMs: now - DAY, method: "ledger", ref: HASH(4) });
  const rebuilt = new Map(JSON.parse(JSON.stringify([...r]))); return !throws(() => card.addGift(rebuilt, "p1", { usd: 300, atMs: now - DAY, method: "ledger", ref: HASH(4) }), /already counted/); });
await attack("counted twice", "…or counts it for a second donor", async () => { const r = reg1(); card.registerCard(r, "p2", { address: D2, nftId: NFT(2) }); card.addGift(r, "p1", { usd: 300, atMs: now - DAY, method: "ledger", ref: HASH(5) });
  const rebuilt = new Map(JSON.parse(JSON.stringify([...r]))); return !throws(() => card.addGift(rebuilt, "p2", { usd: 300, atMs: now - DAY, method: "ledger", ref: HASH(5) }), /already counted/); });
await attack("counted twice", "A gift made on a card that was later replaced is counted again on the new card", async () => { const id = "donor-0000000001", r = reg1(id), c = L(goodCred(id));
  card.addGift(r, id, { usd: 300, atMs: now - DAY, method: "ledger", ref: HASH(6) }); await card.replaceCard(c, issuer, r, id, W(), {}, { kycIssuer: kyc });
  const rebuilt = new Map(JSON.parse(JSON.stringify([...r]))); return !throws(() => card.addGift(rebuilt, id, { usd: 300, atMs: now - DAY, method: "ledger", ref: HASH(6) }), /already counted/); });
await attack("counted twice", "The same ledger gift in lower case, or with an invisible character in it", async () => { const r = reg1(); card.addGift(r, "p1", { usd: 300, atMs: now - DAY, method: "ledger", ref: HASH(7) });
  return !(throws(() => card.addGift(r, "p1", { usd: 300, atMs: now - DAY, method: "ledger", ref: HASH(7).toLowerCase() }), /already counted/) && throws(() => card.addGift(r, "p1", { usd: 300, atMs: now - DAY, method: "ledger", ref: HASH(7).slice(0, 10) + "\u200B" + HASH(7).slice(10) }), /already counted/)); });
await attack("counted twice", "A ledger gift whose reference isn't a transaction hash", async () => { const r = reg1(); return !throws(() => card.addGift(r, "p1", { usd: 300, atMs: now, method: "ledger", ref: "0x" + HASH(8).slice(2) }), /64-character transaction hash/); });
await attack("counted twice", "A gift with no reference", async () => { const r = reg1(); return !throws(() => card.addGift(r, "p1", { usd: 300, atMs: now, method: "card", ref: " " }), /needs its reference/); });
for (const [label, usd] of [["zero", 0], ["negative", -300], ["NaN", NaN], ["text", "300"], ["Infinity", Infinity]])
  await attack("counted twice", `A gift of ${label}`, async () => { const r = reg1(); return !throws(() => card.addGift(r, "p1", { usd, atMs: now, method: "ledger", ref: HASH(9) }), /a gift must be a positive amount/); });
await attack("counted twice", "A gift by a method that is neither ledger nor card", async () => { const r = reg1(); return !throws(() => card.addGift(r, "p1", { usd: 300, atMs: now, method: "cash", ref: "x" }), /gift method must be/); });
await attack("counted twice", "A gift for someone with no card", async () => !throws(() => card.addGift(card.createCardRegistry(), "nobody", { usd: 300, atMs: now, method: "ledger", ref: HASH(10) }), /no card/));

/* ---------- voting power ---------- */
await attack("voting", "An imported lump total of $1000 with no dated gifts votes", async () => below(reg1("p1", { totalUSD: 1000 })) === false);
await attack("voting", "A refund hidden behind an edited total: $300 given, total quietly lowered to $40, still counted as $300", async () => { const r = reg1(); card.addGift(r, "p1", { usd: 300, atMs: now - DAY, method: "ledger", ref: HASH(11) }); r.get("p1").totalUSD = 40; return card.votingUSD(r.get("p1"), now) !== 40; });
await attack("voting", "A chargeback of $100 on a $300 gift leaves the donor above the $250 minimum", async () => { const r = reg1(); card.addGift(r, "p1", { usd: 300, atMs: now - DAY, method: "ledger", ref: HASH(12) }); const a = card.applyChargeback(r, "p1", 100); return !(a.eligible === false && a.totalUSD === 200 && below(r)); });
await attack("voting", "A chargeback recorded, then the total edited back up: the pulled-back money is forgotten", async () => { const r = reg1(); card.addGift(r, "p1", { usd: 300, atMs: now - DAY, method: "ledger", ref: HASH(13) }); card.applyChargeback(r, "p1", 100); r.get("p1").totalUSD = 300; return card.votingUSD(r.get("p1"), now) !== 200; });
for (const [label, usd] of [["zero", 0], ["negative", -50], ["NaN", NaN], ["text", "50"]])
  await attack("voting", `A chargeback of ${label}`, async () => { const r = reg1(); return !throws(() => card.applyChargeback(r, "p1", usd), /must be a positive amount/); });
await attack("voting", "A gift made after the voter list was frozen counts toward this vote", async () => { const r = reg1(); card.addGift(r, "p1", { usd: 300, atMs: now, method: "ledger", ref: HASH(14) });
  return !card.tallyVotes([{ donorId: "p1", address: D1, choice: "A" }], snap("p1"), r, { ballot: ["A"], snapshotMs: now - DAY, nowMs: now }).rejected.some(x => /below the voting minimum/.test(x.why)); });
await attack("voting", "The count is run with its clock a year ahead (every card gift looks cleared)", async () => !throws(() => card.tallyVotes([], new Set(), reg1(), { snapshotMs: now, nowMs: now + 365 * DAY }), /clock can't be in the future/));
await attack("voting", "The count is run with a 1-day clearing period", async () => !throws(() => card.tallyVotes([], new Set(), reg1(), { snapshotMs: now, nowMs: now, cardClearDays: 1 }), /must clear for at least 120 days/));
await attack("voting", "The count is run with no snapshot time", async () => !throws(() => card.tallyVotes([], new Set(), reg1(), { nowMs: now }), /say when the snapshot was taken/));
await attack("voting", "A donor who wasn't on the frozen list votes", async () => { const r = reg1(); card.addGift(r, "p1", { usd: 300, atMs: now - DAY, method: "ledger", ref: HASH(15) });
  return !card.tallyVotes([{ donorId: "p1", address: D1, choice: "A" }], new Set(), r, { ballot: ["A"], snapshotMs: now, nowMs: now }).rejected.some(x => /not eligible at the snapshot/.test(x.why)); });
await attack("voting", "A choice that isn't on the ballot is counted", async () => { const r = reg1(); card.addGift(r, "p1", { usd: 300, atMs: now - DAY, method: "ledger", ref: HASH(16) });
  const t = card.tallyVotes([{ donorId: "p1", address: D1, choice: "send it all to me" }], snap("p1"), r, { ballot: ["A"], snapshotMs: now, nowMs: now }); return !(t.counted === 0 && t.rejected.some(x => /not an option on the ballot/.test(x.why))); });
await attack("voting", "One donor votes three times and is counted three times", async () => { const r = reg1(); card.addGift(r, "p1", { usd: 300, atMs: now - DAY, method: "ledger", ref: HASH(17) }); const v = { donorId: "p1", address: D1, choice: "A" };
  const t = card.tallyVotes([v, v, { ...v, choice: "B" }], snap("p1"), r, { ballot: ["A", "B"], snapshotMs: now, nowMs: now }); return !(t.counted === 1 && t.totals.B === 1 && !t.totals.A); });
await control("Exactly $250 of final gifts gets one vote", async () => { const r = reg1(); card.addGift(r, "p1", { usd: 250, atMs: now - DAY, method: "ledger", ref: HASH(18) }); return counted(r); });

/* ---------- the donor's own check before accepting an offer ---------- */
const donor = W().address, ISS = W().address;
const nftOf = (iss, taxon, seq = 5) => { const scr = (taxon ^ ((Math.imul(384160001, seq) + 2459) >>> 0)) >>> 0; return "0008" + "0000" + Buffer.from(xrpl.decodeAccountID(iss)).toString("hex").toUpperCase() + scr.toString(16).toUpperCase().padStart(8, "0") + seq.toString(16).toUpperCase().padStart(8, "0"); };
const offerLedger = node => ({ request: async q => { if (q.command !== "ledger_entry") throw new Error("not mocked"); if (!node) throw new Error("entryNotFound"); return { result: { node } }; } });
const offer = (x = {}) => ({ LedgerEntryType: "NFTokenOffer", Flags: 1, Amount: "0", Owner: ISS, Destination: donor, NFTokenID: nftOf(ISS, card.TAXON_CARD), ...x });   // Flags 1 = lsfSellNFToken (the ledger's own definition)
const chk = node => card.checkCardOffer(offerLedger(node), "OFFERID", { issuer: ISS, donor });
const says = (r, re) => r.ok === false && r.reasons.some(x => re.test(x)), onlySays = (r, re) => r.ok === false && r.reasons.length === 1 && re.test(r.reasons[0]);
await control("A real free sell offer of a donor card from the official issuer (ledger flag 1) is accepted", async () => { const r = await chk(offer()); return r.ok === true && r.reasons.length === 0; });
await control("A free receipt from the official issuer is accepted too", async () => (await chk(offer({ NFTokenID: nftOf(ISS, card.TAXON_RECEIPT) }))).ok === true);
await attack("offer", "A BUY offer dressed up as 'accept your donor card' (accepting it sells something of the donor's)", async () => !onlySays(await chk(offer({ Flags: 0 })), /this is a BUY offer/));
await attack("offer", "An offer whose only flag is some other bit (0x00010000)", async () => !onlySays(await chk(offer({ Flags: 0x00010000 })), /this is a BUY offer/));
await attack("offer", "A 'free card' that costs 50 XRP", async () => !onlySays(await chk(offer({ Amount: "50000000" })), /this offer has a PRICE \(50 XRP\)/));
await attack("offer", "A 'free card' priced in a token", async () => !onlySays(await chk(offer({ Amount: { currency: "USD", issuer: ISS, value: "25" } })), /this offer has a PRICE \(25 USD\)/));
await attack("offer", "An offer from a look-alike account, not the official issuer", async () => !says(await chk(offer({ Owner: W().address })), /not the official issuer/));
await attack("offer", "An offer addressed to someone else (or to anyone)", async () => !(onlySays(await chk(offer({ Destination: W().address })), /isn't addressed to your wallet/) && onlySays(await chk(offer({ Destination: undefined })), /isn't addressed to your wallet/)));
await attack("offer", "An NFT made by another account, offered by the official issuer", async () => !onlySays(await chk(offer({ NFTokenID: nftOf(W().address, card.TAXON_CARD) })), /the NFT was made by .* not the official issuer/));
await attack("offer", "An NFT from the official issuer that isn't a card or a receipt", async () => !onlySays(await chk(offer({ NFTokenID: nftOf(ISS, 9999) })), /not a donor card or receipt \(category 9999\)/));
await attack("offer", "A malformed NFT id", async () => !says(await chk(offer({ NFTokenID: "XYZ" })), /malformed NFT id/));
await attack("offer", "An offer id that isn't on the ledger", async () => !onlySays(await chk(null), /offer not found on the ledger/));
await attack("offer", "An id that points at something that isn't an NFT offer", async () => !onlySays(await chk({ LedgerEntryType: "Escrow" }), /that isn't an NFT offer/));

/* ---------- the rest of the block's rules, one test each (none of these was watched in this add-on's own suite) ---------- */
await attack("no card", "A chargeback for someone with no card", async () => !throws(() => card.applyChargeback(card.createCardRegistry(), "nobody", 50), /no card/));
await attack("no card", "A lost-wallet replacement for someone with no card on record", async () => !(await rejects(() => card.replaceCard(L(goodCred("x")), issuer, card.createCardRegistry(), "nobody", W(), {}, { kycIssuer: kyc }), /no card on record for this person/)));
/* sending: a ledger that answers in different ways */
const net = ({ fee = "12", answer = null, fail = null, ledgerIndex = 100 } = {}) => { const sent = []; let seq = 1, n = 0;
  return { sent, autofill: async t => ({ Fee: fee, Sequence: seq++, LastLedgerSequence: 500, ...t }),
    submitAndWait: async blob => { const d = xrpl.decode(blob); sent.push(d); if (fail) { const e = fail(d, sent.length); if (e) throw e; } return answer ? answer(d, blob) : { result: { hash: xrpl.hashes.hashSignedTx(blob), validated: true, meta: { TransactionResult: "tesSUCCESS", nftoken_id: NFT(2000 + (++n)), offer_id: NFT(6000 + n) } } }; },
    request: async q => { if (q.command === "ledger") return { result: { validated: true, ledger_index: ledgerIndex } }; throw new Error("txnNotFound"); } }; };
const burn = c => card.revokeCard(c, issuer, D1, NFT(1));
for (const [label, f] of [["500 XRP", "500000000"], ["-100", "-100"], ["1e3", "1e3"], ["NaN", "NaN"]])
  await attack("sending", `The server asks for a fee of ${label}`, async () => { const c = net({ fee: f }); return !(await rejects(() => burn(c), /above the 500000-drop limit/) && c.sent.length === 0); });
await attack("sending", "A card is 'revoked' by an answer from a ledger that isn't validated", async () => { const c = net({ answer: (d, blob) => ({ result: { hash: xrpl.hashes.hashSignedTx(blob), validated: false, meta: { TransactionResult: "tesSUCCESS" } } }) });
  try { await burn(c); return true; } catch (e) { return !(e.unknownOutcome === true && /no validated result yet/.test(e.message)); } });
await attack("sending", "A revocation that FAILED on the ledger is reported as done", async () => { const c = net({ answer: (d, blob) => ({ result: { hash: xrpl.hashes.hashSignedTx(blob), validated: true, meta: { TransactionResult: "tecNO_PERMISSION" } } }) }); return !(await rejects(() => burn(c), /^tecNO_PERMISSION$/)); });
await attack("sending", "An error after the transaction's last ledger has passed (it can never apply) is reported as 'may have gone through'", async () => { const c = net({ fail: () => new Error("LastLedgerSequence passed"), ledgerIndex: 900 });
  try { await burn(c); return true; } catch (e) { return !(e.notApplied === true && !e.unknownOutcome); } });
await attack("sending", "A malformed-transaction refusal (tem) is reported as 'may have gone through'", async () => { const c = net({ fail: () => new Error("temMALFORMED"), ledgerIndex: 100 });
  try { await burn(c); return true; } catch (e) { return !(e.notApplied === true && !e.unknownOutcome); } });
await attack("sending", "A plain network error (the transaction may still apply) is reported as 'never applied'", async () => { const c = net({ fail: () => new Error("socket hang up"), ledgerIndex: 100 });
  try { await burn(c); return true; } catch (e) { return !(e.unknownOutcome === true && !e.notApplied && /^[0-9A-F]{64}$/.test(e.hash)); } });
await attack("minting", "A card mint times out (it may have landed), and a second card is minted", async () => { const c = net({ fail: d => d.TransactionType === "NFTokenMint" ? new Error("timeout") : null });
  try { await card.mintCard(c, issuer, W(), { t: "card", tot: 0 }); return true; } catch (_) { return c.sent.filter(t => t.TransactionType === "NFTokenMint").length !== 1; } });
await control("A ledger that refuses changeable cards outright (tem) gets one plain card instead", async () => { const c = net({ fail: (d, i) => d.TransactionType === "NFTokenMint" && (d.Flags & card.TF_MUTABLE) ? new Error("temINVALID_FLAG") : null });
  const m = await card.mintCard(c, issuer, W(), { t: "card", tot: 0 }); return m.mutable === false && c.sent.filter(t => t.TransactionType === "NFTokenMint").length === 2; });
await attack("minting", "A card whose details are too long to fit on the ledger", async () => { const c = net(); return !(await rejects(() => card.mintCard(c, issuer, W(), { t: "card", note: "x".repeat(400) }), /URI over 256 bytes/) && c.sent.length === 0); });

/* receipts */
const org = W().address, giver = W(), GIFT = HASH(77);
const giftLedger = (over = {}) => { const c = net(); const base = { validated: true, meta: { TransactionResult: "tesSUCCESS", delivered_amount: "100000000" }, tx_json: { TransactionType: "Payment", Account: giver.address, Destination: org } };
  c.request = async q => { if (q.command === "tx") return { result: typeof over === "function" ? over(base) : { ...base, ...over } }; if (q.command === "ledger") return { result: { validated: true, ledger_index: 100 } }; throw new Error("not mocked"); }; return c; };
const receipt = (c, o = {}) => card.mintReceipt(c, issuer, giver, { hashedId: "AB12", usd: 50, giftTx: GIFT, method: "ledger", org, valueOf: async a => Number(a) / 1e6 * 0.5, issued: new Set(), ...o });
await attack("receipt", "No record of receipts already given is passed in (so one gift could get two)", async () => !(await rejects(() => receipt(giftLedger(), { issued: [] }), /pass `issued`/)));
await attack("receipt", "A ledger gift's receipt with no transaction hash", async () => !(await rejects(() => receipt(giftLedger(), { giftTx: "the gift from Tuesday" }), /needs the gift's transaction hash/)));
await attack("receipt", "No receiving account or no prices given: the gift can't be checked", async () => !(await rejects(() => receipt(giftLedger(), { org: undefined }), /pass `org`/) && await rejects(() => receipt(giftLedger(), { valueOf: 2 }), /pass `org`/)));
await attack("receipt", "The gift transaction FAILED on the ledger", async () => !(await rejects(() => receipt(giftLedger({ meta: { TransactionResult: "tecUNFUNDED_PAYMENT", delivered_amount: "100000000" } })), /the gift transaction failed on the ledger/)));
await attack("receipt", "The gift isn't in a validated ledger yet", async () => !(await rejects(() => receipt(giftLedger({ validated: false })), /isn't validated on the ledger yet/)));
await attack("receipt", "The ledger doesn't say how much the gift delivered", async () => !(await rejects(() => receipt(giftLedger({ meta: { TransactionResult: "tesSUCCESS" } })), /doesn't say how much the gift delivered/) && await rejects(() => receipt(giftLedger({ meta: { TransactionResult: "tesSUCCESS", delivered_amount: "unavailable" } })), /doesn't say how much/)));
await attack("receipt", "A receipt for $500 on a gift that delivered about $50", async () => !(await rejects(() => receipt(giftLedger(), { usd: 500 }), /delivered about \$50\.00; a receipt can't say \$500/)));
await attack("receipt", "A receipt for someone else's payment", async () => !(await rejects(() => receipt(giftLedger(b => ({ ...b, tx_json: { ...b.tx_json, Account: W().address } }))), /isn't a payment from this donor to the organization/)));
await attack("receipt", "A second receipt for the same gift (written in lower case)", async () => { const issued = new Set(); await receipt(giftLedger(), { issued }); return !(await rejects(() => receipt(giftLedger(), { issued, giftTx: GIFT.toLowerCase() }), /already has a receipt/)); });
await attack("receipt", "A receipt for $1", async () => !(await rejects(() => receipt(giftLedger(), { usd: 1 }), /receipts start at \$5/)));
await control("A $50 receipt for a gift that delivered $50 is minted once and handed to the donor", async () => { const c = giftLedger(), r = await receipt(c); return /^[0-9A-F]{64}$/.test(r.nftId) && c.sent.map(t => t.TransactionType).join() === "NFTokenMint,NFTokenCreateOffer,NFTokenAcceptOffer"; });

/* the donor id */
const SALT = "k9Xw2LmQ7pRz4TbV6nYc8HdJ3sFg5AeU", person = { birthDate: "1980-02-03", govIdNumber: "D1234567" };
for (const [label, salt] of [["missing", ""], ["short", "abc123"], ["one letter repeated", "a".repeat(40)]])
  await attack("donor id", `A provider salt that is ${label}`, async () => !(await rejects(() => card.saltedDonorId(salt, person), /provider salt must be a long, random secret/)));
for (const [label, d] of [["written 2/3/1980", "2/3/1980"], ["missing", undefined], ["written 1980-2-3", "1980-2-3"]])
  await attack("donor id", `A birth date ${label} (two spellings would make two people)`, async () => !(await rejects(() => card.saltedDonorId(SALT, { ...person, birthDate: d }), /birth date must be written YYYY-MM-DD/)));
await attack("donor id", "An ID number with a look-alike letter (a Cyrillic А) gets its own, second identity", async () => !(await rejects(() => card.saltedDonorId(SALT, { ...person, govIdNumber: "D12345\u0410" }), /ID number may only contain letters A–Z and digits/)));
await attack("donor id", "The same person with the ID typed with spaces, dashes or full-width digits gets a second identity", async () => { const a = await card.saltedDonorId(SALT, person);
  return !(a === await card.saltedDonorId(SALT, { ...person, govIdNumber: "D 123-4567" }) && a === await card.saltedDonorId(SALT, { ...person, govIdNumber: "D１２３４５６７" }) && a === await card.saltedDonorId(SALT, { ...person, govIdNumber: "d1234567", legalName: "Anne" })); });
await control("Two different people get two different ids, and the id doesn't contain the ID number", async () => { const a = await card.saltedDonorId(SALT, person), b = await card.saltedDonorId(SALT, { ...person, govIdNumber: "D7654321" }); return a !== b && /^[0-9A-F]{64}$/.test(a) && !a.includes("1234567"); });

/* vote buying and vote clusters */
const voters = Array.from({ length: 6 }, () => W().address), payer = W().address, funder = W().address, voteAt = now - 30 * DAY, rip = ms => Math.floor(ms / 1000) - 946684800;
const payTx = (from, to, ms) => ({ tx_json: { TransactionType: "Payment", Account: from, Destination: to, date: rip(ms) }, meta: { TransactionResult: "tesSUCCESS" } });
const sellLedger = { request: async q => { if (q.command === "account_info") return { result: { account_data: {} } }; if (q.command === "account_objects") return { result: { account_objects: [] } };
  if (q.command === "account_tx") return { result: { transactions: voters.includes(q.account) ? [payTx(payer, q.account, voteAt + DAY)] : q.account === payer ? [payTx(funder, payer, voteAt - 60 * DAY)] : [] } }; throw new Error("not mocked"); } };
const ballots = voters.map(a => ({ address: a }));
await attack("vote buying", "The check is run without saying when the vote was (so no payment falls 'around the vote')", async () => !(await rejects(() => card.flagVoteSelling(sellLedger, ballots, {}), /needs voteAtMs/)));
await attack("vote buying", "Six voters paid by the same account the day after the vote: not flagged", async () => { const f = await card.flagVoteSelling(sellLedger, ballots, { voteAtMs: voteAt }); return !(f.length === 1 && f[0].reason === "common_payer" && f[0].account === payer && f[0].voters.length === 6); });
await attack("vote buying", "With funder tracing on, the payer already flagged is reported a second time through its funder (noise that buries real flags)", async () => { const f = await card.flagVoteSelling(sellLedger, ballots, { voteAtMs: voteAt, traceFunders: true }); return !(f.length === 1 && f[0].reason === "common_payer"); });
await attack("vote buying", "The payer is on the 'ignore' list by mistake... and a different, unlisted payer is still missed", async () => { const f = await card.flagVoteSelling(sellLedger, ballots, { voteAtMs: voteAt, ignore: [W().address] }); return f.length !== 1; });
await control("The organization's own account paying its voters (on the ignore list) isn't flagged", async () => (await card.flagVoteSelling(sellLedger, ballots, { voteAtMs: voteAt, ignore: [payer] })).length === 0);
const newCards = Array.from({ length: 25 }, (_, i) => ({ donorId: "n" + i, createdMs: now - 3 * DAY + i * 60e3 })), spread = Array.from({ length: 25 }, (_, i) => ({ donorId: "s" + i, createdMs: now - 300 * DAY + i * 10 * DAY }));
await attack("vote buying", "25 cards made within half an hour all vote the same way: not flagged", async () => { const f = card.flagVoteClusters(newCards, newCards.map(c => ({ donorId: c.donorId, choice: "A" }))); return !(f.length >= 1 && f[0].choice === "A" && f[0].size >= 20); });
await control("25 cards made over most of a year voting the same way aren't flagged as a cluster", async () => card.flagVoteClusters(spread, spread.map(c => ({ donorId: c.donorId, choice: "A" }))).length === 0);
await control("25 new cards that split their votes evenly aren't flagged", async () => card.flagVoteClusters(newCards, newCards.map((c, i) => ({ donorId: c.donorId, choice: i % 2 ? "A" : "B" }))).length === 0);
await attack("counted twice", "A saved registry whose card history loops back on itself hangs the rebuild", async () => { const r = reg1(); const c = r.get("p1"); c.history = [c]; card.restoreGiftRefs(r); return false; });

/* ---------- second part (Dec 25): the rest of the review's full report ---------- */
/* receipts: a fake ledger that counts mints and can be told to fail at a chosen step */
const issuerW = W(), donorW = W(), ORG = W().address, GIFTTX = "AB".repeat(32);
const receiptLedger = ({ fee = () => "12", fail = {} } = {}) => { let n = 0; const sent = [], L = {
  mints: 0, sent,
  autofill: async tx => { L.cur = tx.TransactionType; if (fail.autofill && fail.autofill(tx)) throw new Error("server busy"); return { ...tx, Fee: fee(tx), Sequence: ++n, LastLedgerSequence: 99999 }; },
  submitAndWait: async () => { const ty = L.cur; sent.push(ty); const code = fail[ty] ? fail[ty]() : "tesSUCCESS"; if (ty === "NFTokenMint" && code === "tesSUCCESS") L.mints++;
    return { result: { validated: true, hash: "H" + n, meta: { TransactionResult: code || "tesSUCCESS", nftoken_id: NFT(100 + L.mints), offer_id: "CD".repeat(32) } } }; },
  request: async q => { if (q.command === "tx") return { result: { validated: true, meta: { TransactionResult: "tesSUCCESS", delivered_amount: "10000000" }, tx_json: { TransactionType: "Payment", Account: donorW.address, Destination: ORG, Amount: "10000000" } } }; throw new Error("unexpected " + q.command); } };
  return L; };
const priced = async a => Number(a) / 1e6 * 2;
const receipt2 = (L, issued, o = {}) => card.mintReceipt(L, issuerW, donorW, { hashedId: "h1", usd: 20, giftTx: GIFTTX, method: "ledger", org: ORG, valueOf: priced, issued, ...o });
const cardReceipt = (L, issued, o = {}) => card.mintReceipt(L, issuerW, donorW, { hashedId: "h1", usd: 20, method: "card", processorRef: "ch_1", settled: true, issued, ...o });

await attack("receipts", "One charge gets two receipts: the second request spells its reference with an invisible character on the end", async () => { const L = receiptLedger(), issued = new Set(); await cardReceipt(L, issued);
  try { await cardReceipt(L, issued, { processorRef: "ch_1\u200B" }); } catch (_) {} return L.mints > 1; });
await attack("receipts", "The same with a full-width letter and a trailing space in the reference", async () => { const L = receiptLedger(), issued = new Set(); await cardReceipt(L, issued);
  try { await cardReceipt(L, issued, { processorRef: "ｃh_1 " }); } catch (_) {} return L.mints > 1; });
await attack("receipts", "A busy moment (the fee jumps above the limit) blocks this gift's receipt for good: every retry says it already has one", async () => { let spike = true; const L = receiptLedger({ fee: () => spike ? "9999999" : "12" }), issued = new Set();
  try { await receipt2(L, issued); } catch (_) {} spike = false; try { await receipt2(L, issued); return L.mints !== 1; } catch (_) { return true; } });
await attack("receipts", "The server fails before anything is sent, and the gift can never be receipted", async () => { let down = true; const L = receiptLedger({ fail: { autofill: () => down } }), issued = new Set();
  try { await receipt2(L, issued); } catch (_) {} down = false; try { await receipt2(L, issued); return L.mints !== 1; } catch (_) { return true; } });
await attack("receipts", "The receipt is minted but handing it over fails; the retry mints a SECOND receipt for the same gift", async () => { let bad = true; const L = receiptLedger({ fail: { NFTokenAcceptOffer: () => bad ? "tecNO_PERMISSION" : "tesSUCCESS" } }), issued = new Set();
  try { await receipt2(L, issued); } catch (_) {} bad = false; try { await receipt2(L, issued); } catch (_) {} return L.mints > 1; });
await attack("receipts", "The same when making the offer fails", async () => { let bad = true; const L = receiptLedger({ fail: { NFTokenCreateOffer: () => bad ? "tecINSUFFICIENT_RESERVE" : "tesSUCCESS" } }), issued = new Set();
  try { await receipt2(L, issued); } catch (_) {} bad = false; try { await receipt2(L, issued); } catch (_) {} return L.mints > 1; });
await attack("receipts", "After a failed handover the error doesn't say which receipt exists, so nobody can offer it again", async () => { const L = receiptLedger({ fail: { NFTokenAcceptOffer: () => "tecNO_PERMISSION" } });
  try { await receipt2(L, new Set()); return true; } catch (e) { return !(e.receiptMinted === true && /^[0-9A-F]{64}$/.test(e.nftId)); } });
await control("After a failed handover, the same receipt can be offered again without minting", async () => { let bad = true; const L = receiptLedger({ fail: { NFTokenAcceptOffer: () => bad ? "tecNO_PERMISSION" : "tesSUCCESS" } }); let id;
  try { await receipt2(L, new Set()); } catch (e) { id = e.nftId; } bad = false; const r = await card.offerReceipt(L, issuerW, donorW, id); return L.mints === 1 && r.nftId === id && !!r.acceptHash; });
await control("If the ledger certainly refused the mint itself, the gift can be receipted on the next try", async () => { let bad = true; const L = receiptLedger({ fail: { NFTokenMint: () => bad ? "tecINSUFFICIENT_RESERVE" : "tesSUCCESS" } }), issued = new Set();
  try { await receipt2(L, issued); } catch (_) {} bad = false; await receipt2(L, issued); return L.mints === 1; });
await control("A normal receipt is minted once and a second request for the same gift is refused", async () => { const L = receiptLedger(), issued = new Set(); await receipt2(L, issued); return L.mints === 1 && await rejects(() => receipt2(L, issued), /already has a receipt/); });
/* the card amount, checked against the processor when the caller provides a way to read it */
const proc = ch => async ref => ch;
await attack("receipts", "A $10,000 receipt for a card charge the processor shows as $5", async () => !(await rejects(() => cardReceipt(receiptLedger(), new Set(), { usd: 10000, chargeOf: proc({ settled: true, usd: 5 }) }), /processor shows a charge of \$5\.00/)));
await attack("receipts", "The caller says 'settled' but the processor doesn't", async () => !(await rejects(() => cardReceipt(receiptLedger(), new Set(), { chargeOf: proc({ settled: false, usd: 20 }) }), /doesn't show this charge as settled/)));
for (const [what, ch] of [["no record of the charge", null], ["an amount written as text", { settled: true, usd: "20" }], ["an amount of NaN", { settled: true, usd: NaN }], ["'settled' as the word yes", { settled: "yes", usd: 20 }]])
  await attack("receipts", `The processor lookup returns ${what}, and a receipt is minted anyway`, async () => { try { await cardReceipt(receiptLedger(), new Set(), { chargeOf: proc(ch) }); return true; } catch (_) { return false; } });
await attack("receipts", "chargeOf is passed as something that isn't a function, and is skipped", async () => { try { await cardReceipt(receiptLedger(), new Set(), { chargeOf: { settled: true, usd: 20 } }); return true; } catch (_) { return false; } });
await control("A card receipt that matches the processor's record is minted", async () => { const L = receiptLedger(); await cardReceipt(L, new Set(), { chargeOf: proc({ settled: true, usd: 20 }) }); return L.mints === 1; });

/* one meaning of "eligible" */
await attack("eligible", "A card imported with a $1,000 lump total and no dated gifts is reported 'eligible' after a small refund, though the count gives it $0", async () => { const r = reg1("p1", { totalUSD: 1000 }); return card.applyChargeback(r, "p1", 10).eligible !== false; });
await attack("eligible", "A card whose only gift is an uncleared card charge is reported eligible", async () => { const r = reg1(); card.addGift(r, "p1", { usd: 500, atMs: now - DAY, method: "card", ref: "ch_9" }); return card.applyChargeback(r, "p1", 10).eligible !== false; });
await control("A card with $500 of ledger gifts is still eligible after a $100 refund, and not after a $300 one", async () => { const r = reg1(); card.addGift(r, "p1", { usd: 500, atMs: now - DAY, method: "ledger", ref: HASH(901) });
  return card.applyChargeback(r, "p1", 100).eligible === true && card.applyChargeback(r, "p1", 200).eligible === false; });

/* the count's settings can only be made stricter */
const richReg = () => { const r = reg1(); card.addGift(r, "p1", { usd: 300, atMs: now - 10 * DAY, method: "ledger", ref: HASH(902) }); return r; };
const tally = (r, o) => card.tallyVotes([{ donorId: "p1", address: D1, choice: "A" }], snap("p1"), r, { ballot: ["A", "B"], snapshotMs: now, nowMs: now, ...o });
for (const [what, v] of [["0", 0], ["1", 1], ["a negative number", -5], ["NaN", NaN], ["text", "250"], ["nothing (null)", null]])
  await attack("count settings", `The voting minimum is set to ${what}`, async () => !throws(() => tally(richReg(), { voteMinUSD: v }), /can be raised but not set below/));
await attack("count settings", "The snapshot is set a year in the future, so gifts made during the vote count", async () => !throws(() => tally(richReg(), { snapshotMs: now + 365 * DAY }), /snapshot can't be later than the count/));
await attack("count settings", "The snapshot is set to 0", async () => !throws(() => tally(richReg(), { snapshotMs: 0 }), /snapshot/));
await attack("count settings", "The snapshot list is passed as a plain array (its .has is missing or means something else)", async () => { try { card.tallyVotes([{ donorId: "p1", address: D1, choice: "A" }], ["p1"], richReg(), { snapshotMs: now, nowMs: now }); return true; } catch (e) { return !/Set of donor IDs/.test(e.message); } });
await control("The minimum can be raised: a $300 donor votes at $250 and not at $500", async () => tally(richReg(), {}).counted === 1 && tally(richReg(), { voteMinUSD: 500 }).counted === 0);

/* imported records */
await attack("imported", "An imported gift marked method 'cash' votes once it is 120 days old", async () => { const r = reg1(); r.get("p1").gifts.push({ usd: 300, atMs: now - 200 * DAY, method: "cash", ref: "x" }); r.get("p1").totalUSD = 300; return card.votingUSD(r.get("p1"), now) !== 0; });
await attack("imported", "An imported gift with no method at all votes once it is old enough", async () => { const r = reg1(); r.get("p1").gifts.push({ usd: 300, atMs: now - 200 * DAY, ref: "x" }); r.get("p1").totalUSD = 300; return card.votingUSD(r.get("p1"), now) !== 0; });

/* one person, one card */
await attack("one card", "Donor ID 123 (a number) and \"123\" (text) are registered as two people", async () => { const r = card.createCardRegistry(); try { card.registerCard(r, 123, { address: D1, nftId: NFT(1) }); card.registerCard(r, "123", { address: D2, nftId: NFT(2) }); } catch (_) {} return r.size > 1; });
for (const [what, id] of [["an object", { toString: () => "p1" }], ["an empty text", ""], ["nothing", undefined], ["an ID with an invisible character on the end", "p1\u200B"], ["an ID with a space", "p 1"]])
  await attack("one card", `A card is registered under ${what}`, async () => !throws(() => card.registerCard(card.createCardRegistry(), id, { address: D1, nftId: NFT(1) }), /donor ID must be text/));
for (const [what, v] of [["NaN", NaN], ["a negative number", -100], ["text", "1000"]])
  await attack("one card", `A card is registered with a starting total of ${what}`, async () => !throws(() => card.registerCard(card.createCardRegistry(), "p9", { address: D1, nftId: NFT(1), totalUSD: v }), /starting total/));
/* the fallback identity (no ID number) */
const noNum = { legalName: "Anne-Marie O'Neil", birthDate: "1980-02-03", govIdLast4: "4567" };
for (const [what, name] of [["with a space for the hyphen", "Anne Marie O'Neil"], ["with a curly apostrophe", "Anne-Marie O’Neil"], ["in full-width letters", "Ａnne-Marie O'Neil"], ["with doubled spaces and capitals", "ANNE-MARIE   O'NEIL"], ["with an invisible character in it", "Anne-\u200BMarie O'Neil"], ["with a long dash", "Anne–Marie O'Neil"]])
  await attack("donor id", `With no ID number, the same person's name written ${what} makes a second identity`, async () => (await card.saltedDonorId(SALT, noNum)) !== (await card.saltedDonorId(SALT, { ...noNum, legalName: name })));
await control("With no ID number, different names or birth dates are still different people", async () => { const a = await card.saltedDonorId(SALT, noNum);
  return a !== await card.saltedDonorId(SALT, { ...noNum, legalName: "Anne-Marie O'Neal" }) && a !== await card.saltedDonorId(SALT, { ...noNum, birthDate: "1980-02-04" }) && a !== await card.saltedDonorId(SALT, { ...noNum, govIdLast4: "4568" }); });

/* vote clusters count people */
await attack("clusters", "One donor listed 20 times (a spreadsheet mistake) is flagged as a ring of 20 cards", async () => card.flagVoteClusters(Array.from({ length: 20 }, (_, i) => ({ donorId: "same", createdMs: now - i * 60e3 })), [{ donorId: "same", choice: "A" }]).length > 0);
await attack("clusters", "A card with no creation time breaks or skews the window", async () => { const cs = Array.from({ length: 25 }, (_, i) => ({ donorId: "d" + i, createdMs: now - i * 60e3 })); cs.push({ donorId: "x", createdMs: NaN });
  const f = card.flagVoteClusters(cs, cs.map(c => ({ donorId: c.donorId, choice: "A" }))); return !(f.length === 1 && f[0].size === 25); });
await control("Twenty different new cards made within an hour that all vote the same way are still flagged", async () => { const cs = Array.from({ length: 20 }, (_, i) => ({ donorId: "d" + i, createdMs: now - i * 60e3 }));
  const f = card.flagVoteClusters(cs, cs.map(c => ({ donorId: c.donorId, choice: "A" }))); return f.length === 1 && f[0].size === 20; });

/* vote buying: a history that can't be read to the end is said out loud */
const busyLedger = (pagesOfNoise, { stuck = false, down = [] } = {}) => ({ request: async q => { if (q.command === "account_info") return { result: { account_data: {} } }; if (q.command === "account_objects") return { result: { account_objects: [] } };
  if (q.command !== "account_tx") throw new Error("not mocked"); if (down.includes(q.account)) throw new Error("server error");
  if (!voters.includes(q.account)) return { result: { transactions: [] } };
  const page = q.marker ? q.marker.p : 0; if (stuck) return { result: { transactions: [], marker: { p: 1 } } };
  if (page < pagesOfNoise) return { result: { transactions: Array.from({ length: 200 }, () => payTx(W().address, q.account, voteAt + 20 * DAY)), marker: { p: page + 1 } } };
  return { result: { transactions: [payTx(payer, q.account, voteAt + DAY)] } }; } });
const names = f => f.find(x => x.reason === "history_incomplete");
await attack("vote buying", "Each voter's bribe sits under 2,100 newer payments (past the old 10-page limit): the shared payer raises nothing", async () => { const f = await card.flagVoteSelling(busyLedger(11), ballots.slice(0, 5), { voteAtMs: voteAt }); return !f.some(x => x.reason === "common_payer" && x.account === payer) && !names(f); });
await attack("vote buying", "The bribes sit under more history than the check will ever read, and the result looks clean", async () => { const two = ballots.slice(0, 2), f = await card.flagVoteSelling(busyLedger(60), two, { voteAtMs: voteAt }); return !(names(f) && names(f).voters.length === 2); });
await attack("vote buying", "The server answers every history page with nothing and 'there is more': the check never ends, or passes the voters as clean", async () => { const f = await Promise.race([card.flagVoteSelling(busyLedger(0, { stuck: true }), ballots.slice(0, 2), { voteAtMs: voteAt }), new Promise(r => setTimeout(() => r(null), 4000))]); return !f || !names(f); });
await attack("vote buying", "The server fails for one voter's history and that voter is silently passed as clean", async () => { const f = await card.flagVoteSelling(busyLedger(0, { down: [voters[0]] }), ballots, { voteAtMs: voteAt }); return !(names(f) && names(f).voters.includes(voters[0])); });
await attack("vote buying", "A payment whose time the server left out is dropped instead of being looked at", async () => { const L = { request: async q => q.command === "account_tx" ? { result: { transactions: voters.includes(q.account) ? [{ tx_json: { TransactionType: "Payment", Account: payer, Destination: q.account }, meta: { TransactionResult: "tesSUCCESS" } }] : [] } } : q.command === "account_info" ? { result: { account_data: {} } } : { result: { account_objects: [] } } };
  return !(await card.flagVoteSelling(L, ballots, { voteAtMs: voteAt })).some(x => x.reason === "common_payer" && x.account === payer); });
await control("Quiet voters with nothing in common: no flags at all, and no 'incomplete' note", async () => { const L = { request: async q => q.command === "account_tx" ? { result: { transactions: [payTx(W().address, q.account, voteAt + DAY)] } } : q.command === "account_info" ? { result: { account_data: {} } } : { result: { account_objects: [] } } };
  return (await card.flagVoteSelling(L, ballots, { voteAtMs: voteAt })).length === 0; });

const t = results.filter(v => v !== "BLOCKED").length, b = controls.filter(x => !x).length;
console.log(`\n${results.length} round-84 card attacks: ${results.length - t} blocked, ${t} got through · ${controls.length} honest checks: ${controls.length - b} work`);
process.exit(t || b ? 1 : 0);
