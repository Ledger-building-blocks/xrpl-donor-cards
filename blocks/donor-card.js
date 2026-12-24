/* Donor receipts, donor card and verified-donor credential
   - Receipt NFT: one per gift, non-transferable, issued as a zero-price offer the donor must ACCEPT
     (accepting proves they control the wallet).
   - Donor card: one per donor, non-transferable, issuer-burnable (revocable for fraud) and mutable
     (DynamicNFT, NFTokenModify) so the running total and voting status update in place.
   - KYC credential (XLS-70): a verification provider writes "verified" to the donor's wallet; the donor accepts.
     Holds a hashed ID only, never a name. Votes should count only from wallets with a valid credential.
   The issuer never holds donor keys: every donor-side step is signed by the donor's own wallet.

   Card rules (enforced by the helpers at the bottom of this file):
   - One active card per verified person: cards are keyed by a SALTED donor ID made by the KYC provider,
     so ten wallets still mean one card, and the ID can't be traced back to a person by guessing.
   - Lost or stolen wallet: the donor re-verifies, the old card is burned with a reason on the ledger, and a new card
     with the same running total goes to the new wallet. The burned card stops counting immediately.
   - Chargebacks and refunds lower the card total and can remove vote eligibility.
   - Votes are tallied against the eligibility snapshot; a card revoked after the snapshot has its vote thrown out.
   - Every revocation posts its reason and an appeal deadline on the ledger. Nobody loses a card silently.
   - Cards don't pass to heirs; an inactive card simply stays as a record. */
// SPDX-License-Identifier: Apache-2.0
// Part of XRPL Building Blocks (open tools for transparent organizations on the XRP Ledger). Standalone: copy this one file.
// Needs: npm install xrpl   (tested with xrpl 5.4.0). Works in Node 18+ and modern browsers.
import * as xrpl from "xrpl";

/** Most a transaction may pay in fees (0.5 XRP); normal fees are about 0.00001 XRP. */
export const MAX_FEE_DROPS = 500000;
/* An error from a submit is only a claim about what happened. Before anyone retries a payment, the validated ledger is
   asked about this exact transaction. Found there: that result is the answer, whatever the error said (the xrpl
   library reports "LastLedgerSequence passed" without looking the transaction up, and it can have landed in the very
   last ledger it was allowed in). Not found, and a validated ledger is already past its last ledger: it can never
   apply (e.notApplied). A "tem" refusal is malformed and no server will ever apply it. Anything else is unknown,
   and says so with the hash to look up. */
async function afterError(client, hash, lastLedger, e) {
  const look = async () => { try { const t = await client.request({ command: "tx", transaction: hash });
    if (t && t.result && t.result.validated === true && t.result.meta && typeof t.result.meta.TransactionResult === "string") return { result: { ...t.result, hash } }; } catch (_) {} return null; };
  const found = await look(); if (found) return found;
  let passed = false;
  try { const l = await client.request({ command: "ledger", ledger_index: "validated" }), idx = Number(l.result.ledger_index ?? (l.result.ledger && l.result.ledger.ledger_index));
    passed = l.result.validated === true && Number.isSafeInteger(lastLedger) && Number.isSafeInteger(idx) && idx > lastLedger; } catch (_) {}
  if (passed) { const late = await look(); if (late) return late; e.notApplied = true; throw e; }
  if (/(^|[^A-Za-z])tem[A-Z_]{3,}\b/.test(String(e.message))) { e.notApplied = true; throw e; }
  e.unknownOutcome = true; e.hash = hash;
  e.message += ` (transaction ${hash} may or may not have gone through: look it up before retrying)`; throw e;
}
/** Autofill, sign, submit and wait; throws unless the result is tesSUCCESS. */
async function submit(client, wallet, tx) {
  // anything that fails before the transaction is sent is marked neverSent, so callers know nothing reached the ledger
  let prepared; try { prepared = await client.autofill(tx); } catch (e) { const err = e instanceof Error ? e : new Error(String(e)); err.neverSent = true; throw err; }
  // a congested network or a lying server can ask for a huge fee: refuse above the limit instead of paying it
  if (!(/^\d{1,12}$/.test(String(prepared.Fee)) && Number(prepared.Fee) <= MAX_FEE_DROPS)) { const err = new Error(`fee ${prepared.Fee} drops is above the ${MAX_FEE_DROPS}-drop limit: the network is congested or the server is misbehaving; try again later`); err.neverSent = true; throw err; }
  const signed = wallet.sign(prepared);
  let res;
  try { res = await client.submitAndWait(signed.tx_blob); }
  catch (e) { res = await afterError(client, signed.hash, prepared.LastLedgerSequence, e); }   // an error is only a claim: ask the validated ledger
  if (!res || !res.result || res.result.validated !== true || !res.result.meta) {   // not from a validated ledger: not final
    const e = new Error(`transaction ${signed.hash} has no validated result yet (it may or may not have gone through: look it up before retrying)`); e.unknownOutcome = true; e.hash = signed.hash; throw e; }
  const code = res.result.meta.TransactionResult;
  if (code !== "tesSUCCESS") throw new Error(code);
  return res.result;
}
export const TF_BURNABLE = 0x00000001, TF_MUTABLE = 0x00000010;
export const TAXON_RECEIPT = 7002, TAXON_CARD = 7003;
const RIPPLE_EPOCH = 946684800, LSF_ACCEPTED = 0x00010000;
const uri = obj => { const h = xrpl.convertStringToHex(JSON.stringify(obj)); if (h.length > 512) throw new Error("URI over 256 bytes"); return h; };

/** Issue an NFT to the donor as a zero-price sell offer, then the donor accepts it. */
async function giveTo(client, issuer, donor, nftId) {
  const o = await submit(client, issuer, { TransactionType: "NFTokenCreateOffer", Account: issuer.address, NFTokenID: nftId,
    Amount: "0", Destination: donor.address, Flags: 1 });
  const offer = o.meta.offer_id || ((o.meta.AffectedNodes || []).map(n => n.CreatedNode).find(c => c && c.LedgerEntryType === "NFTokenOffer") || {}).LedgerIndex;
  const a = await submit(client, donor, { TransactionType: "NFTokenAcceptOffer", Account: donor.address, NFTokenSellOffer: offer });
  return a.hash;
}
/** DONOR SIDE: check an NFT offer before accepting it. Scam pages ask donors to "accept your donor card" with an
    offer that is really a SELL offer with a price, or a look-alike NFT from another account. Accept only if this
    returns ok. offerId comes from the page; everything checked is read from the ledger. */
export async function checkCardOffer(client, offerId, { issuer, donor, taxons = [TAXON_CARD, TAXON_RECEIPT] }) {
  const reasons = [];
  let o; try { o = (await client.request({ command: "ledger_entry", index: offerId, ledger_index: "validated" })).result.node; } catch (e) { return { ok: false, reasons: ["offer not found on the ledger"] }; }
  if (!o || o.LedgerEntryType !== "NFTokenOffer") return { ok: false, reasons: ["that isn't an NFT offer"] };
  if (!((o.Flags || 0) & 1)) reasons.push("this is a BUY offer: accepting it would sell something of yours");
  if (o.Amount !== "0") reasons.push(`this offer has a PRICE (${typeof o.Amount === "object" ? o.Amount.value + " " + o.Amount.currency : Number(o.Amount) / 1e6 + " XRP"}): a real donor card or receipt is always free`);
  if (o.Owner !== issuer) reasons.push(`offer comes from ${o.Owner}, not the official issuer ${issuer}`);
  if (o.Destination !== donor) reasons.push("offer isn't addressed to your wallet");
  const id = String(o.NFTokenID || "");
  if (!/^[0-9A-F]{64}$/i.test(id)) reasons.push("malformed NFT id");
  else {
    let nftIssuer = ""; try { nftIssuer = xrpl.encodeAccountID(xrpl.convertHexToBytes ? xrpl.convertHexToBytes(id.slice(8, 48)) : Uint8Array.from(id.slice(8, 48).match(/../g).map(h => parseInt(h, 16)))); } catch (_) {}
    if (nftIssuer !== issuer) reasons.push(`the NFT was made by ${nftIssuer || "an unknown account"}, not the official issuer`);
    const seq = parseInt(id.slice(56, 64), 16), taxon = (parseInt(id.slice(48, 56), 16) ^ ((Math.imul(384160001, seq) + 2459) >>> 0)) >>> 0;
    if (!taxons.includes(taxon)) reasons.push(`not a donor card or receipt (category ${taxon})`);
  }
  return { ok: reasons.length === 0, reasons };
}
/* A receipt is what a donor shows for a tax deduction, so it states only what the ledger (or the card processor)
   proves, once per gift:
   - method "ledger": giftTx is read from the ledger: validated, successful, a Payment from THIS donor to `org`; the
     receipt's usd can't exceed what was actually delivered (valueOf prices it; partial payments count as delivered)
   - method "card": only once the charge has SETTLED, with the processor's reference (card-testing bots push thousands
     of tiny charges with stolen cards, and chargebacks follow), and not below minUSD (default $5)
     This block can't see the card processor. Unless you pass chargeOf, the amount and "settled" for a card gift are
     what YOUR server says they are, so only call this from the server that holds the processor's records. Pass
     chargeOf (async processorRef => ({ settled, usd }), read from the processor) and the receipt is checked against
     it, the way valueOf checks a ledger gift. (Outside review, Dec 24: a $10,000 receipt for a $5 charge passed.)
   - issued: your database's set of gifts already receipted (giftTx hash or "card:" + processorRef); required */
export const RECEIPT_MIN_USD = 5;
export async function mintReceipt(client, issuer, donor, { hashedId, usd, giftTx, method, org, valueOf, issued, settled, processorRef, chargeOf, minUSD = RECEIPT_MIN_USD }) {
  if (!(issued instanceof Set)) throw new Error("pass `issued` (the gifts already receipted) so one gift can't get two receipts");
  if (!(Number.isFinite(usd) && usd >= minUSD)) throw new Error(`receipts start at $${minUSD}`);
  let key;
  if (method === "ledger") {
    if (!/^[0-9A-F]{64}$/i.test(String(giftTx || ""))) throw new Error("a ledger gift's receipt needs the gift's transaction hash");
    if (!org || typeof valueOf !== "function") throw new Error("pass `org` (your receiving account) and `valueOf` (prices) to check the gift");
    const r = (await client.request({ command: "tx", transaction: giftTx })).result || {}, t = r.tx_json || r;
    if (!r.validated) throw new Error("the gift isn't validated on the ledger yet");
    if (!r.meta || r.meta.TransactionResult !== "tesSUCCESS") throw new Error("the gift transaction failed on the ledger");
    if (t.TransactionType !== "Payment" || t.Account !== donor.address || t.Destination !== org) throw new Error("that transaction isn't a payment from this donor to the organization");
    const delivered = r.meta.delivered_amount;
    if (delivered == null || delivered === "unavailable") throw new Error("the ledger doesn't say how much the gift delivered");
    const worth = Number(await valueOf(delivered));
    if (!(worth > 0) || usd > worth * 1.01) throw new Error(`the gift delivered about $${(worth || 0).toFixed(2)}; a receipt can't say $${usd}`);
    key = giftTx.toUpperCase();
  } else if (method === "card") {
    if (!processorRef) throw new Error("a card gift's receipt needs the payment processor's reference for the charge");
    if (settled !== true) throw new Error("the card charge hasn't settled yet (stolen-card tests and chargebacks come before settlement)");
    if (chargeOf !== undefined) {
      if (typeof chargeOf !== "function") throw new Error("chargeOf must be a function that reads the charge from the processor");
      const ch = await chargeOf(processorRef);
      if (!ch || ch.settled !== true) throw new Error("the processor doesn't show this charge as settled");
      if (!(typeof ch.usd === "number" && Number.isFinite(ch.usd) && ch.usd > 0) || usd > ch.usd + 0.005) throw new Error(`the processor shows a charge of $${ch && typeof ch.usd === "number" && Number.isFinite(ch.usd) ? ch.usd.toFixed(2) : "?"}; a receipt can't say $${usd}`);
    }
    key = giftRefKey("card", processorRef);   // one spelling per charge: "ch_1" and "ch_1" plus an invisible character are the same charge (outside review, Dec 24)
  } else throw new Error('say how the gift was made: method "ledger" or "card"');
  if (issued.has(key)) throw new Error("this gift already has a receipt");
  issued.add(key);   // reserved before minting, so two requests at once can't both pass
  /* Outside review (Dec 24), two faults in when the reservation is given back:
     - a refusal BEFORE anything was sent (the fee limit, a failed autofill) kept the reservation forever, so the gift
       could never get its receipt and every retry said "already has a receipt";
     - a failure AFTER the mint (handing the receipt over) gave the reservation back, so a retry minted a SECOND
       receipt for one gift. Now: given back only when the mint itself certainly did not happen; once the receipt
       exists it stays reserved, and the error carries the receipt's id so the handover alone can be retried. */
  let m;
  try { m = await submit(client, issuer, { TransactionType: "NFTokenMint", Account: issuer.address,
      URI: uri({ t: "receipt", h: hashedId, usd, d: new Date().toISOString().slice(0, 10), tx: method === "ledger" ? key.slice(0, 16) : "card" }),
      NFTokenTaxon: TAXON_RECEIPT, Flags: 0 }); }
  catch (e) { if (e && (e.neverSent === true || /^te[cfm][A-Z_]/.test(e.message))) issued.delete(key); throw e; }
  const id = m.meta.nftoken_id;
  try { return { nftId: id, acceptHash: await giveTo(client, issuer, donor, id) }; }
  catch (e) { const err = new Error(`the receipt was minted (${id}) but handing it to the donor failed: ${e && e.message}. Do not mint again: offer this receipt again with offerReceipt`); err.nftId = id; err.receiptMinted = true; throw err; }
}
/** Offer an already-minted receipt to its donor again (after mintReceipt reported that the handover failed). */
export async function offerReceipt(client, issuer, donor, nftId) {
  if (!/^[0-9A-F]{64}$/i.test(String(nftId || ""))) throw new Error("offerReceipt needs the receipt's id");
  return { nftId, acceptHash: await giveTo(client, issuer, donor, nftId) };
}
export async function mintCard(client, issuer, donor, card) {
  let m, mutable = true;
  try { m = await submit(client, issuer, { TransactionType: "NFTokenMint", Account: issuer.address, URI: uri(card), NFTokenTaxon: TAXON_CARD, Flags: TF_BURNABLE | TF_MUTABLE }); }
  catch (e) {   // retry without the mutable flag ONLY if the ledger definitely refused the first mint (a tem code: never applied);
    // after a timeout the first card may exist, and a second mint would make two cards
    if (!/^tem[A-Z_]+$/.test(String(e.message))) throw e;
    mutable = false; m = await submit(client, issuer, { TransactionType: "NFTokenMint", Account: issuer.address, URI: uri(card), NFTokenTaxon: TAXON_CARD, Flags: TF_BURNABLE }); }
  const id = m.meta.nftoken_id; return { nftId: id, mutable, acceptHash: await giveTo(client, issuer, donor, id) };
}
export async function updateCard(client, issuer, donorAddress, nftId, card) {
  return (await submit(client, issuer, { TransactionType: "NFTokenModify", Account: issuer.address, Owner: donorAddress, NFTokenID: nftId, URI: uri(card) })).hash;
}
export async function revokeCard(client, issuer, donorAddress, nftId) {
  return (await submit(client, issuer, { TransactionType: "NFTokenBurn", Account: issuer.address, Owner: donorAddress, NFTokenID: nftId })).hash;
}

/* ---- KYC credential ---- */
export const credType = (name = "KYC-v1") => xrpl.convertStringToHex(name);
export async function issueCredential(client, kycIssuer, donor, { type = credType(), hashedId, validDays = 365 }) {
  const exp = Math.floor(Date.now() / 1000) - RIPPLE_EPOCH + validDays * 86400;
  const c = await submit(client, kycIssuer, { TransactionType: "CredentialCreate", Account: kycIssuer.address, Subject: donor.address,
    CredentialType: type, Expiration: exp, URI: xrpl.convertStringToHex("kyc:" + String(hashedId).slice(0, 16)) });
  const a = await submit(client, donor, { TransactionType: "CredentialAccept", Account: donor.address, Issuer: kycIssuer.address, CredentialType: type });
  return { createHash: c.hash, acceptHash: a.hash, expiration: exp };
}
/** True only if the credential exists, was accepted by the subject, and hasn't expired. */
export async function hasValidCredential(client, { subject, issuer, type = credType() }) {
  try {
    const r = await client.request({ command: "ledger_entry", credential: { subject, issuer, credential_type: type }, ledger_index: "validated" });
    const n = r.result.node; if (!n) return false;
    return (Number(n.Flags) & LSF_ACCEPTED) !== 0 && (!n.Expiration || n.Expiration > Math.floor(Date.now() / 1000) - RIPPLE_EPOCH);
  } catch (_) { return false; }
}
export async function deleteCredential(client, kycIssuer, { subject, type = credType() }) {
  return (await submit(client, kycIssuer, { TransactionType: "CredentialDelete", Account: kycIssuer.address, Subject: subject, CredentialType: type })).hash;
}

/* ---------------- card rules ---------------- */
const enc = new TextEncoder();
async function sha256Hex(str) { const d = await globalThis.crypto.subtle.digest("SHA-256", enc.encode(str)); return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join("").toUpperCase(); }
/** Run by the KYC provider only. The salt is the provider's secret; without it the ID can't be reversed by guessing names. */
/* Keyed to the verified government ID number and birth date, never the spelling of a name: "Ann" and "Anne" with the
   same ID are the same person. (Name-only matching is kept only as a fallback when no ID number is available.) */
const INVISIBLE_ID = /[\p{Cf}\p{Zl}\p{Zp}]/gu;
export async function saltedDonorId(providerSalt, { legalName, birthDate, govIdLast4, govIdNumber, govIdCountry = "US" }) {
  if (!providerSalt || providerSalt.length < 32 || new Set(String(providerSalt)).size < 12) throw new Error("provider salt must be a long, random secret (32+ characters, not a repeated pattern)");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(birthDate || ""))) throw new Error("birth date must be written YYYY-MM-DD (one spelling per person)");
  if (govIdNumber != null) { const id = String(govIdNumber).normalize("NFKC").replace(/[\s-]+/g, "");
    if (!/^[A-Za-z0-9]+$/.test(id)) throw new Error("ID number may only contain letters A–Z and digits (look-alike characters are refused)"); }
  const n = v => String(v || "").trim().toLowerCase().replace(/[\s-]+/g, "");
  const norm = govIdNumber ? ["id", n(govIdCountry), n(String(govIdNumber).normalize("NFKC")), n(birthDate)].join("|")   // full-width digits = normal digits
                           // fallback: one spelling per name too. Full-width letters, hyphens, apostrophes, dots and spacing no
                           // longer split one person into two ("Anne-Marie" and "Anne Marie"). Outside review, Dec 24.
                           : [legalName, birthDate, govIdLast4].map(v => String(v || "").normalize("NFKC").replace(INVISIBLE_ID, " ").trim().toLowerCase().replace(/[\s\-‐-―'’.,]+/g, " ").trim()).join("|");
  return sha256Hex(providerSalt + "|" + norm);
}
/** In-memory registry of active cards by donor ID (persist it however you like; the ledger is the source of truth). */
export function createCardRegistry() { return new Map(); }
/* a donor ID is text. 123 and "123" used to be two people, so one person could hold two cards (outside review, Dec 24). */
const donorKey = id => { if (typeof id !== "string" || !id || id !== id.normalize("NFKC").replace(/[\p{Cf}\p{Zl}\p{Zp}\s]/gu, "")) throw new Error("a donor ID must be text with no spaces or invisible characters (use saltedDonorId)"); return id; };
export function registerCard(reg, donorId, { address, nftId, totalUSD = 0, appealApproved = false }) {
  donorKey(donorId);
  if (!(typeof totalUSD === "number" && Number.isFinite(totalUSD) && totalUSD >= 0)) throw new Error("a card's starting total must be a number, zero or more");
  const cur = reg.get(donorId);
  if (cur && !cur.revoked) throw new Error("this person already has an active card; use replaceCard for a new wallet");
  if (cur && cur.revoked && !/^wallet replaced/.test(cur.reason || "") && appealApproved !== true) throw new Error(`card was revoked (${cur.reason || "no reason recorded"}); a new card needs an approved appeal`);
  // a lump totalUSD has no dates, so it can't prove the money cleared: it never counts toward voting on its own
  reg.set(donorId, { address, nftId, totalUSD, gifts: [], revoked: false, history: cur ? [...cur.history, cur] : [] });
  return reg.get(donorId);
}
export const VOTE_MIN_USD = 250;
/* Card money can be pulled back (chargebacks) for months, so it only counts toward VOTING once it has cleared.
   Gifts made on the ledger are final and count right away. (Beanstalk, Apr 2022: power held for a moment passed a vote
   that drained the treasury. Here that would be card gifts made before the snapshot and charged back after the payout.) */
export const CARD_CLEAR_DAYS = 120;
/** Record one gift. method: "ledger" (final) or "card" (counts for voting after CARD_CLEAR_DAYS). ref: the gift's
    ledger transaction hash or card charge id; each can be counted only once in a registry. */
const giftRefs = new WeakMap();   // per registry: every gift reference already counted (one gift, one donor, once)
/* One spelling per reference, so a gift can't be counted twice as "ABC" and "ABC\u200B": invisible characters and
   spaces are removed; a ledger reference must be exactly a 64-character transaction hash (no "0x"), compared in upper
   case; a card charge id keeps its case, because processors' ids are case-sensitive ("ch_aB1" and "ch_Ab1" differ). */
const INVISIBLE = /[\p{Cf}\p{Zl}\p{Zp}\s]/gu;
export function giftRefKey(method, ref) {
  const r = String(ref ?? "").normalize("NFKC").replace(INVISIBLE, "");
  if (!r) throw new Error("a gift needs its reference (the ledger transaction hash or the card charge id), so it can't be counted twice");
  if (method === "ledger") { if (!/^[0-9A-Fa-f]{64}$/.test(r)) throw new Error("a ledger gift's reference must be its 64-character transaction hash"); return "ledger:" + r.toUpperCase(); }
  return method + ":" + r;
}
/* Outside review (Dec 24), three holes here:
   - A card gift's 120-day clearing clock ran from the date the caller GAVE, and that date was only checked for being
     in the future. A charge entered today as "from 200 days ago" cleared at once and could vote. The clock now also
     counts from when the gift was RECORDED here (this registry's own clock), unless the caller states that the
     processor confirmed the charge date: { dateVerified: CHARGE_DATE_VERIFIED } (for importing old, settled gifts).
   - A revoked card kept collecting gifts.
   - A registry rebuilt by hand from saved data had no memory of which gifts were already counted, so every gift could
     be counted again. The memory is now rebuilt from the registry itself the first time it is needed. */
export const CHARGE_DATE_VERIFIED = "the processor confirmed this charge date";
export function addGift(reg, donorId, { usd, atMs, method, ref }, { dateVerified } = {}) {
  const c = reg.get(donorId); if (!c) throw new Error("no card");
  if (c.revoked) throw new Error("this card is revoked: it can't take new gifts");
  if (method !== "ledger" && method !== "card") throw new Error('gift method must be "ledger" or "card"');
  if (!giftRefs.has(reg)) restoreGiftRefs(reg);
  const refs = giftRefs.get(reg);
  const key = giftRefKey(method, ref);
  if (refs.has(key)) throw new Error("this gift is already counted (for this or another donor)");
  if (!(Number.isFinite(usd) && usd > 0)) throw new Error("a gift must be a positive amount");
  if (!(typeof atMs === "number" && Number.isFinite(atMs) && atMs > 0) || atMs > Date.now() + 5 * 60e3) throw new Error("gift date is missing or in the future");
  if (dateVerified !== undefined && dateVerified !== CHARGE_DATE_VERIFIED) throw new Error(`dateVerified can only be the exact words "${CHARGE_DATE_VERIFIED}"`);
  refs.add(key); (c.gifts = c.gifts || []).push({ usd, atMs, method, ref: key.slice(method.length + 1), ...(method === "card" && !dateVerified ? { recordedMs: Date.now() } : {}) }); c.totalUSD = +((c.totalUSD || 0) + usd).toFixed(2);
  return c;
}
/** What counts toward the voting minimum right now: cleared gifts, minus any refunds and chargebacks. */
/* untilMs: only gifts made up to this moment count (pass the snapshot time, so power bought during a vote doesn't). */
export function votingUSD(c, nowMs = Date.now(), clearDays = CARD_CLEAR_DAYS, untilMs = Infinity) {
  // a card gift clears clearDays after the LATER of its charge date and the moment it was recorded here
  const cleared = (c.gifts || []).reduce((s, g) => s + (g.atMs <= untilMs && (g.method === "ledger" || g.method === "card" && nowMs - Math.max(g.atMs, Number.isFinite(g.recordedMs) ? g.recordedMs : g.atMs) >= clearDays * 86400e3) ? g.usd : 0), 0);
  // refunds and chargebacks: tracked on their own, so an imported lump total can't hide them
  const pulledBack = Math.max(c.pulledBackUSD || 0, (c.gifts || []).reduce((s, g) => s + g.usd, 0) - (c.totalUSD || 0));
  return Math.max(0, +(cleared - Math.max(0, pulledBack)).toFixed(2));
}
/** A refund or chargeback lowers the total; returns whether the card is still vote-eligible. */
export function applyChargeback(reg, donorId, usd, voteMinUSD = VOTE_MIN_USD) {
  const c = reg.get(donorId); if (!c) throw new Error("no card");
  if (!(Number.isFinite(usd) && usd > 0)) throw new Error("a refund or chargeback must be a positive amount");
  c.totalUSD = Math.max(0, +(c.totalUSD - usd).toFixed(2)); c.pulledBackUSD = +((c.pulledBackUSD || 0) + usd).toFixed(2);
  // one meaning of "eligible": the same cleared-gifts figure the count uses, never the lump total (outside review, Dec 24)
  return { totalUSD: c.totalUSD, eligible: !c.revoked && votingUSD(c) >= voteMinUSD };
}
const revokeMemo = (reason, appealDays) => [{ Memo: { MemoData: xrpl.convertStringToHex(JSON.stringify({ t: "card-revoke", r: reason,
  appealUntil: new Date(Date.now() + appealDays * 86400e3).toISOString().slice(0, 10) })) } }];
/** Revoke for fraud or error: burns the card with the reason and appeal deadline written on the ledger. */
export async function revokeWithReason(client, issuer, reg, donorId, { reason, appealDays = 30 }) {
  const c = reg.get(donorId); if (!c || c.revoked) throw new Error("no active card");
  if (!reason) throw new Error("a revocation must state its reason");
  const r = await submit(client, issuer, { TransactionType: "NFTokenBurn", Account: issuer.address, Owner: c.address, NFTokenID: c.nftId, Memos: revokeMemo(reason, appealDays) });
  c.revoked = true; c.revokedAt = Date.now(); c.reason = reason;
  return r.hash;
}
/** Lost or stolen wallet: after the donor re-verifies, burn the old card and issue a new one with the same total. */
/* The new wallet must hold a valid KYC credential from kycIssuer that names THIS person (its URI carries the start of
   their donor ID), so nobody can move someone else's card, total and vote to their own wallet. */
/* Outside review (Dec 24): registerCard refuses a new card after a fraud revocation unless an appeal was approved, but
   this path never read why the old card was revoked. A donor revoked for fraud could "replace" the card and be back.
   The same appeal rule now applies here. */
export async function replaceCard(client, issuer, reg, donorId, newDonorWallet, cardFields = {}, { kycIssuer, type = credType(), appealApproved = false } = {}) {
  const old = reg.get(donorId); if (!old) throw new Error("no card on record for this person");
  if (old.revoked && !/^wallet replaced/.test(old.reason || "") && appealApproved !== true) throw new Error(`card was revoked (${old.reason || "no reason recorded"}); a new card needs an approved appeal`);
  if (!kycIssuer) throw new Error("replaceCard needs the KYC issuer, so the new wallet's re-verification can be checked");
  let node = null; try { node = (await client.request({ command: "ledger_entry", credential: { subject: newDonorWallet.address, issuer: kycIssuer, credential_type: type }, ledger_index: "validated" })).result.node; } catch (_) {}
  const fresh = node && (Number(node.Flags) & LSF_ACCEPTED) && (!node.Expiration || node.Expiration > Math.floor(Date.now() / 1000) - RIPPLE_EPOCH);
  let who = ""; try { who = xrpl.convertHexToString(node.URI || ""); } catch (_) {}
  if (!fresh || who !== "kyc:" + String(donorId).slice(0, 16)) throw new Error("the new wallet hasn't been re-verified as this donor (no matching KYC credential)");
  if (!old.revoked) await revokeWithReason(client, issuer, reg, donorId, { reason: "wallet replaced by owner after re-verification", appealDays: 0 });
  const minted = await mintCard(client, issuer, newDonorWallet, { t: "card", tot: old.totalUSD, ...cardFields });
  reg.set(donorId, { address: newDonorWallet.address, nftId: minted.nftId, totalUSD: old.totalUSD, pulledBackUSD: old.pulledBackUSD || 0, gifts: [...(old.gifts || [])], revoked: false, history: [...old.history, old] });
  return minted;
}
/** Count votes: only cards in the snapshot, still active at count time, one vote per donor ID. */
/* snapshotMs (required): when the voter list was frozen. Only gifts made by then count toward the minimum, so voting
   power can't be bought during the vote. nowMs can't be in the future (that would make card gifts look cleared). */
export function tallyVotes(votes, snapshotIds, reg, { ballot, voteMinUSD = VOTE_MIN_USD, nowMs = Date.now(), cardClearDays = CARD_CLEAR_DAYS, snapshotMs } = {}) {
  if (!Number.isFinite(snapshotMs)) throw new Error("say when the snapshot was taken (snapshotMs): only gifts made by then count toward voting");
  if (!(Number.isFinite(nowMs) && nowMs <= Date.now() + 5 * 60e3)) throw new Error("the count's clock can't be in the future");
  // outside review (Dec 24): these two could still be loosened. A minimum of 0 let a $1 donor vote, and a snapshot set
  // a year ahead counted gifts made during the vote. Settings may only be made stricter than the defaults.
  if (!(typeof voteMinUSD === "number" && Number.isFinite(voteMinUSD) && voteMinUSD >= VOTE_MIN_USD)) throw new Error(`the voting minimum can be raised but not set below $${VOTE_MIN_USD}`);
  if (!(snapshotMs > 0 && snapshotMs <= nowMs)) throw new Error("the snapshot can't be later than the count");
  if (!(snapshotIds instanceof Set)) throw new Error("pass the snapshot as a Set of donor IDs");
  if (!(Number.isFinite(cardClearDays) && cardClearDays >= CARD_CLEAR_DAYS)) throw new Error(`card gifts must clear for at least ${CARD_CLEAR_DAYS} days before they count toward voting`);
  const allowed = ballot ? new Set(ballot) : null;   // pass the ballot so write-in or junk choices can't be counted
  const counted = new Map(), rejected = [];
  for (const v of votes) {
    const card = reg.get(v.donorId);
    if (allowed && !allowed.has(v.choice)) rejected.push({ ...v, why: "not an option on the ballot" });
    else if (!snapshotIds.has(v.donorId)) rejected.push({ ...v, why: "not eligible at the snapshot" });
    else if (!card || card.revoked) rejected.push({ ...v, why: "card revoked before the count" });
    else if (card.address !== v.address) rejected.push({ ...v, why: "vote came from a replaced wallet" });
    else if (!(votingUSD(card, nowMs, cardClearDays, snapshotMs) >= voteMinUSD)) { rejected.push({ ...v, why: "below the voting minimum (counting only cleared gifts, after refunds)" }); counted.delete(v.donorId); }
    else counted.set(v.donorId, v.choice);                     // last vote per person wins; one person, one vote
  }
  const totals = Object.create(null); for (const c of counted.values()) totals[c] = (totals[c] || 0) + 1;   // choices are voters' own words: no built-in names
  return { totals: Object.fromEntries(Object.entries(totals)), counted: counted.size, rejected };   // a normal object again; "__proto__" stays a plain entry
}

/** Vote-buying / stolen-identity signal: many cards created close together that all vote the same way.
    cards: [{ donorId, createdMs }], votes: [{ donorId, choice }]. Returns groups that need human review. */
export function flagVoteClusters(cards, votes, { windowHours = 48, minGroup = 20, sameShare = 0.9,
  longer = [{ windowHours: 7 * 24, minGroup: 40, sameShare: 0.8 }, { windowHours: 30 * 24, minGroup: 80, sameShare: 0.8 }] } = {}) {
  // a ring that stays just under the 48-hour alarm still shows up over a week or a month
  const all = [{ windowHours, minGroup, sameShare }, ...longer].flatMap(w => clustersIn(cards, votes, w));
  all.sort((a, b) => a.fromMs - b.fromMs);
  const merged = [];
  for (const f of all) { const last = merged[merged.length - 1];
    if (last && f.fromMs <= last.toMs && f.choice === last.choice) Object.assign(last, { toMs: Math.max(last.toMs, f.toMs), size: Math.max(last.size, f.size), share: Math.max(last.share, f.share) });
    else merged.push({ ...f }); }
  return merged;   // "needs review", never automatic removal
}
/** Vote buying (LobbyFi 2025 ran an open market for DAO votes; bribe sites pay voters on-chain). Old, real donors can
    sell their vote, so the new-card alarm above can't see it. This reads each voter's wallet and flags, for review:
    - several voters whose wallets are controlled by the same outside key (regular key) or signer
    - several voters paid by the same account in the weeks around the vote (and, with traceFunders, by accounts that
      were all funded by the same account)
    ignore: your own accounts (card issuer, receipts); exchanges: big exchange wallets (they pay everyone). */
const SELL_PAGES = 50;   // 10,000 transactions per voter
export async function flagVoteSelling(client, votes, { voteAtMs, windowDays = 14, minShared = 5, ignore = [], exchanges = [], traceFunders = false } = {}) {
  if (!Number.isFinite(voteAtMs)) throw new Error("flagVoteSelling needs voteAtMs (when the vote happened)");
  const skip = new Set([...ignore, ...exchanges]), lo = voteAtMs - windowDays * 86400e3, hi = voteAtMs + windowDays * 86400e3;
  const byKey = Object.create(null), bySigner = Object.create(null), byPayer = Object.create(null), add = (m, k, v) => { (m[k] = m[k] || new Set()).add(v); };
  const incoming = async (acct, from = -Infinity, to = Infinity) => {
    const out = []; let marker, pages = 0; const seenMarkers = new Set();
    do { const r = (await client.request({ command: "account_tx", account: acct, limit: 200, marker })).result;
      for (const t of r.transactions || []) { const tx = t.tx_json || t.tx || {}, ms = (tx.date + RIPPLE_EPOCH) * 1000;
        // a payment with no readable time is kept (it may be inside the window), never silently dropped
        if (tx.TransactionType === "Payment" && tx.Destination === acct && t.meta && t.meta.TransactionResult === "tesSUCCESS" && !(ms < from) && !(ms > to)) out.push({ from: tx.Account, ms }); }
      marker = r.marker; if (marker) { const k = JSON.stringify(marker); if (seenMarkers.has(k) || !(r.transactions || []).length) { out.cut = true; break; } seenMarkers.add(k); }
    } while (marker && ++pages < SELL_PAGES);
    if (marker) out.cut = true;   // the history didn't end: what was read is not the whole story
    return out; };
  const unread = new Set();   // voters whose wallets couldn't be read to the end: reported, never passed as clean
  for (const v of votes) {
    const a = v.address;
    try { const d = (await client.request({ command: "account_info", account: a, ledger_index: "validated" })).result.account_data; if (d.RegularKey) add(byKey, d.RegularKey, a); } catch (_) {}
    try { for (const o of (await client.request({ command: "account_objects", account: a, type: "signer_list", ledger_index: "validated" })).result.account_objects || [])
      for (const e of o.SignerEntries || []) add(bySigner, e.SignerEntry.Account, a); } catch (_) {}
    try { const inc = await incoming(a, lo, hi); if (inc.cut) unread.add(a); for (const p of inc) if (!skip.has(p.from)) add(byPayer, p.from, a); } catch (_) { unread.add(a); }
  }
  const flags = [], big = (m, kind, what) => { for (const [k, s] of Object.entries(m)) if (s.size >= minShared) flags.push({ reason: kind, account: k, voters: [...s], detail: what(k, s.size) }); };
  big(byKey, "shared_control_key", (k, n) => `${n} voters' wallets can be signed for by the same key ${k}`);
  big(bySigner, "shared_signer", (k, n) => `${k} is a signer on ${n} voters' wallets`);
  big(byPayer, "common_payer", (k, n) => `${k} paid ${n} voters within ${windowDays} days of the vote`);
  if (traceFunders) {   // payers who each stay under the alarm, but were all funded by the same account
    const byFunder = Object.create(null);
    for (const [payer, s] of Object.entries(byPayer)) { if (s.size >= minShared) continue;
      let f = null; try { const inc = await incoming(payer); inc.sort((x, y) => x.ms - y.ms); f = inc.length ? inc[0].from : null; } catch (_) {}
      if (f && !skip.has(f)) for (const v of s) add(byFunder, f, v); }
    big(byFunder, "common_payer_funder", (k, n) => `${n} voters were paid by different accounts that were all funded by ${k}`);
  }
  // outside review (Dec 24): a busy voter's history was read for 10 pages and the rest treated as if it didn't exist,
  // so a bribe buried under newer traffic raised nothing. Wallets that couldn't be read to the end are now named.
  if (unread.size) flags.push({ reason: "history_incomplete", account: null, voters: [...unread], detail: `${unread.size} voter wallet(s) couldn't be read to the end (too much history, or the server failed): payments to them were not fully checked` });
  return flags;   // "needs review": a shared key can be an honest family or custodian, so a person decides
}
function clustersIn(cards, votes, { windowHours, minGroup, sameShare }) {
  // people are counted, not lines: a list that names one donor 20 times is one person, not a ring of 20 (outside review, Dec 24)
  const seenDonor = new Set(), once = cards.filter(c => c && !seenDonor.has(c.donorId) && seenDonor.add(c.donorId));
  const choice = new Map(votes.map(v => [v.donorId, v.choice])), sorted = once.filter(c => choice.has(c.donorId) && Number.isFinite(c.createdMs)).sort((a, b) => a.createdMs - b.createdMs);
  // one pass with running counts (a flood of cards must not make this check hang): cnt = votes per choice in the
  // window, byCount = which choices have each count, so the leading choice is always known without recounting
  const flags = [], cnt = new Map(), byCount = new Map(); let i = 0, top = 0;
  const move = (c, d) => { const n = cnt.get(c) || 0, m = n + d; if (n) byCount.get(n).delete(c); if (m) { if (!byCount.has(m)) byCount.set(m, new Set()); byCount.get(m).add(c); cnt.set(c, m); } else cnt.delete(c);
    if (m > top) top = m; while (top > 0 && !(byCount.get(top) && byCount.get(top).size)) top--; };
  for (let j = 0; j < sorted.length; j++) {
    move(choice.get(sorted[j].donorId), +1);
    while (sorted[j].createdMs - sorted[i].createdMs > windowHours * 3600e3) { move(choice.get(sorted[i].donorId), -1); i++; }
    const size = j - i + 1;
    if (size >= minGroup && top / size >= sameShare) {
      const lead = byCount.get(top).values().next().value, last = flags[flags.length - 1], endMs = sorted[j].createdMs;
      if (last && sorted[i].createdMs <= last.toMs) Object.assign(last, { toMs: endMs, size: Math.max(last.size, size) });
      else flags.push({ fromMs: sorted[i].createdMs, toMs: endMs, size, choice: lead, share: +(top / size).toFixed(2) });
    }
  }
  return flags;
}

// Restore the per-registry gift index when opening a persistent snapshot.
export function restoreGiftRefs(registry) {
  const refs = new Set(), pending = [...registry.values()], seen = new Set();
  while (pending.length) {
    const card = pending.pop();
    if (seen.has(card)) continue;
    seen.add(card);
    for (const gift of card.gifts ?? []) refs.add(giftRefKey(gift.method, gift.ref));
    for (const previous of card.history ?? []) pending.push(previous);
  }
  giftRefs.set(registry, refs);
}
