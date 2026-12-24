# XRPL Donor Cards

[![tests](https://github.com/Ledger-building-blocks/xrpl-donor-cards/actions/workflows/test.yml/badge.svg)](https://github.com/Ledger-building-blocks/xrpl-donor-cards/actions/workflows/test.yml)

> **Status: Testnet only. Not audited.** These blocks have been attacked on purpose, many times, and every hole found was fixed and written up in the changelog. That is not a security audit, and no outside auditor has reviewed this code yet. Don't put real money through it.

Receipts and donor cards on the ledger: proof of what you gave, and one fair vote per verified person, without putting anyone's name on a public ledger.

## Why this exists

Donors usually get an email receipt and no say. On a ledger they can get more: a receipt nobody can quietly change, and a card that lets them vote on what a shared fund supports. But the moment voting power exists, people try to buy it, fake it or borrow it. This add-on is the card system with those attacks already thought through.

## What's inside

`blocks/donor-card.js`:

- **Receipt NFTs** that state only what the ledger, or a settled card charge, proves. There's one receipt per gift and a minimum amount, so card-testing bots don't get receipts.
- **One dynamic donor card per person:** non-transferable, revocable with a published reason and an appeal date, and replaced (not duplicated) when a wallet is lost.
- **Salted donor IDs and a verification credential (XLS-70)** that shows "verified" without personal data.
- **Vote tallies that respect the snapshot.** Only gifts made by the snapshot count, card money counts only after it can't be charged back, refunds always come off, and every gift is counted once (a ledger gift by its transaction hash).
- **Flags for vote problems:** bursts of new cards voting the same way, and likely vote buying, such as shared control keys or one account paying many voters.
- **A check donors can run before accepting a card,** so a scam "free card" that is really a sell offer is caught.

## Quick start

```js
import * as card from "./blocks/donor-card.js";

const reg = card.createCardRegistry();
card.registerCard(reg, donorId, { address: donorWallet.address, nftId });
card.addGift(reg, donorId, { usd: 300, atMs: Date.now(), method: "ledger", ref: giftTxHash });
// a card gift counts toward voting 120 days after it is recorded here; for an old charge whose date the
// processor has confirmed, add { dateVerified: card.CHARGE_DATE_VERIFIED } as a last argument
const result = card.tallyVotes(votes, snapshotIds, reg, { ballot: ["Option A", "Option B"], snapshotMs });   // only gifts made by the snapshot count
```

## What you have to supply

`createCardRegistry()` keeps its records in memory. Nothing is written to disk for you.

- **Save the registry yourself** (a database or a file) and load it again on start-up. A program that restarts with an empty registry forgets who already holds a card, which gifts were counted and which cards were revoked.
- **One writer at a time.** Two programs working from separate copies can each issue a card to the same person.

## How it's been tested

`npm test`: **201 attacks, all blocked**, and 32 honest checks (vote buying, fake receipts, card testing). The full suite adds many more:

- Borrowed votes and stolen identities.
- Chargebacks after a vote.
- Special-name tricks.
- Random-input stress tests and a mutation sweep.

## Where this can go next

- Zero-knowledge proofs of eligibility.
- Better identity providers as XRPL credentials mature.
- Ranked or quadratic voting options.
- Receipts accepted directly by tax software.

## Part of XRPL Building Blocks

This add-on is one piece of [XRPL Building Blocks](https://github.com/Ledger-building-blocks/xrpl-building-blocks), open tools for putting real-world money flows on the XRP Ledger so anyone can follow a dollar. That repository has every add-on together, the full attack suite, a live Testnet demo, a Testnet test page and the threat model. The watchdog that reads the ledger for warning signs is [Ledger Watch](https://github.com/Ledger-watch/ledger-watch).

**Status:** this is the core, not the finished building. It's tested hard but not yet audited by an outside firm. Use it on Testnet first. Ideas, issues and forks are welcome.

## How this was built

This project was built with AI assistance: the code, tests and attack rounds were written with Anthropic's Claude, directed and reviewed by the maintainer. Every claim in this README is backed by a test you can run yourself with `npm test`. That's the point: you shouldn't have to trust who wrote it, only what the tests show.

## License

Apache-2.0. See `LICENSE`.

### Local persistence

Use the synchronous adapters in `blocks/file-store.js` on one POSIX host. Supply an absolute directory under a private, trusted parent. Each call may update a single string-keyed JSON record. Do network work separately. Creation uses exclusive open, updates use a synced temporary file and rename. Operations serialize and scan this small registry. After a crash, stop all writers and reconcile any lock, incomplete record or pending file before resuming. Keep backups. This adapter stores sensitive records in plaintext.
Call `withCards(dir, cards => registerCard(cards, donorId, details))`. Use the same wrapper for addGift and reads.
