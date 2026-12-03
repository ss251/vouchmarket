// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";

/// @notice URC-5 token venue policy, as specified in Uniswap/URCs `URCs/urc-5.md`.
///         A token that implements it (and advertises it through ERC-165) declares which pools
///         are canonical venues for it.
enum VenueEnforcement {
    Preferred,
    Enforced,
    Disabled
}

interface IVenuePolicy {
    function venueEnforcement() external view returns (VenueEnforcement);
    function canonicalPool(PoolId poolId) external view returns (bool);
    /// @param inbound True for tokens owed to the venue, false for tokens the venue pays out.
    function venueAllowed(address venue, PoolId poolId, bool inbound) external view returns (bool);
}
