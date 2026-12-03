// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ENSv2ReaderLib} from "../../src/libraries/ENSv2ReaderLib.sol";
import {IUniversalResolverV2} from "../../src/interfaces/IENSv2.sol";

/// @notice Exposes ENSv2ReaderLib so `forge test --gas-report` can measure one live payee read.
contract ENSv2ReaderHarness {
    IUniversalResolverV2 public immutable universalResolver;

    constructor(IUniversalResolverV2 ur) {
        universalResolver = ur;
    }

    function readPayee(bytes calldata dnsName)
        external
        view
        returns (ENSv2ReaderLib.ReadStatus status, ENSv2ReaderLib.Payee memory payee)
    {
        return ENSv2ReaderLib.readPayee(universalResolver, dnsName);
    }

    function dnsEncode(string calldata name) external pure returns (bool ok, bytes memory out) {
        return ENSv2ReaderLib.dnsEncode(name);
    }
}
