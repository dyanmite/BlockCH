// Deploys the contracts and sets up the demo network. Local by default; set RPC_URL etc. in .env for a testnet.
import { writeFileSync } from "node:fs";
import { formatEther } from "viem";
import { LastHands, TestINR, Forwarder, pub, relayer, send, people, actAs, chain, LOCAL, DEPLOYMENT } from "../server/chain.js";

if (LOCAL) await pub.request({ method: "hardhat_setBalance", params: [relayer.address, "0x56bc75e2d63100000"] }); // 100 pretend ETH
const balance = await pub.getBalance({ address: relayer.address });
console.log(`Network ${chain.id}, deployer ${relayer.address}, ${formatEther(balance)} ETH`);
if (balance === 0n) throw new Error("The deployer has no test ETH. Use a Base Sepolia faucet first.");

const t = (k, v) => Number(process.env[k] || v); // seconds; short on purpose so a demo fits in minutes
const times = { ship: t("SHIP_TIME", 1800), leg: t("LEG_TIME", 300), window: t("RETURN_WINDOW", 900), pickup: t("PICKUP_TIME", 600), bench: t("BENCH_TIME", 300) };
const deploy = async (a, args = []) => (await send({ abi: a.abi, bytecode: a.bytecode, args })).contractAddress;
const token = await deploy(TestINR);
const forwarder = await deploy(Forwarder);
const receipt = await send({ abi: LastHands.abi, bytecode: LastHands.bytecode, args: [token, relayer.address, forwarder, times] });
const d = {
  chainId: chain.id, token, forwarder, lastHands: receipt.contractAddress, operator: relayer.address,
  block: Number(receipt.blockNumber), times, explorer: chain.blockExplorers?.default.url ?? "",
};
writeFileSync(DEPLOYMENT, JSON.stringify(d, null, 2));

const p = people;
const op = (functionName, args) => send({ address: d.lastHands, abi: LastHands.abi, functionName, args });
await op("setCustodian", [p.courier.address, true]);
await op("setCustodian", [p.warehouse.address, true]);
await op("addPanel", [[p.bench1.address, p.bench2.address, p.bench3.address]]);

const rupees = (n) => BigInt(n) * 100n;
const money = { buyer: 500_000, warehouse: 300_000, bench1: 100_000, bench2: 100_000, bench3: 100_000, financier: 1_000_000, insurer: 1_000_000 };
for (const [who, n] of Object.entries(money)) await fundPerson(p[who], rupees(n));
await actAs(d, p.courier, "setDevice", [p.rider.address, rupees(50_000)]);
await actAs(d, p.warehouse, "setDevice", [p.warehouse.address, rupees(200_000)]);
await actAs(d, p.financier, "setOffer", [p.seller.address, rupees(300_000), 100]);
await actAs(d, p.seller, "chooseGuarantor", [p.financier.address, 100]);
await actAs(d, p.insurer, "setOffer", [p.courier.address, rupees(300_000), 0]);
await actAs(d, p.courier, "chooseGuarantor", [p.insurer.address, 0]);
console.log(d);

async function fundPerson(account, amount) {
  await send({ address: token, abi: TestINR.abi, functionName: "mint", args: [account.address, amount] });
  const nonce = await pub.readContract({ address: token, abi: TestINR.abi, functionName: "nonces", args: [account.address] });
  const expiry = BigInt(Math.floor(Date.now() / 1000) + 3600);
  const sig = await account.signTypedData({
    domain: { name: "Test Rupee", version: "1", chainId: chain.id, verifyingContract: token },
    types: { Permit: [{ name: "owner", type: "address" }, { name: "spender", type: "address" }, { name: "value", type: "uint256" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }] },
    primaryType: "Permit",
    message: { owner: account.address, spender: d.lastHands, value: amount, nonce, deadline: expiry },
  });
  await actAs(d, account, "depositWithPermit", [amount, expiry, Number(BigInt("0x" + sig.slice(130))), sig.slice(0, 66), "0x" + sig.slice(66, 130)]);
}
