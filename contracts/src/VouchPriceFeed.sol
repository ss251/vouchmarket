// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title VouchPriceFeed
/// @notice On-chain end of the price reporter. For each test stock the reporter posts a five-minute
///         time-weighted price read from the matching Robinhood Chain Uniswap pool and cross-checked
///         against Hyperliquid, with the time it observed it and whether the US market is open. When
///         the two sources disagree it marks the token stale, and CharterSettlement refuses to trade
///         it until a fresh price lands. Each charter also sets the oldest price it accepts.
///
///         A price is in quote-token base units for one whole token (10 ** token decimals), so with
///         the 6-decimal test USDC a $150.25 stock is posted as 150_250_000.
contract VouchPriceFeed {
    struct Price {
        uint128 price;
        uint64 updatedAt;
        bool marketOpen;
        bool stale;
    }

    address public immutable owner;
    mapping(address reporter => bool) public isReporter;
    mapping(address token => Price) internal _prices;

    event ReporterSet(address indexed reporter, bool allowed);
    event PricePosted(address indexed token, uint256 price, uint64 observedAt, bool marketOpen);
    event PriceMarkedStale(address indexed token);
    event OlderPriceIgnored(address indexed token, uint64 observedAt, uint64 updatedAt);

    error OnlyOwner(address caller);
    error OnlyReporter(address caller);
    error InvalidPrice(address token, uint256 price);
    error ObservedInFuture(uint64 observedAt);
    error LengthMismatch();

    constructor(address owner_) {
        owner = owner_;
    }

    function setReporter(address reporter, bool allowed) external {
        if (msg.sender != owner) revert OnlyOwner(msg.sender);
        isReporter[reporter] = allowed;
        emit ReporterSet(reporter, allowed);
    }

    /// @notice Post fresh prices observed at `observedAt`; each one clears the token's stale mark.
    ///         A charter's price-age limit runs from `observedAt`. A price observed before the one
    ///         already stored is ignored, so a late transaction never rolls a price back.
    function post(address[] calldata tokens, uint256[] calldata prices, uint64 observedAt, bool marketOpen) external {
        if (!isReporter[msg.sender]) revert OnlyReporter(msg.sender);
        if (tokens.length != prices.length) revert LengthMismatch();
        if (observedAt > block.timestamp) revert ObservedInFuture(observedAt);
        for (uint256 i; i < tokens.length; ++i) {
            uint256 p = prices[i];
            if (p == 0 || p > type(uint128).max) revert InvalidPrice(tokens[i], p);
            uint64 updatedAt = _prices[tokens[i]].updatedAt;
            if (observedAt < updatedAt) {
                emit OlderPriceIgnored(tokens[i], observedAt, updatedAt);
                continue;
            }
            _prices[tokens[i]] = Price({price: uint128(p), updatedAt: observedAt, marketOpen: marketOpen, stale: false});
            emit PricePosted(tokens[i], p, observedAt, marketOpen);
        }
    }

    /// @notice Mark tokens stale when the reporter's sources disagree; trading in them stops.
    function markStale(address[] calldata tokens) external {
        if (!isReporter[msg.sender]) revert OnlyReporter(msg.sender);
        for (uint256 i; i < tokens.length; ++i) {
            _prices[tokens[i]].stale = true;
            emit PriceMarkedStale(tokens[i]);
        }
    }

    function priceOf(address token) external view returns (Price memory) {
        return _prices[token];
    }

    function latest(address token)
        external
        view
        returns (uint256 price, uint64 updatedAt, bool stale, bool marketOpen)
    {
        Price memory p = _prices[token];
        return (p.price, p.updatedAt, p.stale, p.marketOpen);
    }
}
