// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IUniversalResolverV2} from "../interfaces/IENSv2.sol";
import {ENSv2ReaderLib} from "./ENSv2ReaderLib.sol";
import {ENSIP31ParserLib} from "./ENSIP31ParserLib.sol";

/// @title PayeeRulesLib
/// @notice The one set of rules deciding whether an ENS name may be paid `token` right now.
///         VouchHook enforces them by reverting inside `beforeSwap`; the settlement applies the
///         same rules before each payment and records a refusal instead of paying.
library PayeeRulesLib {
    enum Refusal {
        None,
        /// No resolver for the name: unregistered, expired or unwired.
        NoEnsResolver,
        /// The resolver reverted or answered in an unexpected shape.
        ResolverReadFailed,
        /// The name has no ETH address.
        EmptyPayeeAddress,
        /// `vouch-status` pauses the name.
        PayeePaused,
        /// `payment-preference` cannot be parsed.
        MalformedPaymentPreference,
        /// `payment-preference` is set and does not list this token on this chain.
        PaymentPreferenceMismatch
    }

    function evaluate(IUniversalResolverV2 universalResolver, bytes memory dnsName, address token)
        internal
        view
        returns (Refusal refusal, ENSv2ReaderLib.Payee memory p)
    {
        ENSv2ReaderLib.ReadStatus status;
        (status, p) = ENSv2ReaderLib.readPayee(universalResolver, dnsName);
        if (status == ENSv2ReaderLib.ReadStatus.NoResolver) return (Refusal.NoEnsResolver, p);
        if (status == ENSv2ReaderLib.ReadStatus.ResolverFailed) return (Refusal.ResolverReadFailed, p);
        if (p.addr == address(0)) return (Refusal.EmptyPayeeAddress, p);
        if (!p.active) return (Refusal.PayeePaused, p);
        ENSIP31ParserLib.Verdict v = ENSIP31ParserLib.check(p.paymentPreference, block.chainid, token);
        if (v == ENSIP31ParserLib.Verdict.Malformed) return (Refusal.MalformedPaymentPreference, p);
        if (v == ENSIP31ParserLib.Verdict.NotListed) return (Refusal.PaymentPreferenceMismatch, p);
        return (Refusal.None, p);
    }
}
