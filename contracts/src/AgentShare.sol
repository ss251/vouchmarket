// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Burnable} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Burnable.sol";

/// @title AgentShare
/// @notice The listed shares of one agent. The whole supply is minted once, at listing, and sold
///         through the Uniswap Liquidity Launchpad. Holders burn shares when they redeem at NAV
///         after a delisting, so the supply only ever falls.
contract AgentShare is ERC20Burnable {
    /// @notice The agent's governed treasury, whose holdings back these shares.
    address public immutable treasury;

    constructor(string memory name_, string memory symbol_, uint256 supply, address mintTo, address treasury_)
        ERC20(name_, symbol_)
    {
        treasury = treasury_;
        _mint(mintTo, supply);
    }
}
