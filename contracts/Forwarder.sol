// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC2771Forwarder} from "@openzeppelin/contracts/metatx/ERC2771Forwarder.sol";

/// Lets a relayer pay gas for a user's signed request. It cannot change or invent requests.
contract Forwarder is ERC2771Forwarder {
    constructor() ERC2771Forwarder("LastHands") {}
}
