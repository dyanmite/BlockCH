// Runs every demo story against a running server, through the same API the app uses. Exits non-zero on any surprise.
import assert from "node:assert/strict";
import { encodeFunctionData, keccak256, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { forwardTypes } from "../server/chain.js";

const BASE = process.env.APP_URL || "http://localhost:4310";
async function call(path, body) {
  const r = await fetch(BASE + path, body && { method: "POST", body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  return j;
}
const cfg = await call("/api/config");
const who = Object.fromEntries(Object.entries(cfg.people).map(([r, p]) => [r, privateKeyToAccount(p.key)]));
const gas = {};
async function act(role, functionName, args) {
  const a = who[role];
  const data = encodeFunctionData({ abi: cfg.abi, functionName, args });
  const { nonce } = await call("/api/nonce", { address: a.address });
  const deadline = Math.floor(Date.now() / 1000) + 600;
  const signature = await a.signTypedData({
    domain: { name: "LastHands", version: "1", chainId: cfg.chainId, verifyingContract: cfg.forwarder },
    types: forwardTypes, primaryType: "ForwardRequest",
    message: { from: a.address, to: cfg.lastHands, value: 0n, gas: 700_000n, nonce: BigInt(nonce), deadline, data },
  });
  const r = await call("/api/relay", { from: a.address, data, deadline, signature });
  (gas[functionName] ??= []).push(Number(r.gas));
}
const sign = async (role, id, verb) => {
  const at = Date.now();
  return { id, at, address: who[role].address, signature: await who[role].signMessage({ message: `LastHands ${verb} ${id} ${at}` }) };
};
const unit = async (id) => (await call("/api/state")).units.find((u) => u.id === id);
const look = async (role, id) => {
  const { sees } = await call("/api/table", { id });
  return call("/api/check", { ...(await sign(role, id, "check")), reading: sees });
};
async function take(role, id) {
  const c = await look(role, id);
  assert.ok(c.ok, `${role} check failed: ${c.failed}`);
  const { r, s } = await call("/api/tap", { id, receiver: who[role].address });
  await act(role, "accept", [BigInt(id), c.hash, r, s]);
}
const swap = (id, set) => call("/api/table", { id, set });
const until = async (id, ok) => { for (let i = 0; i < 40; ++i) { const u = await unit(id); if (ok(u)) return u; await new Promise((r) => setTimeout(r, 1000)); } throw new Error("Timed out waiting for the chain."); };
const rejects = (p, re) => assert.rejects(p, (e) => re.test(e.message) || assert.fail(`wrong error: ${e.message}`));
const PRICE = 20_000_00n;
let n = 0;
async function listed() {
  const facts = { serial: `35-${Date.now()}-${++n}`, weight: 412, accessories: 2, powersOn: true, screenIntact: true, unlocked: true };
  const { record, chip } = await call("/api/records", { name: "Pixel 9, 128 GB", facts, salt: keccak256(toBytes(Math.random() + "")) });
  await act("seller", "list", [PRICE, record, ...chip]);
  let id; // public nodes can lag a block behind
  for (let i = 0; i < 20 && !id; ++i) id = (await call("/api/state")).units.find((u) => u.record === record)?.id ?? (await new Promise((r) => setTimeout(r, 500)));
  await act("buyer", "buy", [BigInt(id)]);
  return { id, record };
}
async function delivered() {
  const { id, record } = await listed();
  await take("rider", id);
  const { r, s } = await call("/api/tap", { id, receiver: who.buyer.address });
  await act("buyer", "confirmDelivery", [BigInt(id), record, r, s]);
  return id;
}
async function sold() {
  const id = await delivered();
  await act("buyer", "openReturn", [BigInt(id)]);
  return id;
}
const bal = async () => Object.fromEntries(Object.entries((await call("/api/state")).balances).map(([k, v]) => [k, BigInt(v)]));
const story = async (name, f) => { const t = Date.now(); await f(); console.log(`ok  ${name} (${((Date.now() - t) / 1000).toFixed(1)}s)`); };

await story("Honest return: refund lands when the rider accepts", async () => {
  const id = await sold();
  const b = await bal();
  await take("rider", id);
  assert.equal((await bal()).buyer - b.buyer, PRICE);
  await take("warehouse", id);
  assert.ok((await look("seller", id)).ok);
  await act("seller", "sellerAccept", [BigInt(id)]);
  assert.equal((await unit(id)).state, "Closed");
});
await story("Brick at the door: no refund, and the answer isn't leaked", async () => {
  const id = await sold();
  await swap(id, "brick");
  const c = await look("rider", id);
  assert.ok(!c.ok && !JSON.stringify(c).includes("412"));
  await look("rider", id); await look("rider", id);
  await rejects(look("rider", id), /Three tries/);
  assert.equal((await unit(id)).state, "ReturnOpen");
});
await story("Perfect clone: passes the eye, fails the chip", async () => {
  const id = await sold();
  await swap(id, "clone");
  assert.ok((await look("rider", id)).ok);
  const { r, s } = await call("/api/tap", { id, receiver: who.rider.address });
  await rejects(act("rider", "accept", [BigInt(id), keccak256("0x"), r, s]), /chip didn't sign/);
});
await story("Swapped in the warehouse: the warehouse pays the seller", async () => {
  const id = await sold();
  await take("rider", id);
  await take("warehouse", id);
  await swap(id, "brick");
  const b = await bal();
  assert.ok(!(await look("seller", id)).ok);
  await act("warehouse", "concede", [BigInt(id)]);
  const a = await bal();
  const got = a.seller - b.seller + (a.financier - b.financier); // an overdue advance is repaid first
  assert.equal(got, PRICE);
  assert.equal(a.warehouse, b.warehouse);
});
await story("Seller refuses a good item: a random bench settles it", async () => {
  const id = await sold();
  await take("rider", id);
  await act("rider", "escalate", [BigInt(id)]);
  const u = await until(id, (x) => !/^0x0+$/.test(x.bench));
  const bench = Object.keys(who).find((r) => who[r].address === u.bench);
  const c = await look(bench, id);
  assert.ok(c.ok);
  await act(bench, "benchAccept", [BigInt(id), c.hash]);
  assert.equal((await unit(id)).state, "Closed");
});
await story("Outsiders can't read the record or act", async () => {
  const id = await sold();
  await rejects(call("/api/record", await sign("rider", id, "view")), /Only the buyer and seller/);
  await rejects(call("/api/record", { ...(await sign("rider", id, "view")), address: who.buyer.address }), /signature/);
  await rejects(act("buyer", "sellerAccept", [BigInt(id)]), /moved on/);
  assert.ok((await call("/api/record", await sign("buyer", id, "view"))).facts.serial);
});
if (cfg.times.leg <= 20) await story("Everyone walks away: the timers settle every case", async () => {
  const unshipped = (await listed()).id;
  const lost = (await listed()).id;
  await take("rider", lost);
  const kept = await delivered();
  const abandoned = await sold();
  const names = async (id) => (await until(id, (u) => u.state === "Closed")).events.map((e) => e.name);
  assert.deepEqual((await names(unshipped)).slice(-2), ["Refunded", "Closed"]);
  assert.deepEqual((await names(kept)).slice(-2), ["Delivered", "Closed"]);
  assert.deepEqual((await names(abandoned)).slice(-3), ["ReturnOpened", "ReturnExpired", "Closed"]);
  assert.deepEqual((await names(lost)).slice(-3), ["Refunded", "Forfeited", "Closed"]);
});
else console.log("--  Timer story skipped: redeploy with short times to run it (see README)");
console.log("\nGas used, including the gasless wrapper (max seen):");
for (const [k, v] of Object.entries(gas)) console.log(`  ${k.padEnd(16)} ${Math.max(...v).toLocaleString("en-IN")}`);
