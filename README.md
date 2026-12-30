# LastHands

**Whoever accepts a parcel is responsible for it, with money behind the promise.**

**[Watch the 4-minute demo](https://youtu.be/a7Z8pIksPDY)** | [Live contract on Base Sepolia](https://sepolia.basescan.org/address/0x1d122e8E17B5E0AC8768E1f865859572aa5CC4d2) | [Verified source](https://repo.sourcify.dev/84532/0x1d122e8E17B5E0AC8768E1f865859572aa5CC4d2) | [Set it up](#run-it)

Team Paradise. Track 3, Returns and Disputes. Built for third-party warehouses that ship serialised goods (phones, laptops, cameras) for many independent sellers.

## The problem

A buyer returns a brick instead of a phone, or the phone is swapped in the warehouse. The buyer, courier, warehouse and seller blame each other, and the seller often pays.

- Large US retailers estimated about 9% of returns were fraudulent ([NRF and Happy Returns 2025, reported here](https://www.clickpost.ai/en-us/blog/return-fraud-statistics)).
- In India, Delhivery's optional loss cover pays up to ₹30,000 per shipment, but [does not apply to customer returns](https://help.delhivery.com/docs/protect).
- We did not pick commingling: Amazon [ended it for stock shipped from 31 March 2026](https://ppc.land/amazon-ends-fba-commingling-on-march-31-what-really-changes-for-sellers/).

## How it works

1. The seller locks in a description of the item. Only a salted hash goes on-chain.
2. The buyer pays the contract, not the seller.
3. Each person who takes the item checks it **without being shown the right answer**, then accepts. Accepting locks the item's full price from them (or their insurer) and frees the previous holder.
4. The buyer opens the box with the courier and accepts. A financier can now pay the seller 75% early.
5. On a return, one transaction refunds the buyer in full **and** makes the courier liable.
6. If an item can't be passed on, the holder can ask for a neutral bench, picked at random.
7. If nobody accepts it by the deadline, the holder's deposit pays the seller.

No judge decides who is guilty. Whoever accepted the item last, and can't hand over the same one, pays.

```mermaid
stateDiagram-v2
    [*] --> Listed: list
    Listed --> Funded: buy
    Funded --> Outbound: accept (deposit locked)
    Funded --> Closed: timeout, buyer refunded
    Outbound --> Outbound: accept
    Outbound --> Delivered: confirmDelivery
    Outbound --> Inbound: refuse or timeout, buyer refunded
    Delivered --> ReturnOpen: openReturn
    Delivered --> Closed: timeout, seller paid
    ReturnOpen --> Inbound: accept or benchAccept, buyer refunded
    ReturnOpen --> Delivered: timeout
    Inbound --> Inbound: accept
    Inbound --> Closed: sellerAccept or benchAccept, deposit back
    Inbound --> Closed: concede or timeout, deposit pays seller
```

## Who distrusts whom, and why Web3

| Party | What they gain by changing the record |
|---|---|
| Buyer | Refund for an item they kept |
| Courier, warehouse | Avoid paying for a loss |
| Seller | Compensation for an item that came back fine |
| Platform | It holds the money, judges the dispute, and may run the warehouse |

**Could a normal database do this?** For evidence, yes: signed logs are enough. But whoever hosts the database can also be the one who owes the money. Here the deposit pays out without the loser's or the host's consent. The operator can admit couriers and publish bench panels, but has no function to move money, pause the contract, or change a listed item. If all parties already trust one insurer to hold everyone's money, they don't need this.

## The physical link, and what happens if it lies

The link is the serial number, weight, accessories, three condition checks, and optionally a P-256 chip on the item that signs each handover. The contract checks that signature, bound to one item, one handover and one receiver.

| Who lies | Result |
|---|---|
| Receiver accepts without looking | They own the problem at the next handover |
| Buyer and rider agree to fake a return | Buyer is refunded; the courier's deposit pays the seller |
| Rider and buyer steal it on the way out | Buyer is refunded; the courier must return it or pay |
| Perfect clone (same serial and weight) | The chip can't sign, so `accept` reverts |
| Seller falsely refuses a good return | Holder uses a bench; refusing earns the seller nothing |
| One bribed bench takes a brick from a buyer | That bench is now liable, and a different bench must agree or it pays |
| Our server lies about a check | It can mislead someone, but it can't sign for them or move money |

## Limits we designed out, and what is left

| Limit | What we did | What remains |
|---|---|---|
| Fast payouts vs return windows | Escrow always keeps 100% until the window closes. Early payout is a financier's own money, up to a limit they set | The financier can lose money on a seller who disappears |
| Couriers won't lock up cash | An insurer can back a courier up to a limit. At 12% a year, ₹20,000 for 3 days costs about ₹20 | No courier or insurer has agreed to this yet |
| A bribed arbiter | Random bench, one draw per leg, and it carries liability when taking from a buyer | The bench that ends a return is trusted. A bench can wrongly refuse. The block producer could influence the draw: use a VRF in production |
| Clones | On-chain chip check | A chip proves the chip is there. Moving it to another item, or swapping internal parts, can still pass |
| Theft on the way out | Same rule both ways | The deposit covers the sale price, nothing more |

Also true: condition is judged by three simple checks, not a full diagnostic. A stolen buyer key could confirm a delivery. The contract has not been professionally audited.

**Money in India:** the prototype uses play money. Stablecoins have [no clear legal status for payments](https://www.mondaq.com/india/fin-tech/1729158/stablecoins-in-india-a-regulatory-conundrum), so a real launch needs legal advice and a licensed payment partner.

## What is new

Courier deposits, on-chain returns and blind warehouse checks all existed before us. Our combination is that one blind check both refunds the buyer and puts the receiver's own money behind the item. We found no source that does this, but our search was limited.

Closest work: [Hasan and Salah 2018](https://doi.org/10.1109/access.2018.2866512) (multi-courier deposits), [Wang 2019](https://doi.org/10.1109/access.2019.2933860) (returns and pre-verification), [Lahcen 2023](https://doi.org/10.1051/e3sconf/202346900026) (proof of return), [blind receiving](https://packagex.io/blog/what-is-blind-receiving) (warehouse practice).

## Architecture

| Part | Job |
|---|---|
| `contracts/LastHands.sol` | Escrow, custody, deposits, credit lines, benches, timeouts |
| `contracts/Forwarder.sol` | OpenZeppelin forwarder, so people sign and never need gas |
| `contracts/TestINR.sol` | Play money anyone can mint |
| `server/` | Pays gas, stores private item details, runs blind checks, triggers due timers |
| `web/` | One app with a view for each role |

**Privacy.** On-chain: salted hashes, amounts, account addresses and timing. Off-chain: serials, weights, conditions, names. Trade volumes per account are still visible.

**Security.** Checks-effects-interactions, reentrancy guard, withdraw-only payouts, value cap per device, replay-protected signatures, a timeout exit from every live state.

## Cost

Measured gas, including the gasless wrapper:

| Action | Gas |
|---|---|
| list | 184,205 |
| buy | 79,316 |
| accept | 140,209 |
| confirmDelivery | 127,240 |
| openReturn | 51,430 |
| sellerAccept | 58,760 |
| concede | 90,788 |

At Base mainnet's gas price on 26 December 2026 (0.006 gwei, ETH at ₹1,54,152), a sale costs about ₹0.59 and a full return adds about ₹0.36. The closing `timeout` was estimated at 100,000 gas. Prices move.

## Run it

You need [Git](https://git-scm.com) and [Node.js](https://nodejs.org) 22 or newer. This runs on your own computer with a local test blockchain, so you need no wallet, no test ETH and no `.env` file. Ports 8545 and 4310 must be free.

**1. Download, install and build**

```
git clone https://github.com/dyanmite/BlockCH.git
cd BlockCH
npm install
npm run build
```

**2. Start the local blockchain** and leave it running

```
npm run chain
```

**3. Open a second terminal in the same folder**, put the contracts on it and start the app

```
npm run deploy:local
npm start
```

**4. Open http://localhost:4310**

If you restart the local blockchain, repeat step 3.

### Try it: the phone that became a brick

Click **Open the app**, then play every role through the tabs:

1. **Seller**: List for sale. **Buyer**: Buy.
2. **Courier**: Read the item in front of me, Check, Accept.
3. **Buyer**: Show what I bought, accept it, then Return this item.
4. **Courier**: read, check and accept again. The buyer is refunded in that same transaction.
5. **Warehouse**: read, check and accept. **Judge**: choose A brick.
6. **Seller**: read and check. It doesn't match.
7. **Warehouse**: It's lost or swapped, then confirm. Its deposit pays the seller.

Each handover has a 5-minute timer. To see the chip check, start a new parcel, choose **A perfect clone** as the Judge after the buyer pays, and try to accept it as the Courier.

### Test it

Check it: `npm test` runs 32 contract tests, including a randomised one that no money ever leaks. `npm run demo` runs the fraud stories against the running app. To include the timer story, set `SHIP_TIME=10 LEG_TIME=12 RETURN_WINDOW=10 PICKUP_TIME=8 BENCH_TIME=12` before `npm run deploy:local`.

## Put it on Base Sepolia

You don't need this to try the app. `testnet:keys` creates the `.env` file; [`.env.example`](.env.example) explains each setting. Never commit `.env`.

```
npm run testnet:keys     # makes a throwaway wallet in .env and prints its address
npm run testnet:deploy   # after sending that address a little test ETH
npm run testnet:verify   # publishes the source code
npm run testnet:start    # or testnet:clean, which hides parcels that are already finished
```

Our live deployment on Base Sepolia (chain ID 84532). Deploying again writes new addresses to `deployment.json`.

| Contract | Address | Explorer | Source |
|---|---|---|---|
| LastHands | `0x1d122e8E17B5E0AC8768E1f865859572aa5CC4d2` | [View on BaseScan](https://sepolia.basescan.org/address/0x1d122e8E17B5E0AC8768E1f865859572aa5CC4d2) | [Verified on Sourcify](https://repo.sourcify.dev/84532/0x1d122e8E17B5E0AC8768E1f865859572aa5CC4d2) |
| TestINR | `0x89C30F7B319e3d944df0D36D91A9B2b17C43A441` | [View on BaseScan](https://sepolia.basescan.org/address/0x89C30F7B319e3d944df0D36D91A9B2b17C43A441) | [Verified on Sourcify](https://repo.sourcify.dev/84532/0x89C30F7B319e3d944df0D36D91A9B2b17C43A441) |
| Forwarder | `0xfCd00B5593F784A9e66542685B8BCD18c17C75BA` | [View on BaseScan](https://sepolia.basescan.org/address/0xfCd00B5593F784A9e66542685B8BCD18c17C75BA) | [Verified on Sourcify](https://repo.sourcify.dev/84532/0xfCd00B5593F784A9e66542685B8BCD18c17C75BA) |

**Demo only:** the server gives every visitor the demo people's keys, so anyone with the link can act as anyone. That is fine for play money. A real version keeps each key on its owner's device.


## Tools used

Much of the code and documentation was written with Claude Code, Anthropic's AI coding tool. Built with Solidity, OpenZeppelin, Hardhat, viem and Node.js.
