# Demo and Q&A

## Video, about 3 minutes

| Time | Show | Say |
|---|---|---|
| 0:00 | Opening screen, Play again | "A phone goes back, and a brick arrives. Who pays? Today, usually the seller." |
| 0:20 | Seller: list. Buyer: buy | "The seller locks in what they're selling. The contract holds the money, not the seller." |
| 0:45 | Courier: check, accept. Buyer: accept | "The courier isn't told the right answer. By accepting, ₹20,000 goes on the line." |
| 1:10 | Buyer: return. Courier: accept | "One tap: the buyer has their full refund, and the courier is responsible." |
| 1:30 | Warehouse: accept. Judge: swap in the brick | "Now someone in the warehouse steals it." |
| 1:50 | Seller: check, then Warehouse: "It's lost or swapped" | "The seller refuses. Nobody argues. The warehouse pays." Hold on the red stamp. |
| 2:15 | New parcel, Judge: perfect clone, Courier: accept | "Same serial, same weight. The chip can't sign, so the contract says no." |
| 2:35 | Block explorer, Backers tab | "Every step is on-chain. Buyers are always covered in full." |
| 2:50 | README limits table | "What we don't solve yet, honestly." |

Live final: give a judge a phone open on the Judge tab and let them choose the swap. Phones must be on the same Wi-Fi as the laptop. Keep the video as a backup.

## Slides (5 to 7)

1. A brick in a phone box: who pays?
2. The gap: courier cover that excludes customer returns
3. The rule: whoever accepts it is responsible for it
4. Why a database isn't enough: the host may owe the money
5. How it works: the parcel strip, the physical link, what if it lies
6. Live demo
7. Limits, cost per order, first pilot

## Hard questions

**Isn't this just signed logs?** For evidence, yes. Logs don't pay anyone. Here the deposit is already locked, and no host or loser can stop it.

**Who says the reading is true?** Nobody. A false reading moves the bill to the person who made it.

**Can you change the rules or take the money?** No. The operator can only admit couriers and publish bench panels for new listings. Show the `operator` checks in the contract.

**Isn't the bench a central judge?** It is the one trusted piece. It only sees items nobody will take, it's drawn at random, and it is liable for what it takes from a buyer.

**Why would a courier agree?** A clean handover clears them, with proof. An insurer can put up the deposit. We haven't signed one up, and that's our biggest risk.

**What if the seller vanishes after being paid early?** The buyer is still refunded in full. The financier chose that risk and its limit.

**What if the chip is moved to a brick?** Serial, weight and condition checks still apply. Swapped internal parts can get through.

**Is the chip real in this demo?** No, the server plays the chip. The contract's signature check is real. [NXP's NTAG X DNA](https://www.nxp.com/docs/en/data-sheet/NTAG_X_DNA.pdf) lists P-256 signing, but we haven't connected one.

**Does this work at Amazon?** We don't claim that. We start with warehouses serving many small sellers.

**What did you take from others?** Courier deposits and blind checks. We joined them on the return trip.
