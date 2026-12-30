import { encodeFunctionData, bytesToHex, zeroAddress, zeroHash } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const rupees = (paise) => "₹" + (Number(paise) / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 });
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const ROLES = { seller: "Seller", buyer: "Buyer", courier: "Courier", warehouse: "Warehouse", bench: "Bench", backers: "Backers", judge: "Judge" };
const MOVING = ["Funded", "Outbound", "ReturnOpen", "Inbound"];

let cfg, st, who, skew = 0, busy = false, drawn = "", picked = null;
let role = "buyer";
let shownTabs = "";
const seen = {}; // the state each parcel was last drawn in, so a stamp lands only once
const view = {}; // per parcel and hop: what this browser has typed, checked or revealed

async function call(path, body) {
  const r = await fetch(path, body && { method: "POST", body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  return j;
}

// ───────────── acting as a person: sign here, the server only pays the gas ─────────────
async function act(person, functionName, args) {
  const a = who[person];
  const data = encodeFunctionData({ abi: cfg.abi, functionName, args });
  const { nonce } = await call("/api/nonce", { address: a.address });
  const deadline = Math.floor(Date.now() / 1000) + 600;
  const types = { ForwardRequest: [["from", "address"], ["to", "address"], ["value", "uint256"], ["gas", "uint256"], ["nonce", "uint256"], ["deadline", "uint48"], ["data", "bytes"]].map(([name, type]) => ({ name, type })) };
  const signature = await a.signTypedData({
    domain: { name: "LastHands", version: "1", chainId: cfg.chainId, verifyingContract: cfg.forwarder }, types, primaryType: "ForwardRequest",
    message: { from: a.address, to: cfg.lastHands, value: 0n, gas: 700_000n, nonce: BigInt(nonce), deadline, data },
  });
  return call("/api/relay", { from: a.address, data, deadline, signature });
}
async function proof(person, id, verb) {
  const at = Date.now();
  return { id, at, address: who[person].address, signature: await who[person].signMessage({ message: `LastHands ${verb} ${id} ${at}` }) };
}
const random = () => bytesToHex(crypto.getRandomValues(new Uint8Array(32)));

// ───────────── reading a parcel ─────────────
const isZero = (a) => a === zeroAddress;
const roleOf = (address) => {
  const r = Object.keys(who).find((k) => same(who[k].address, address));
  return !r ? null : r.startsWith("bench") ? "bench" : r === "rider" ? "courier" : r;
};
const has = (u, name) => u.events.find((e) => e.name === name);
const lastTaker = (u) => u.events.filter((e) => e.name === "Accepted").at(-1)?.args.firm;
function handsOf(u) {
  if (u.state === "Listed" || u.state === "Funded") return "seller";
  if (u.state === "Outbound" || u.state === "Inbound") return roleOf(u.holder);
  if (u.state !== "Closed") return "buyer";
  if (has(u, "Forfeited")) return roleOf(u.holder);
  if (!has(u, "Refunded")) return has(u, "Bought") ? "buyer" : "seller";
  return lastTaker(u) && roleOf(lastTaker(u)) === "bench" && !same(lastTaker(u), u.holder) ? "bench" : "seller";
}
// Benches share one tab. The drawn bench acts, unless none is drawn and a bench is already holding the item.
const benchDrawn = (u) => !isZero(u.bench) && !same(u.bench, u.holder);
const benchPerson = (u) => Object.keys(who).find((k) => same(who[k].address, benchDrawn(u) ? u.bench : u.holder));
const person = (u) => (role === "bench" ? benchPerson(u) : role === "courier" ? "rider" : role);
const clock = (u) => `<span class="clock" data-until="${u.deadline}"></span>`;

function short(u) {
  return {
    Listed: "For sale", Funded: "Waiting for pickup", Outbound: `On the way, with the ${handsOf(u)}`, Delivered: "Delivered",
    ReturnOpen: "Return waiting for pickup", Inbound: `Coming back, with the ${handsOf(u)}`, Closed: outcome(u)[0],
  }[u.state];
}
function outcome(u) {
  if (has(u, "Forfeited")) return [`Paid by the ${roleOf(u.holder)}`, "var(--stamp)"];
  if (has(u, "Refunded")) return [u.hop ? "Returned and refunded" : "Never shipped, refunded", "var(--good)"];
  return has(u, "Bought") ? ["Sold", "var(--good)"] : ["Taken off sale", "var(--ink)"];
}
function sentence(u) {
  const p = rupees(u.price), h = handsOf(u);
  switch (u.state) {
    case "Listed": return "The item record is locked in. Anyone can buy it.";
    case "Funded": return `The buyer's ${p} is held by the contract. If nobody picks the item up in ${clock(u)}, the buyer gets it back.`;
    case "Outbound": return `The ${h} has ${p} on the line. If the item isn't delivered in ${clock(u)}, the buyer is refunded and the ${h} must bring it back.`;
    case "Delivered": return `${Number(u.advance) ? `The seller has already received an advance of ${rupees(u.advance)}, less a fee. ` : ""}The buyer can return the item for the next ${clock(u)}. Their full ${p} stays protected until then.`;
    case "ReturnOpen": return `The buyer keeps the item until someone accepts it. The refund pays out the moment that happens. Pickup closes in ${clock(u)}.`;
    case "Inbound": return `The buyer has been refunded. The ${h} has ${p} on the line: if nobody accepts the item from them in ${clock(u)}, that money goes to the seller.`;
    default:
      if (has(u, "Forfeited")) return `The ${roleOf(u.holder)} accepted this item and couldn't hand over the same one, so its deposit paid the seller ${p}. Nobody else lost anything.`;
      if (has(u, "Refunded")) return u.hop ? `The buyer got ${p} back, and everyone who carried the item got their deposit back.` : `The seller didn't ship in time, so the buyer got ${p} back.`;
      return has(u, "Bought") ? "The return window ended and the seller has been paid in full." : "The seller removed this item.";
  }
}

// ───────────── drawing ─────────────
const draw = (box, ids) => `<svg viewBox="${box}" preserveAspectRatio="xMidYMax" stroke="#1d2b64" stroke-width="5" stroke-linejoin="round" aria-hidden="true">${ids.map((i) => `<use href="#${i}"/>`).join("")}</svg>`;
const ITEM = { genuine: "phone", brick: "brick", clone: "clone", broken: "broken" };
/** What each person's lane says about them right now. */
function lane(u, r) {
  const p = rupees(u.price), refunded = has(u, "Refunded"), lost = has(u, "Forfeited");
  if (r === "seller") return u.state === "Listed" ? "Selling it" : u.state === "Funded" ? "Packing it" : u.state === "Outbound" ? "Sent it" : u.state === "Delivered" ? (Number(u.advance) ? "Paid 75% early" : "") : u.state !== "Closed" ? "Waiting for it" : lost || (has(u, "Bought") && !refunded) ? "Paid" : handsOf(u) === "seller" ? "Has the item" : "";
  if (r === "buyer") return refunded ? "Refunded in full" : u.state === "Delivered" || (u.state === "Closed" && has(u, "Bought")) ? "Has the item" : u.state === "ReturnOpen" ? "Sending it back" : has(u, "Bought") ? `Paid ${p}` : "";
  if ((u.state === "Outbound" || u.state === "Inbound") && handsOf(u) === r) return `${p} at stake`;
  if (lost && roleOf(u.holder) === r) return "Lost its deposit";
  if (r === "bench" && benchDrawn(u) && u.state !== "Closed") return "Picked at random";
  if (r === "bench" && u.state === "Closed" && handsOf(u) === r) return "Accepted the item";
  return u.events.some((e) => e.name === "Accepted" && roleOf(e.args.firm) === r) ? "Free to go" : "";
}
function hands(u, landed) {
  const stops = ["seller", "warehouse", "courier", "buyer"];
  if (!isZero(u.bench) || handsOf(u) === "bench") stops.push("bench");
  const at = stops.indexOf(handsOf(u));
  const inside = role === "judge" && u.state !== "Closed" && ITEM[memo(u).kind]; // only the judge sees into the box
  const [text, colour] = outcome(u);
  return `<div class="hands" style="--n:${stops.length};--at:${at}">
    <ol>${stops.map((s, i) => `<li style="--c:var(--${s})"${i === at ? ' aria-current="step"' : ""}><b>${ROLES[s]}</b><span>${lane(u, s)}</span></li>`).join("")}</ol>
    <div class="parcel" data-key="${u.id}">${draw("0 8 200 186", inside ? ["box-back", inside, "box-front"] : ["box-shut"])}
      ${u.state === "Closed" ? `<p class="stamp${landed ? " landed" : ""}${at === 0 ? " first" : at === stops.length - 1 ? " last" : ""}" style="--c:${colour}">${text}</p>` : ""}</div></div>`;
}

const vkey = (u) => `${u.id}:${u.hop}:${u.state}:${role}`;
const memo = (u) => (view[vkey(u)] ??= {});
const btn = (label, name, cls = "") => `<button class="btn ${cls}" data-do="${name}">${label}</button>`;
const facts = (f) => `<dl class="facts"><dt>Serial number</dt><dd>${esc(f.serial)}</dd><dt>Weight</dt><dd>${f.weight} g</dd><dt>Accessories</dt><dd>${f.accessories}</dd></dl>`;

function form(v = {}, extra = "") {
  const t = (n, label) => `<label><input type="checkbox" name="${n}" ${v[n] ? "checked" : ""}> ${label}</label>`;
  return `${extra}<div class="fields">
    <label>Serial number<input name="serial" autocomplete="off" value="${esc(v.serial ?? "")}"></label>
    <label>Weight in grams<input name="weight" inputmode="numeric" value="${esc(v.weight ?? "")}"></label>
    <label>Accessories in the box<input name="accessories" inputmode="numeric" value="${esc(v.accessories ?? "")}"></label></div>
    <fieldset class="ticks">${t("powersOn", "Powers on")}${t("screenIntact", "Screen is intact")}${t("unlocked", "No account lock")}</fieldset>`;
}

function blindCheck(u, takeLabel) {
  const m = memo(u);
  const verdict = !m.result ? "" : m.result.ok
    ? `<p class="verdict yes">This matches the item that was sold.</p>`
    : `<p class="verdict no">Doesn't match: ${esc(m.result.failed.join(", "))}. Don't accept it. The ${handsOf(u)} stays responsible.</p>`;
  return `${verdict}${m.result?.ok ? `<div class="row">${btn(takeLabel, "take", "main")}</div>` : ""}
    <form data-form="check"><h3>Check the item yourself</h3>
    <p>Write down what you see. You aren't shown the right answer, only whether it matches.</p>
    ${form(m.reading)}
    <div class="row">${btn("Read the item in front of me", "scan")}<button class="btn ${m.result?.ok ? "" : "main"}">Check</button></div></form>`;
}

function action(u) {
  const p = rupees(u.price), h = handsOf(u), m = memo(u);
  if (role === "bench" && benchDrawn(u) && (u.state === "ReturnOpen" || u.state === "Inbound")) {
    return blindCheck(u, u.state === "ReturnOpen" ? `Accept, and put ${p} behind it` : "Accept, and end the return");
  }
  const mine = role === h && (u.state === "Outbound" || u.state === "Inbound");
  if (role === "seller") {
    if (u.state === "Listed") return `<div class="row">${btn("Take off sale", "unlist")}</div>`;
    if (u.state === "Inbound") return blindCheck(u, "Accept the item back");
  }
  if (role === "buyer") {
    if (u.state === "Listed") return `<p>You pay now and the contract holds the money, not the seller.</p><div class="row">${btn(`Buy for ${p}`, "buy", "main")}</div>`;
    if (u.state === "Outbound") return `<h3>Open the box with the courier</h3><p>Compare the item with what the seller promised. Only accept if it's right.</p>
      ${m.record ? `${facts(m.record.facts)}<div class="row">${btn("It's right, accept it", "confirm", "main")}${btn("It's wrong, refuse it", "refuse", "bad")}</div>` : `<div class="row">${btn("Show what I bought", "reveal", "main")}</div>`}`;
    if (u.state === "Delivered") return `<div class="row">${btn("Return this item", "open", "main")}</div>`;
    if (u.state === "ReturnOpen" && !Number(u.drawBlock)) return `<h3>Courier didn't come, or wouldn't take it?</h3><p>A neutral bench is picked at random. If it accepts the item, you're refunded.</p><div class="row">${btn("Ask for a bench", "escalate")}</div>`;
  }
  if ((role === "courier" || role === "warehouse") && !mine && MOVING.includes(u.state)) {
    return blindCheck(u, `Accept, and put ${p} behind it`);
  }
  if (mine && u.state === "Inbound") {
    return `<h3>You're responsible for this item</h3><p>Hand it to the next person. If they won't take it and you think they're wrong, ask for a bench.</p><div class="row">
      ${Number(u.drawBlock) ? "" : btn("Ask for a bench", "escalate")}${role === "bench" ? "" : m.sure ? btn(`Yes, pay the seller ${p}`, "concede", "bad") : btn("It's lost or swapped", "sure", "bad")}</div>`;
  }
  return "";
}
const needsMe = (u) => {
  const h = handsOf(u);
  return ({
    seller: u.state === "Inbound", buyer: u.state === "Outbound",
    courier: h !== "courier" && ["Funded", "ReturnOpen"].includes(u.state), warehouse: h === "courier" && u.state === "Inbound",
    bench: benchDrawn(u) && ["ReturnOpen", "Inbound"].includes(u.state),
  }[role0] ?? false);
};
let role0; // role being counted by needsMe

const LOG = {
  Listed: () => "Seller locked in the item record", Bought: () => "Buyer paid into the contract",
  Accepted: (a) => `${ROLES[roleOf(a.firm)] ?? "Someone"} accepted the item`, Delivered: () => "Buyer accepted delivery",
  ReturnOpened: () => "Buyer opened a return", Refunded: () => "Buyer refunded in full", Escalated: () => "Bench requested",
  BenchDrawn: (a) => `Bench ${Object.keys(who).find((k) => same(who[k].address, a.bench))?.slice(5) ?? ""} picked at random`,
  Forfeited: (a) => `${ROLES[roleOf(a.firm)] ?? "Holder"}'s deposit paid the seller`, ReturnExpired: () => "Return pickup expired", Closed: () => "Closed",
};
const TABLE = [
  ["genuine", "The real item", "What the seller packed."], ["brick", "A brick", "Same box, same weight."],
  ["clone", "A perfect clone", "Same serial and weight. Only the chip differs."], ["broken", "The real item, screen smashed", "Someone damaged it."],
];

function slip(u, landed) {
  if (!u) return `<div class="slip"><h2>No parcels yet</h2><p>Switch to Seller and list an item to start.</p></div>`;
  const body = role === "judge"
    ? `<h3>What's really in the box?</h3><p>Swap it without telling anyone. Whoever checks next sees what you put here.</p>
       <div class="options">${TABLE.map(([k, t, d]) => `<button data-do="swap" data-kind="${k}" aria-pressed="${memo(u).kind === k}">${draw("36 8 128 110", [ITEM[k]])}<span><b>${t}</b>${d}</span></button>`).join("")}</div>`
    : u.state === "Closed" ? "" : action(u);
  return `<div class="slip"><div class="stage"><header><h2>${esc(u.name)}</h2><p class="price">${rupees(u.price)}</p></header>
    ${hands(u, landed)}</div><p class="says">${sentence(u)}</p>
    ${body ? `<div class="act">${body}</div>` : ""}
    <details class="log"${view.log ? " open" : ""}><summary>History on the blockchain</summary><ol>${u.events.map((e) => `<li><span>${LOG[e.name]?.(e.args) ?? e.name}</span>${cfg.explorer ? `<a href="${esc(cfg.explorer)}/tx/${e.tx}" target="_blank" rel="noopener">View transaction</a>` : `<code>${e.tx.slice(0, 10)}…</code>`}</li>`).join("")}</ol></details></div>`;
}

function sell() {
  return `<div class="slip"><h2>List an item</h2><p>These details are locked in now, so neither side can change the story later. They stay private; only a scrambled fingerprint goes on the blockchain.</p>
    <form class="act" data-form="list">${form({ serial: `356938${Math.floor(1e8 + Math.random() * 9e8)}`, weight: 412, accessories: 2, powersOn: true, screenIntact: true, unlocked: true },
    `<div class="fields"><label>Item name<input name="name" maxlength="60" value="Pixel 9, 128 GB"></label><label>Price in rupees<input name="price" inputmode="numeric" value="20000"></label></div>`)}
    <div class="row"><button class="btn main">List for sale</button></div></form></div>`;
}

function backers() {
  const line = (l) => ({ limit: l[2], used: l[3], overdue: l[4] });
  const s = line(st.lines.seller), k = line(st.lines.courier);
  const box = (title, text, name, l, usedLabel) => `<section class="act"><h3>${title}</h3><p>${text}</p>
    <p class="risk"><b>${rupees(l.used)}</b> of ${rupees(l.limit)} ${usedLabel}</p>
    <div class="bar"><i style="width:${Math.min(100, (Number(l.used) / Number(l.limit)) * 100 || 0)}%"></i></div>
    <dl class="facts"><dt>Free balance</dt><dd>${rupees(st.balances[name])}</dd><dt>Owed after a loss</dt><dd>${rupees(l.overdue)}</dd></dl></section>`;
  return `<div class="sheet"><div class="full"><h2>Who carries the risk</h2><p>Buyers' money is always held in full. These two backers choose to take a risk, up to a limit they set.</p><div class="pair">
    ${box("Financier", "Pays the seller 75% on delivery and is repaid when the return window ends. If an item comes back, the seller's next sales repay it first.", "financier", s, "paid early to the seller")}
    ${box("Insurer", "Puts up the courier's deposit, so a courier needs no cash of its own. A courier that loses an item owes the insurer and gets no more cover until it pays.", "insurer", k, "behind the courier now")}</div></div></div>`;
}

// ───────────── opening screen: the parcel's trip, one step at a time ─────────────
const STORY = [ // where the parcel is, then what each person's band says
  [0, "Sends the phone back", "", "", ""],
  [1, "Refunded in full", "₹20,000 at stake", "", ""],
  [2, "Refunded in full", "Free to go", "₹20,000 at stake", ""],
  [2, "Refunded in full", "Free to go", "Someone swaps the phone", ""],
  [2, "Refunded in full", "Free to go", "₹20,000 at stake", "Refuses the brick"],
  [2, "Refunded in full", "Free to go", "Loses its deposit", "Gets paid"],
];
let telling;
function tell(step = 0) {
  clearTimeout(telling);
  const [at, ...says] = STORY[step];
  const el = $("#intro");
  el.style.setProperty("--at", at);
  el.classList.toggle("swapped", step >= 3);
  el.classList.toggle("paid", step === 5);
  el.querySelectorAll(".band").forEach((b, i) => { b.classList.toggle("on", i === at); b.lastElementChild.textContent = says[i]; });
  if (step < 5) telling = setTimeout(tell, 1700, step + 1);
}
function opening(on) {
  if (on === !$("#intro").hidden) return;
  $("#intro").hidden = !on;
  document.body.classList.toggle("opening", on);
  clearTimeout(telling);
  if (on) tell(matchMedia("(prefers-reduced-motion: reduce)").matches ? 5 : 0);
}

function render(force) {
  if (!st) return;
  const tabs = Object.entries(ROLES).map(([r, label]) => {
    role0 = r;
    const n = st.units.filter(needsMe).length;
    return `<button data-role="${r}" style="--c:var(--${r})" aria-pressed="${r === role}">${label}${n ? `<span class="todo" aria-label="${n} waiting">${n}</span>` : ""}</button>`;
  }).join("");
  if (tabs !== shownTabs) $("#roles").innerHTML = shownTabs = tabs; // redrawing every refresh would drop keyboard focus
  document.documentElement.style.setProperty("--ply", `var(--${role})`);
  const purse = { seller: "seller", buyer: "buyer", courier: "courier", warehouse: "warehouse" }[role];
  $("#wallet").innerHTML = purse ? `Your balance: ${rupees(st.balances[purse])}${role === "buyer" ? btn("Add test money", "faucet", "small") : role === "courier" ? ". Your insurer covers your deposits." : ""}` : "";

  const typing = document.activeElement?.closest?.("form");
  const list = role === "buyer" || role === "seller" || role === "judge" ? st.units : st.units.filter((u) => u.state !== "Listed");
  if ((picked !== "new" || role !== "seller") && !list.some((u) => u.id === picked)) picked = list[0]?.id ?? (role === "seller" ? "new" : null);
  const u = list.find((x) => x.id === picked);
  const key = JSON.stringify([role, picked, list.map((x) => [x.id, x.state, x.hop, x.bench, x.deadline]), role === "backers" && [st.lines, st.balances]]);
  if (!force && (key === drawn || typing)) return tick();
  drawn = key;
  const before = document.querySelector(`.parcel[data-key="${picked}"]`)?.parentElement.style.getPropertyValue("--at");
  $("#main").innerHTML = role === "backers" ? backers() : `<div class="sheet"><div class="stack"><h2>Parcels</h2>
    ${role === "seller" ? `<p>${btn("List an item", "new", "small")}</p>` : ""}
    ${list.length ? "" : "<p>Nothing here yet.</p>"}
    <ul>${list.map((x) => `<li class="${x.state === "Closed" ? "done" : ""}"><button data-pick="${x.id}" aria-current="${x.id === picked}"><b>${esc(x.name)}</b><span>No. ${x.id}</span><small>${short(x)}</small></button></li>`).join("")}</ul></div>
    ${picked === "new" ? sell() : slip(u, u && seen[u.id] && seen[u.id] !== u.state)}</div>`;
  if (u) seen[u.id] = u.state;
  $('.stack [aria-current="true"]')?.scrollIntoView({ block: "nearest", inline: "center" });
  const strip = $(".hands");
  if (strip && before && before !== strip.style.getPropertyValue("--at")) { // let the parcel travel from where it was
    const now = strip.style.getPropertyValue("--at");
    strip.style.setProperty("--at", before);
    strip.offsetWidth;
    strip.style.setProperty("--at", now);
  }
  if (role === "judge" && u && !memo(u).kind) call("/api/table", { id: u.id }).then((t) => { memo(u).kind = t.kind; render(true); }).catch(fail);
  tick();
}
function tick() {
  const now = Date.now() / 1000 + skew;
  for (const el of document.querySelectorAll("[data-until]")) {
    const s = Math.max(0, Math.round(el.dataset.until - now));
    el.textContent = s ? (s >= 86400 ? `${Math.floor(s / 86400)} days` : s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`) : "a moment";
  }
}

// ───────────── doing things ─────────────
let hide;
function toast(text, bad) {
  const t = $("#toast");
  t.textContent = text; t.className = bad ? "err" : "";
  clearTimeout(hide);
  hide = setTimeout(() => (t.textContent = ""), bad ? 8000 : 4000);
}
const fail = (e) => toast(e instanceof TypeError ? "Can't reach the server. Check the connection and try again." : e.message, true);
const current = () => st.units.find((u) => u.id === picked);
const tap = (u, receiver) => call("/api/tap", { id: u.id, receiver });
function readForm(f) {
  const d = Object.fromEntries(new FormData(f));
  for (const k of ["powersOn", "screenIntact", "unlocked"]) d[k] = d[k] === "on";
  return d;
}

const DO = {
  new: async () => { picked = "new"; },
  unlist: async (u) => { await act("seller", "unlist", [BigInt(u.id)]); return "Taken off sale."; },
  buy: async (u) => { await act("buyer", "buy", [BigInt(u.id)]); return "Bought. The contract is holding your money."; },
  reveal: async (u) => { memo(u).record = await call("/api/record", await proof("buyer", u.id, "view")); },
  confirm: async (u) => {
    const { r, s } = await tap(u, who.buyer.address);
    await act("buyer", "confirmDelivery", [BigInt(u.id), u.record, r, s]);
    return "Delivery accepted.";
  },
  refuse: async (u) => { await act("buyer", "refuse", [BigInt(u.id)]); return "Refused. You've been refunded."; },
  open: async (u) => { await act("buyer", "openReturn", [BigInt(u.id)]); return "Return opened. Keep the item until someone accepts it."; },
  escalate: async (u) => { await act(person(u), "escalate", [BigInt(u.id)]); return "Picking a bench at random."; },
  sure: async (u) => { memo(u).sure = true; },
  concede: async (u) => { await act(role, "concede", [BigInt(u.id)]); return "The seller has been paid."; },
  scan: async (u) => { const m = memo(u); m.reading = (await call("/api/table", { id: u.id })).sees; m.result = null; },
  take: async (u) => {
    const p = person(u), id = BigInt(u.id), reading = memo(u).result.hash;
    if (role === "seller") { await act(p, "sellerAccept", [id]); return "Accepted. Everyone's deposit is free again."; }
    if (role === "bench") { await act(p, "benchAccept", [id, reading]); return "Accepted."; }
    const { r, s } = await tap(u, who[p].address);
    await act(p, "accept", [id, reading, r, s]);
    return u.state === "ReturnOpen" ? "Accepted. The buyer has been refunded." : "Accepted. You're responsible for it now.";
  },
  swap: async (u, el) => { await call("/api/table", { id: u.id, set: el.dataset.kind }); memo(u).kind = el.dataset.kind; },
  faucet: async () => {
    const a = who.buyer, value = 100_000_00n;
    const { nonce } = await call("/api/faucet", { address: a.address });
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
    const types = { Permit: [["owner", "address"], ["spender", "address"], ["value", "uint256"], ["nonce", "uint256"], ["deadline", "uint256"]].map(([name, type]) => ({ name, type })) };
    const sig = await a.signTypedData({ domain: { name: "Test Rupee", version: "1", chainId: cfg.chainId, verifyingContract: cfg.token }, types, primaryType: "Permit", message: { owner: a.address, spender: cfg.lastHands, value, nonce: BigInt(nonce), deadline } });
    await act("buyer", "depositWithPermit", [value, deadline, parseInt(sig.slice(130), 16), sig.slice(0, 66), "0x" + sig.slice(66, 130)]);
    return "Added ₹1,00,000 of test money.";
  },
};
const SUBMIT = {
  check: async (u, f) => {
    const m = memo(u);
    m.reading = readForm(f);
    m.result = await call("/api/check", { ...(await proof(person(u), u.id, "check")), reading: m.reading });
    setTimeout(() => $(".act")?.scrollIntoView({ block: "nearest" })); // the result sits above the form
  },
  list: async (_, f) => {
    const d = readForm(f), price = Math.round(Number(d.price) * 100);
    if (!(price > 0 && price <= 200_000_00)) throw new Error("Enter a price between ₹1 and ₹2,00,000.");
    const { record, chip } = await call("/api/records", { name: d.name, facts: d, salt: random() });
    await act("seller", "list", [BigInt(price), record, chip[0] ?? zeroHash, chip[1] ?? zeroHash]);
    await refresh();
    picked = st.units.find((u) => u.record === record).id;
    return "Listed for sale.";
  },
};
async function run(work) {
  if (busy) return;
  busy = true;
  document.querySelectorAll("main button, .wallet button").forEach((b) => (b.disabled = true));
  try {
    const said = await work();
    await refresh();
    if (said) toast(said);
    busy = false;
    document.activeElement?.blur?.();
    render(true);
  } catch (e) { // keep what was typed
    busy = false;
    fail(e);
    document.querySelectorAll("button:disabled").forEach((b) => (b.disabled = false));
  }
}

function go(r, id) { opening(false); role = r; if (id !== undefined) picked = id; location.hash = `${role}${typeof picked === "number" ? "/" + picked : ""}`; render(true); }
document.addEventListener("click", (e) => {
  const el = e.target.closest("button");
  if (!el || busy) return;
  if (el.dataset.intro === "replay") tell();
  else if (el.dataset.intro) { go("seller"); $('#roles [aria-pressed="true"]')?.focus(); }
  else if (el.dataset.role) go(el.dataset.role);
  else if (el.dataset.pick) go(role, Number(el.dataset.pick));
  else if (el.dataset.do) { e.preventDefault(); run(() => DO[el.dataset.do](current(), el)); }
});
document.addEventListener("submit", (e) => { e.preventDefault(); run(() => SUBMIT[e.target.dataset.form](current(), e.target)); });
document.addEventListener("toggle", (e) => { if (e.target.matches?.(".log")) view.log = e.target.open; }, true);

async function refresh() { st = await call("/api/state"); skew = st.now - Date.now() / 1000; }
function fromHash() { const [r, id] = location.hash.slice(1).split("/"); opening(!ROLES[r]); if (ROLES[r]) role = r; if (Number(id)) picked = Number(id); }
addEventListener("hashchange", () => { fromHash(); render(); });
fromHash();
try {
  cfg = await call("/api/config");
  who = Object.fromEntries(Object.entries(cfg.people).map(([k, p]) => [k, privateKeyToAccount(p.key)]));
  await refresh();
  render(true);
  setInterval(tick, 1000);
  setInterval(() => { if (!busy) refresh().then(() => busy || render()).catch(() => {}); }, 2500);
} catch (e) { $("#main").innerHTML = `<p class="loading">Can't load the parcels. Check that the server and chain are running, then reload.</p>`; console.error(e); }
