// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title TestStock
/// @notice A Sepolia test copy of a Robinhood Stock Token (tNVDA, tANT, tSPCX, tCOIN, tSPY) or of
///         the quote currency (tUSDC). It carries no value: its only job is to let charter-bound
///         agents trade at the price the reporter reads from the real Robinhood Chain pools.
///         Only the issuer can mint, to stock the pool keeper's inventory and the demo bidders.
contract TestStock is ERC20 {
    address public immutable issuer;
    uint8 private immutable _decimals;

    error OnlyIssuer(address caller);

    constructor(string memory name_, string memory symbol_, uint8 decimals_, address issuer_) ERC20(name_, symbol_) {
        _decimals = decimals_;
        issuer = issuer_;
    }

    function decimals() public view override returns (uint8) {
        return _decimals;
    }

    function mint(address to, uint256 amount) external {
        if (msg.sender != issuer) revert OnlyIssuer(msg.sender);
        _mint(to, amount);
    }
}
