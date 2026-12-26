// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";

/// Play money for the testnet. Anyone can mint, so it is worth nothing on purpose.
contract TestINR is ERC20, ERC20Permit {
    constructor() ERC20("Test Rupee", "tINR") ERC20Permit("Test Rupee") {}

    function decimals() public pure override returns (uint8) {
        return 2;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}
