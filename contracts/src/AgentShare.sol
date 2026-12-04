// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Burnable} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Burnable.sol";

interface IMigrationGate {
    function migratingShare() external view returns (address);
}

/// @title AgentShare
/// @notice The listed shares of one agent. The whole supply is minted once, at listing, and sold
///         through the Uniswap Liquidity Launchpad. Holders burn shares when they redeem at NAV
///         after a delisting, so the supply only ever falls.
contract AgentShare is ERC20Burnable {
    /// @notice The agent's governed treasury, whose holdings back these shares.
    address public immutable treasury;
    /// @notice VouchMarket, which listed these shares.
    address public immutable market;
    /// @notice Uniswap's LBPStrategy, which holds the pool's shares until migration.
    address public immutable lbpStrategy;

    /// @notice The strategy pays shares to the treasury only while VouchMarket runs the migration.
    error MigrateThroughMarket();

    constructor(
        string memory name_,
        string memory symbol_,
        uint256 supply,
        address mintTo,
        address treasury_,
        address lbpStrategy_
    ) ERC20(name_, symbol_) {
        treasury = treasury_;
        market = msg.sender;
        lbpStrategy = lbpStrategy_;
        _mint(mintTo, supply);
    }

    /// @dev LBPStrategy.migrate pays shares to the treasury both when it succeeds (leftover dust)
    ///      and when it catches a failure (the whole pool reserve). Allowing it only inside
    ///      VouchMarket.migrate, which guarantees the gas, means a caller who starves the migration
    ///      reverts instead of skipping the share pool.
    function _update(address from, address to, uint256 value) internal override {
        if (from == lbpStrategy && to == treasury && IMigrationGate(market).migratingShare() != address(this)) {
            revert MigrateThroughMarket();
        }
        super._update(from, to, value);
    }
}
