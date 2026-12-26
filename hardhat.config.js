import { defineConfig } from "hardhat/config";

export default defineConfig({
  solidity: { version: "0.8.28", settings: { evmVersion: "cancun", optimizer: { enabled: true, runs: 200 }, viaIR: true } },
  paths: { tests: { solidity: "./test" } },
  test: { solidity: { fuzz: { runs: 256 }, invariant: { runs: 64, depth: 100 } } },
  networks: { node: { type: "edr-simulated", chainId: 31337, mining: { auto: true, interval: 2000 } } },
});
