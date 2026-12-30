// Serves the app, pays gas for signed requests, keeps private item details off-chain, and runs the timers.
// It cannot move anyone's money: every action needs the person's own signature.
import { createServer } from "node:http";
import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { keccak256, toBytes, parseEventLogs, verifyMessage, encodeAbiParameters, isAddress, isHex, toHex } from "viem";
import { createECDH, createPrivateKey, sign as ecdsa } from "node:crypto";
import { LastHands, TestINR, Forwarder, pub, history, chain, people, demoKey, ROLES, relay, send, reason, DEPLOYMENT } from "./chain.js";
import { normalise, hashFacts, compare } from "./record.js";

if (!existsSync(DEPLOYMENT)) throw new Error("Deploy first: npm run deploy:local (or npm run deploy with .env set).");
const d = JSON.parse(readFileSync(DEPLOYMENT));
const c = { address: d.lastHands, abi: LastHands.abi };
const STATES = ["None", "Listed", "Funded", "Outbound", "Delivered", "ReturnOpen", "Inbound", "Closed"];

// ───────────── private records (never on-chain) ─────────────
const FILE = new URL(`../data/${d.lastHands}.json`, import.meta.url);
mkdirSync(new URL("../data/", import.meta.url), { recursive: true });
const db = existsSync(FILE) ? JSON.parse(readFileSync(FILE)) : { records: {}, readings: {}, table: {} };
function save() {
  const tmp = new URL(FILE.href + ".tmp");
  writeFileSync(tmp, JSON.stringify(db));
  renameSync(tmp, FILE); // a crash mid-write never leaves a broken file
}

// ───────────── chain state ─────────────
let events = [];
let synced = BigInt(d.block) - 1n;
let cache = { at: 0 };
// --clean: don't list parcels that were already finished at startup. They stay on the blockchain.
let hidden = process.argv.includes("--clean") ? null : new Set();
async function sync() {
  const head = await history.getBlockNumber({ cacheTime: 0 });
  while (synced < head) {
    // A node that lags returns fewer events without an error, so always re-read the last 20 blocks.
    const from = synced - 20n > BigInt(d.block) ? synced - 20n : BigInt(d.block);
    const to = from + 40_000n < head ? from + 40_000n : head;
    const logs = parseEventLogs({ abi: LastHands.abi, logs: await history.getLogs({ address: d.lastHands, fromBlock: from, toBlock: to }) });
    events = events.filter((e) => e.block < from).concat(logs.map((l) => ({ block: l.blockNumber, name: l.eventName, args: l.args, tx: l.transactionHash })));
    synced = to;
  }
}
let refreshing;
const state = (fresh) => {
  if (!fresh && Date.now() - cache.at < 1000) return cache;
  return (refreshing ??= load().finally(() => (refreshing = null)));
};
async function load() {
  await sync().catch((e) => console.error("history:", e.shortMessage ?? e.message)); // the app works without it
  const [count, block] = await Promise.all([pub.readContract({ ...c, functionName: "unitCount" }), pub.getBlock()]);
  const ids = [];
  for (let i = count; i > 0n && ids.length < 30; --i) ids.push(i);
  const addresses = ROLES.map((r) => people[r].address);
  const [units, balances, lines] = await Promise.all([
    Promise.all(ids.map((id) => pub.readContract({ ...c, functionName: "getUnit", args: [id] }))),
    Promise.all(addresses.map((a) => pub.readContract({ ...c, functionName: "balanceOf", args: [a] }))),
    Promise.all(["seller", "courier"].map((r) => pub.readContract({ ...c, functionName: "lines", args: [people[r].address] }))),
  ]);
  hidden ??= new Set(ids.filter((_, i) => STATES[units[i].state] === "Closed").map(Number));
  return (cache = {
    at: Date.now(), now: Number(block.timestamp), blockNumber: Number(block.number),
    units: units.map((u, i) => ({
      ...u, id: Number(ids[i]), state: STATES[u.state], name: db.records[u.record]?.name ?? "Item",
      events: events.filter((e) => e.args.id === ids[i]).map(({ name, args, tx }) => ({ name, args, tx })),
    })).filter((u) => !hidden.has(u.id)),
    balances: Object.fromEntries(ROLES.map((r, i) => [r, balances[i]])),
    lines: { seller: lines[0], courier: lines[1] },
  });
}

// ───────────── timers anyone could run; we just run them promptly ─────────────
async function keeper() {
  try {
    const s = await state(true);
    for (const u of s.units) {
      const call = async (functionName) => {
        try {
          await pub.simulateContract({ ...c, functionName, args: [BigInt(u.id)], account: people.seller });
        } catch { return; } // not due yet
        await send({ ...c, functionName, args: [BigInt(u.id)] });
      };
      const live = !["None", "Listed", "Closed"].includes(u.state);
      if (live && u.drawBlock && /^0x0+$/.test(u.bench) && s.blockNumber > u.drawBlock) await call("drawBench");
      if (live && s.now >= u.deadline) await call("timeout");
    }
  } catch (e) {
    console.error("keeper:", e.shortMessage ?? e.message);
  }
  setTimeout(keeper, 3000);
}

// ───────────── the pretend physical world, for demos without real parcels ─────────────
const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n; // P-256 order
function chip(record, kind) {
  const d = toBytes(keccak256(toBytes(`${demoKey("chip")}:${record}:${kind}`)));
  const e = createECDH("prime256v1");
  e.setPrivateKey(d);
  const pk = e.getPublicKey();
  return { d: Buffer.from(d), x: pk.subarray(1, 33), y: pk.subarray(33) };
}
const chipPublic = (record) => { const { x, y } = chip(record, "genuine"); return [toHex(x), toHex(y)]; };
function chipSign(record, kind, msg) {
  const { d, x, y } = chip(record, kind);
  const b = (v) => v.toString("base64url");
  const key = createPrivateKey({ format: "jwk", key: { kty: "EC", crv: "P-256", d: b(d), x: b(x), y: b(y) } });
  const sig = toHex(ecdsa("sha256", toBytes(msg), { key, dsaEncoding: "ieee-p1363" }));
  const s = BigInt("0x" + sig.slice(66));
  return { r: sig.slice(0, 66), s: toHex(s > N / 2n ? N - s : s, { size: 32 }) }; // the contract wants the low form
}
const TABLE = {
  genuine: (f) => ({ ...f }),
  brick: () => ({ serial: "", weight: 412, accessories: 0, powersOn: false, screenIntact: false, unlocked: false }),
  clone: (f) => ({ ...f }), // same serial, same weight; only the chip gives it away
  broken: (f) => ({ ...f, screenIntact: false }),
};

// ───────────── requests ─────────────
class Bad extends Error {}
const need = (ok, msg) => { if (!ok) throw new Bad(msg); };
async function signed(b, text) {
  need(isAddress(b.address ?? "") && isHex(b.signature ?? "") && Math.abs(Date.now() - b.at) < 120_000, "Sign in again.");
  need(await verifyMessage({ address: b.address, message: `LastHands ${text} ${b.at}`, signature: b.signature }), "That signature isn't valid.");
}
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const unit = (id) => pub.readContract({ ...c, functionName: "getUnit", args: [BigInt(id)] });
const recordOf = (u) => { const r = db.records[u.record]; need(r, "There is no item record for this parcel."); return r; };

const api = {
  "GET /api/config": () => ({ ...d, chainName: chain.name, abi: LastHands.abi, people: Object.fromEntries(ROLES.map((r) => [r, { address: people[r].address, key: demoKey(r) }])) }),
  "GET /api/state": () => state(),
  "POST /api/nonce": async ({ address }) => {
    need(isAddress(address ?? ""), "That address isn't valid.");
    return { nonce: await pub.readContract({ address: d.forwarder, abi: Forwarder.abi, functionName: "nonces", args: [address] }) };
  },
  "POST /api/relay": async (b) => {
    need(isAddress(b.from ?? "") && isHex(b.data ?? "") && isHex(b.signature ?? "") && b.data.length < 4000, "That request isn't valid.");
    const r = await relay(d, b);
    await state(true);
    return { tx: r.transactionHash, gas: r.gasUsed };
  },
  /** Seller describes the item. Details stay here; only the salted hash goes on-chain. */
  "POST /api/records": (b) => {
    let facts;
    try { facts = normalise(b.facts ?? {}); } catch (e) { throw new Bad(e.message); }
    need(facts.powersOn && facts.screenIntact && facts.unlocked, "Only list items that power on, are undamaged and are unlocked.");
    need(isHex(b.salt ?? "") && b.salt.length === 66, "That request isn't valid.");
    const record = hashFacts(facts, b.salt);
    need(!db.records[record], "This record already exists.");
    db.records[record] = { facts, salt: b.salt, name: String(b.name ?? "Item").slice(0, 60) };
    db.table[record] = "genuine";
    save();
    return { record, chip: chipPublic(record) };
  },
  /** Buyer and seller may read the full record. Everyone else has to look at the item. */
  "POST /api/record": async (b) => {
    await signed(b, `view ${b.id}`);
    const u = await unit(b.id);
    need(same(b.address, u.buyer) || same(b.address, u.seller), "Only the buyer and seller can see the item record.");
    return recordOf(u);
  },
  /** Blind check: says which checks failed, never what the right answer was. Three tries per handover. */
  "POST /api/check": async (b) => {
    await signed(b, `check ${b.id}`);
    const u = await unit(b.id);
    const r = recordOf(u);
    const device = await pub.readContract({ ...c, functionName: "devices", args: [b.address] });
    const role = ROLES.find((x) => same(people[x].address, b.address));
    need(device[1] > 0n || same(b.address, u.bench) || same(b.address, u.seller), `Only the next person in the chain can check this item${role ? "" : ", and this device isn't registered"}.`);
    let reading;
    try { reading = normalise({ ...b.reading, serial: b.reading?.serial || "NONE" }); } catch (e) { throw new Bad(e.message); }
    const list = (db.readings[u.record] ??= []);
    need(list.filter((x) => x.hop === u.hop && same(x.by, b.address)).length < 3, "Three tries used for this handover. Send the item to a bench.");
    const failed = compare(r.facts, reading);
    const salt = keccak256(toBytes(b.signature));
    const hash = hashFacts(reading, salt);
    list.push({ by: b.address, hop: u.hop, at: b.at, reading, salt, hash, failed });
    save();
    return { ok: failed.length === 0, failed, hash, triesLeft: 3 - list.filter((x) => x.hop === u.hop && same(x.by, b.address)).length };
  },
  /** Demo prop: what is physically on the table right now. */
  "POST /api/table": async (b) => {
    const u = await unit(b.id);
    const r = recordOf(u);
    if (b.set) { need(Object.hasOwn(TABLE, b.set), "Pick one of the listed items."); db.table[u.record] = b.set; save(); }
    const kind = db.table[u.record];
    return { kind, sees: TABLE[kind](r.facts) };
  },
  /** Demo prop: tap the item's chip. A real chip does this itself; a clone signs with the wrong key. */
  "POST /api/tap": async (b) => {
    need(isAddress(b.receiver ?? ""), "That address isn't valid.");
    const u = await unit(b.id);
    recordOf(u);
    const msg = encodeAbiParameters(
      [{ type: "uint256" }, { type: "address" }, { type: "uint256" }, { type: "uint8" }, { type: "address" }],
      [BigInt(d.chainId), d.lastHands, BigInt(b.id), u.hop, b.receiver],
    );
    const kind = db.table[u.record];
    return chipSign(u.record, kind === "broken" ? "genuine" : kind, msg);
  },
  "POST /api/faucet": async ({ address }) => {
    need(isAddress(address ?? ""), "That address isn't valid.");
    await send({ address: d.token, abi: TestINR.abi, functionName: "mint", args: [address, 100_000_00n] });
    return { nonce: await pub.readContract({ address: d.token, abi: TestINR.abi, functionName: "nonces", args: [address] }) };
  },
};

const FILES = { "/": ["index.html", "text/html"], "/app.js": ["dist/app.js", "text/javascript"], "/style.css": ["style.css", "text/css"] };
const hits = new Map(); // shortcut: per-IP limit in memory, put a real gateway in front before going public
setInterval(() => hits.clear(), 60_000).unref();

createServer(async (req, res) => {
  const reply = (code, body, type = "application/json") => {
    res.writeHead(code, { "content-type": `${type}; charset=utf-8`, "cache-control": "no-store", "x-content-type-options": "nosniff" });
    res.end(type === "application/json" ? JSON.stringify(body, (_, v) => (typeof v === "bigint" ? v.toString() : v)) : body);
  };
  try {
    const path = new URL(req.url, "http://x").pathname;
    if (req.method === "GET" && Object.hasOwn(FILES, path)) return reply(200, readFileSync(new URL(`../web/${FILES[path][0]}`, import.meta.url)), FILES[path][1]);
    const route = `${req.method} ${path}`;
    if (!Object.hasOwn(api, route)) return reply(404, { error: "Not found." });
    let body = {};
    if (req.method === "POST") {
      const ip = req.socket.remoteAddress;
      hits.set(ip, (hits.get(ip) ?? 0) + 1);
      if (hits.get(ip) > 240) return reply(429, { error: "Too many requests. Wait a minute and try again." });
      let raw = "";
      for await (const chunk of req) if ((raw += chunk).length > 20_000) return reply(413, { error: "That request is too large." });
      try { body = JSON.parse(raw); } catch { return reply(400, { error: "That request isn't valid." }); }
      if (!body || typeof body !== "object") return reply(400, { error: "That request isn't valid." });
      if ("id" in body && !(Number.isInteger(body.id) && body.id > 0)) return reply(400, { error: "That parcel number isn't valid." });
    }
    reply(200, await api[route](body));
  } catch (e) {
    const known = e instanceof Bad || e.constructor === Error;
    if (!known) console.error(e);
    reply(known ? 400 : 500, { error: known ? e.message : reason(e) });
  }
}).listen(Number(process.env.PORT || 4310), () => {
  const port = process.env.PORT || 4310;
  console.log(`LastHands on http://localhost:${port}`);
  for (const n of Object.values(networkInterfaces()).flat()) if (n.family === "IPv4" && !n.internal) console.log(`  phones on the same Wi-Fi: http://${n.address}:${port}`);
  keeper();
});
