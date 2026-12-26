// Publishes the source code to Sourcify so anyone can check it against the deployed contracts.
import { readFileSync } from "node:fs";
import { DEPLOYMENT } from "../server/chain.js";

const d = JSON.parse(readFileSync(DEPLOYMENT));
for (const [name, address] of [["LastHands", d.lastHands], ["TestINR", d.token], ["Forwarder", d.forwarder]]) {
  const { buildInfoId, inputSourceName } = JSON.parse(readFileSync(new URL(`../artifacts/contracts/${name}.sol/${name}.json`, import.meta.url)));
  const info = JSON.parse(readFileSync(new URL(`../artifacts/build-info/${buildInfoId}.json`, import.meta.url)));
  const r = await fetch(`https://sourcify.dev/server/v2/verify/${d.chainId}/${address}`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ stdJsonInput: info.input, compilerVersion: info.solcLongVersion, contractIdentifier: `${inputSourceName}:${name}` }),
  });
  console.log(name, r.status, await r.text(), `\n  https://repo.sourcify.dev/${d.chainId}/${address}`);
}
