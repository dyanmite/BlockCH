// Chain access: demo identities, gasless relay, and the event history.
import { readFileSync } from "node:fs";
import {
  createPublicClient, createWalletClient, fallback, http, nonceManager, keccak256, toBytes, encodeFunctionData, concat,
  decodeErrorResult, BaseError,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia, hardhat } from "viem/chains";

const artifact = (n) => JSON.parse(readFileSync(new URL(`../artifacts/contracts/${n}.sol/${n}.json`, import.meta.url)));
export const LastHands = artifact("LastHands");
export const TestINR = artifact("TestINR");
export const Forwarder = artifact("Forwarder");

export const LOCAL = !process.env.RPC_URL;
export const RPC = process.env.RPC_URL || "http://127.0.0.1:8545";
export const DEPLOYMENT = new URL(LOCAL ? "../deployment.local.json" : "../deployment.json", import.meta.url);
if (!LOCAL && (!process.env.PRIVATE_KEY || !process.env.DEMO_SEED)) {
  throw new Error("Set PRIVATE_KEY and DEMO_SEED in .env (see .env.example).");
}

export const chain = LOCAL ? hardhat : baseSepolia;
const chainId = chain.id;
// Multicall keeps us inside public RPC rate limits; the local chain has no multicall contract.
export const pub = createPublicClient({ chain, transport: http(RPC), pollingInterval: LOCAL ? 100 : 1000, batch: LOCAL ? undefined : { multicall: true } });
// Base's own public node returns only 200 blocks of events per request; these two allow at least 50,000.
export const history = LOCAL ? pub : createPublicClient({
  chain, transport: fallback([http("https://base-sepolia-rpc.publicnode.com"), http("https://base-sepolia.gateway.tenderly.co")]),
});
export const demoKey = (role) => keccak256(toBytes(`${process.env.DEMO_SEED || "local-demo"}:${role}`));
export const relayer = privateKeyToAccount(process.env.PRIVATE_KEY || demoKey("relayer"), { nonceManager });
const wallet = createWalletClient({ chain, transport: http(RPC), account: relayer });

// Demo people. Their money is play money, so the server may hand these keys to any browser.
export const ROLES = ["seller", "buyer", "courier", "rider", "warehouse", "bench1", "bench2", "bench3", "financier", "insurer"];
export const people = Object.fromEntries(ROLES.map((r) => [r, privateKeyToAccount(demoKey(r))]));

let queue = Promise.resolve();
/** One relayer, one nonce sequence: transactions go out strictly in order. */
export function send(tx) {
  const run = queue.then(async () => {
    const hash = tx.bytecode ? await wallet.deployContract(tx) : await wallet.writeContract(tx);
    const receipt = await pub.waitForTransactionReceipt({ hash, confirmations: LOCAL ? 1 : 2 }) /* public nodes lag each other by a block */;
    if (receipt.status !== "success") throw new Error("The transaction failed on-chain.");
    return receipt;
  });
  queue = run.catch(() => {});
  return run;
}

export const forwardTypes = {
  ForwardRequest: [
    { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
    { name: "gas", type: "uint256" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint48" },
    { name: "data", type: "bytes" },
  ],
};

/** Execute a signed request, paying its gas. Only calls to LastHands are relayed. */
export async function relay(d, { from, data, deadline, signature }) {
  try {
    // Dry run as the forwarder would call it, to get the contract's own error.
    await pub.call({ account: d.forwarder, to: d.lastHands, data: concat([data, from]) });
  } catch (e) {
    throw new Error(reason(e));
  }
  return send({
    address: d.forwarder, abi: Forwarder.abi, functionName: "execute",
    args: [{ from, to: d.lastHands, value: 0n, gas: 700_000n, deadline: Number(deadline), data, signature }],
    gas: 900_000n,
  });
}

/** Sign and relay on behalf of a demo person (setup and automated demo only). */
export async function actAs(d, account, functionName, args) {
  const data = encodeFunctionData({ abi: LastHands.abi, functionName, args });
  const nonce = await pub.readContract({ address: d.forwarder, abi: Forwarder.abi, functionName: "nonces", args: [account.address] });
  const deadline = Math.floor(Date.now() / 1000) + 3600;
  const signature = await account.signTypedData({
    domain: { name: "LastHands", version: "1", chainId, verifyingContract: d.forwarder },
    types: forwardTypes, primaryType: "ForwardRequest",
    message: { from: account.address, to: d.lastHands, value: 0n, gas: 700_000n, nonce, deadline, data },
  });
  return relay(d, { from: account.address, data, deadline, signature });
}

const MESSAGES = {
  WrongState: "This parcel has already moved on. Refresh and check its current step.",
  NotAllowed: "This person can't do that for this parcel.",
  TooLate: "The deadline for this step has passed.",
  TooEarly: "The deadline hasn't passed yet.",
  RecordMismatch: "The item record doesn't match the one the seller locked in.",
  TagSignatureInvalid: "The item's chip didn't sign. This isn't the item that was sold.",
  OverDeviceCap: "This item is worth more than this device is allowed to accept.",
  NotEnoughBalance: "Not enough free balance to cover this item.",
  BadInput: "Some of the details are missing or not valid.",
};

export function reason(e) {
  const hit = e instanceof BaseError && e.walk((x) => typeof (x.data?.data ?? x.data) === "string");
  const data = hit && (hit.data?.data ?? hit.data);
  if (data && data !== "0x") {
    try {
      const { errorName } = decodeErrorResult({ abi: LastHands.abi, data });
      return MESSAGES[errorName] ?? errorName;
    } catch {}
  }
  return "The network rejected this request. Try again.";
}
