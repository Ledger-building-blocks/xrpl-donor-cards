# Changelog

Every fix here was found by a round of deliberate attacks against the code, run after the previous round's fixes. Holes are listed only after they're fixed, and each fix comes with a test that proves it.

## Round 84 (December 2026): the first outside review by a second AI

A second AI (not the one that wrote this code) was given the add-on cold and asked to break it. It read the code, wrote its own attacks, ran them, and then switched checks off one at a time to see whether the tests noticed. Several attacks got through, and many single checks could be switched off without any test in this add-on noticing. All of that is fixed here, and each fix is a test that fails on the old code. This entry covers what could be read from the review's summary; its full report may add more.

**Donor cards**

- **A back-dated card gift cleared at once.** The 120-day clearing clock ran from whatever date the caller gave. It now also counts from when the gift was recorded, unless the caller states that the processor confirmed the date (`CHARGE_DATE_VERIFIED`). **This changes behaviour.**
- **A donor revoked for fraud could come back through the lost-wallet path**, which never read why the old card was revoked. The appeal rule now applies there too. A revoked card no longer takes gifts.
- **A registry rebuilt by hand from saved data forgot which gifts were already counted.** It now rebuilds that memory itself.
- One of the reviewer's findings was checked and **not accepted**: it said the donor-side offer check tests the wrong flag for a sell offer. The ledger's own definitions give that flag the value the check uses. The check had no tests, though, and now has one for each rule.

Every check in this add-on's own code now has a test that notices if it is switched off (re-run after the fixes: all noticed, apart from ones that give the same answer either way). The shared sending code also refuses a fee that isn't a plain whole number of drops.

**Donor cards (from the full report)**

- **Receipts.** One card charge could get two receipts if its reference was spelled with an invisible character; the reference now has one spelling. A refusal before anything was sent (a fee spike) blocked that gift's receipt for good; the reservation is now given back. And when the receipt was minted but handing it over failed, a retry minted a second one; now the receipt stays reserved, the error carries its id, and `offerReceipt` hands it over again.
- **A card receipt's amount was only what the caller said.** Pass `chargeOf` (a function that reads the charge from the processor) and the receipt is checked against it. Without it, the block trusts your server, and its comments now say so plainly.
- `applyChargeback` reported "eligible" from the lump total, which the count itself never uses. There is one meaning of eligible now.
- **The count's settings could be loosened**: a voting minimum of 0, a snapshot a year ahead. They can only be made stricter than the defaults. **This changes behaviour**: `snapshotMs` may not be later than the count.
- An imported gift with an unknown method voted once it was old enough. Only ledger gifts and cleared card gifts count.
- **Donor ID 123 and "123" were two people.** A donor ID must be text. The fallback identity (no ID number) now treats hyphens, apostrophes, spacing and full-width letters as one spelling. **This changes the fallback IDs** of names that contain those characters.
- The cluster check counted one donor listed 20 times as a ring of 20. It counts people.
- **The vote-buying check read 10 pages of each voter's history and treated the rest as empty.** It now reads 50, and any voter whose history couldn't be read to the end is named in a `history_incomplete` flag instead of being passed as clean.
- The file store now says which file to look at when a crash left a half-finished update behind.

## Packaging: the README's test counts now check themselves

- `npm test` now runs `scripts/run-tests.mjs`, which runs every test file, counts the attacks blocked and the honest-use checks that ran, and fails if the README states different numbers. An outside reviewer found several READMEs had fallen behind the tests; with this, a README that is off fails the build.
- README counts corrected to what the tests run. `package.json` has a description and homepage.

## Round 80 (December 2026): an error is only a claim

A second outside review said that retry decisions leaned on the wording of error messages. Followed up, that turned into a way to pay twice with an honest server. 15 attacks; 13 got through before the fix.

| What was tried | Got through before the fix | What blocks it now |
|---|---|---|
| A payment lands in the very last ledger it was allowed in; the xrpl library, which doesn't look the transaction up at that point, reports it as expired; read as never applied, it is sent again | Yes | After any error, the validated ledger is asked about the exact transaction. Found there, that result is the answer |
| An error worded like a refusal (`tefPAST_SEQ`, `tefALREADY`, a local `tel` code) while the transaction is validated or can still be relayed | Yes | Wording alone no longer decides anything: only "not on the ledger and past its last ledger" or a malformed (`tem`) transaction counts as never applied |
| A vague message containing "temporarily" read as a `tem` refusal (the old check ignored upper and lower case) | Yes | The code must be the exact upper-case result code |
| A payout's proof freed for a second payment, or a gift-split batch marked safe to re-send one by one, on wording alone | Yes | The proof stays claimed, and the fallback stays off, unless the ledger shows the first transaction can never apply |

Also in this round, from the same review: the READMEs of Proof Escrow, Delivery Codes and Donor Cards now say plainly which records live in memory and have to be saved by the application.

## Round 79 (December 2026): "paid" and "done" must mean final

An outside review of the public code pointed at three weaknesses. Each was reproduced first, then fixed. 22 attacks; 20 got through before the fixes.

| What was tried | Got through before the fix | What blocks it now |
|---|---|---|
| Two payments for the same delivery (one payer or two funders) both checked before either lands, then both paid | Yes | `settlePayout()` claims the proof in one atomic step before paying, so only one payment for a proof can be in flight |
| A payment handed to settle without ever being checked, or swapped for another after the check | Yes | `settlePayout()` runs the whole check itself, at the moment of payment, on the exact payment it then sends |
| A signed payment with no expiry, held back and sent much later | Yes | The check refuses a payment without `LastLedgerSequence` |
| The connection drops after sending, and a fresh payment for the same proof is settled | Yes | The proof stays claimed until someone looks the first payment up |
| A treasury release the server accepted, which then fails or never reaches a ledger: reported as released | Yes | `submitGated()` reports success only once a validated ledger shows it |
| A release or board transaction the server answered with "queued" or "already have it", which then goes through: reported as refused | Yes | Only a refusal that can never turn into success is reported straight away; anything else waits for the validated answer |
| A submit answer that isn't from a validated ledger, read as final (payouts, escrow lock and release, signer-list changes, gift-split batches) | Yes | Refused as an unknown outcome, with the transaction hash to look up |

**Changed for callers:** `settlePayout(client, presigned, options)` now needs the same options as `verifyPayout()` (`proofIssuer`, `confirm`), plus an optional `claims` store. A facilitator that restarts, or runs as more than one process, should pass its own store whose `claim(id)` is a single "insert if absent" kept on disk or in a database. `submitGated()` and `multisignAndSubmit()` now return only after the validated ledger has answered.

**Limit, stated plainly:** two separate facilitators that share no store can still both pay for one proof at the same moment. The second payment shows on the ledger afterwards, but it isn't prevented. Funders who don't share a facilitator should use the escrow path, where the money for a delivery is locked once.

## Round 76 (December 2026): the build and publish setup

The code can be perfect and still be poisoned on its way to users (the April 2025 xrpl.js package backdoor is exactly this). The setup was already right, but nothing checked it, so 7 kinds of tampering would have gone unnoticed. A new check (`test/attacks76.test.js`, also in every add-on repository) now runs with every test and fails on any of them:

- a dependency not pinned to one exact version, or an install script in package.json;
- a lockfile entry without an integrity hash, or downloaded from anywhere but the npm registry;
- a test workflow that isn't read-only, uses secrets, runs on `pull_request_target`, installs with scripts on, keeps the checkout token, or uses a third-party action.

Also this round: every repository now runs its full test suite automatically on each push (read-only), and GitHub's dependency alerts, secret scanning with push protection and private vulnerability reporting are on.

## Round 75 (December 2026): fee spikes and unknown outcomes

4 attacks on how transactions are sent; all 4 got through before the fix and are blocked now (`test/attacks75.test.js`).

- **Fee spikes.** Every block let the server fill in the fee and paid it, however high, so a congested network or a lying server could charge 1.9 XRP for a transaction that normally costs 0.00001 XRP. Every block now refuses a fee above 0.5 XRP (`MAX_FEE_DROPS`).
- **Unknown outcomes.** If the connection dropped right after a transaction was sent, the error looked like an ordinary failure, so an app could retry and pay or lock money twice. The error is now marked `unknownOutcome: true` and carries the transaction's `hash`, so the app can look it up before trying again. Definite refusals (tem/tef/tel codes, an expired transaction) are not marked.

## Round 70 (December 2026): unscrambling contacts and IDs

5 attacks on the privacy of the people these tools serve; all 5 got through before the fix and are blocked now (`test/attacks70.test.js`).

- **Phone numbers.** A recipient's contact was kept exactly as given. If that was the phone number, or a plain hash of it, a leaked database would reveal every recipient's phone (there are only about 10 billion US numbers, so a plain hash can be reversed by trying them all). The store now keeps only a tag keyed with its secret, whatever it's given. `contactTag(store, phone)` gives the same tag, to look up a flagged contact.
- **The key next to the data.** Saving the store as JSON also saved its secret. The secret is now hidden from `JSON.stringify`; keep it in an environment variable or key vault and pass it back with `createStore({ secret })`.
- **Weak secrets.** A patterned store secret or donor-ID salt like "aaaa…" was accepted. Both must now be long and varied.

**Upgrading:** keep the store's secret outside your database and pass it to `createStore({ secret })` after a restart.

## Round 67 (December 2026): "an error means it didn't happen", everywhere else

The round-66 bug (reading a vague error as "nothing happened") was looked for in every block. It turned up in two more places; all 4 attacks got through before the fix and are blocked now (`test/attacks67.test.js`).

- **Treasury guard: a hidden delegation.** The lockdown check reads whether another account may send payments for the treasury (Permission Delegation). Almost any error from that lookup was read as "this network has no delegations". Now only the server's exact "unknown type" answer counts, and delegations are also looked for among the treasury's own ledger objects.
- **Donor cards: two cards for one donor.** If the first mint landed but the wait timed out, the code minted a second card. It now retries only when the ledger definitely refused the first mint.

## Round 65 (December 2026): donor cards, money that counts toward a vote

7 ways to vote with money that shouldn't count; all 7 got through before the fix and are blocked now (`test/attacks65.test.js`).

- **One gift, counted twice.** Adding the same gift again with an invisible character, a "0x" in front or extra spaces made it look new. References are now compared in one form, and a ledger gift's reference must be its 64-character transaction hash. This also fixes a false alarm: two card charges whose ids differ only in case were treated as one.
- **A refund hidden behind an imported total.** A card created with a lump total could absorb a refund, so the refunded money still counted. Refunds are now tracked on their own.
- **Power bought during the vote.** A gift made after the snapshot counted toward the voting minimum (the Beanstalk pattern). The count now requires the snapshot time and only counts gifts made by then.
- **A clock set ahead.** Running the count with a future clock made last week's card gifts look cleared. The count's clock can't be in the future.

**Upgrading:** `tallyVotes` now requires `snapshotMs`, and a ledger gift's `ref` must be its transaction hash.

## 0.1.0 — first release (December 2026)

The core of this add-on (donor-card), after 61 rounds of attacks on the whole collection.

- Every round (what was tried, how much got through before the fix, and what now blocks it) is in [`docs/threat-model.md`](docs/threat-model.md), under "Attacks we ran, and what we fixed".
- This repository's own tests (`npm test`) are the rounds that target these blocks; the full suite (613 attacks, all blocked, plus 137 honest-use checks) is in [xrpl-building-blocks](https://github.com/Ledger-building-blocks/xrpl-building-blocks).

Future rounds are added at the top of this file.
