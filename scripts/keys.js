// Creates .env with a fresh throwaway testnet wallet. Never put a wallet with real money in it.
import { existsSync, writeFileSync } from "node:fs";
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts";

const file = new URL("../.env", import.meta.url);
if (existsSync(file)) throw new Error(".env already exists. Delete it yourself if you really want new keys.");
const key = generatePrivateKey();
writeFileSync(file, `RPC_URL=https://sepolia.base.org\nPRIVATE_KEY=${key}\nDEMO_SEED=${generatePrivateKey()}\n`, { mode: 0o600 });
console.log(`Created .env. Send a little Base Sepolia test ETH to ${privateKeyToAddress(key)} and then run: npm run testnet:deploy`);
