// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, statSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withCards } from "../blocks/file-store.js";
import { registerCard, addGift, votingUSD, CARD_CLEAR_DAYS, CHARGE_DATE_VERIFIED } from "../blocks/donor-card.js";
function insert(file) {
  try { withCards(file, r=>registerCard(r,"demo",{address:"sample",nftId:"one"})); return true; }
  catch(e) { if (!/already has/.test(e.message)) throw e; return false; }
}

if (process.argv[2]) {
  process.exitCode = insert(process.argv[2]) ? 0 : 2;
} else {
  const dir = mkdtempSync(join(tmpdir(),"store-"));
  const file = join(dir,"records");
  try {
    const run = () => new Promise((resolve,reject) => {
      spawn(process.execPath,[process.argv[1],file],{stdio:"inherit"}).on("error",reject).on("exit",resolve);
    });
    assert.deepEqual((await Promise.all([run(),run()])).sort(),[0,2]);
    assert.equal(await run(),2);
    // an old charge whose date the processor confirmed, so its clearing clock runs from that date (round 84)
    const record = () => withCards(file, r=>addGift(r,"demo",{usd:5,atMs:1,method:"card",ref:"sample"},{dateVerified:CHARGE_DATE_VERIFIED}));
    record();
    assert.throws(record,/already counted/);
    assert.equal(withCards(file,r=>r.get("demo").totalUSD),5);
    const clears = 1 + CARD_CLEAR_DAYS * 86400000;
    for (const offset of [-1, 0, 1]) {
      const total = withCards(file, r => votingUSD(r.get("demo"), clears + offset));
      assert.equal(total, offset < 0 ? 0 : 5);
    }
    assert.equal(withCards(file, r => votingUSD(r.get("demo"), clears, CARD_CLEAR_DAYS, 0)), 0);
    assert.equal(statSync(file).mode & 0o777, 0o700);
    const names = readdirSync(file);
    assert.equal(names.length, 1);
    for (const name of names) assert.equal(statSync(join(file,name)).mode & 0o777, 0o600);
    console.log("one writer accepted, duplicate and restart refused");
  } finally { rmSync(dir,{recursive:true,force:true}); }
}
