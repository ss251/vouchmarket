// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {VouchPriceFeed} from "./VouchPriceFeed.sol";

/// @title CharterSettlement
/// @notice An agent treasury trades only inside its charter, and only through this contract.
///
///         A charter names the assets the agent may hold, the automatic per-trade limit, a daily
///         limit, the largest share of NAV one asset may reach, a price band around the reporter's
///         price (tighter while the US market is open), the oldest price it accepts, an expiry and
///         a guardian. The treasury adopts it once and can never loosen it.
///
///         Path a: `trade` settles at once when the trade is inside the automatic limit.
///         Path b: `requestTrade` holds a larger trade until the guardian approves it; every other
///         rule is checked again at approval.
///
///         Every swap runs in a StockPoolHook pool, pays from the treasury and pays out only to the
///         treasury, so no charter path can move funds anywhere else.
contract CharterSettlement is IUnlockCallback {
    using SafeERC20 for IERC20;

    struct Charter {
        address guardian;
        uint64 expiry;
        uint128 maxTradeQuote;
        uint128 dailyLimitQuote;
        uint16 maxWeightBps;
        uint16 bandBpsOpen;
        uint16 bandBpsClosed;
        uint32 maxPriceAge;
        /// @notice Anyone may delist the agent once NAV per share (quote units per whole share) falls below this.
        uint128 navFloorPerShare;
        address[] assets;
    }

    struct HeldTrade {
        address treasury;
        address asset;
        bool buy;
        bool open;
        uint128 amountIn;
        uint128 minAmountOut;
    }

    struct Quote {
        uint256 notional;
        uint256 refPrice;
        uint256 bandBps;
        uint256 unit;
    }

    uint256 internal constant BPS = 10_000;
    uint256 public constant MAX_ASSETS = 8;
    uint16 public constant MAX_BAND_BPS = 2_000;

    IPoolManager public immutable poolManager;
    VouchPriceFeed public immutable feed;
    IERC20 public immutable quote;
    /// @notice Registers stock pools and wires the hook and the delister, each once.
    address public immutable registrar;

    address public stockPoolHook;
    /// @notice VouchMarket, which halts a treasury for good when its agent is delisted.
    address public delister;

    mapping(address treasury => Charter) internal _charters;
    mapping(address treasury => bytes32) public charterHash;
    /// @notice Treasuries allowed to adopt a charter (and so to trade in the stock pools).
    mapping(address treasury => bool) public approvedTreasury;
    mapping(address treasury => mapping(address asset => bool)) public allowedAsset;
    mapping(address treasury => bool) public halted;
    mapping(address treasury => bool) public delisted;
    mapping(address treasury => mapping(uint256 day => uint256)) public spentOnDay;
    mapping(address asset => PoolKey) internal _pools;
    mapping(address asset => uint256) public assetUnit;
    mapping(uint256 id => HeldTrade) public heldTrades;
    uint256 public nextHeldTradeId;

    event StockPoolRegistered(address indexed asset, bytes32 indexed poolId);
    event TreasuryApproved(address indexed treasury);
    event CharterAdopted(address indexed treasury, bytes32 indexed charterHash, address guardian, uint64 expiry);
    /// @notice `feedPrice` and `execPrice` are quote units per whole asset.
    event TradeSettled(
        address indexed treasury,
        address indexed tokenIn,
        address indexed tokenOut,
        uint256 amountIn,
        uint256 amountOut,
        uint256 feedPrice,
        uint256 execPrice
    );
    event TradeHeld(uint256 indexed id, address indexed treasury, address indexed asset, bool buy, uint256 amountIn);
    event HeldTradeApproved(uint256 indexed id, address indexed guardian);
    event TradeCancelled(uint256 indexed id);
    event Liquidated(address indexed treasury, address indexed asset, uint256 amountIn, uint256 amountOut);
    event SweptToRedemption(address indexed treasury, address indexed to, uint256 amount);
    event Halted(address indexed treasury, address by);
    event Resumed(address indexed treasury);
    event Delisted(address indexed treasury);

    error OnlyRegistrar(address caller);
    error AlreadySet();
    error InvalidPool();
    error InvalidCharter();
    error CharterAlreadyAdopted(address treasury);
    error TreasuryNotApproved(address treasury);
    error NoCharter(address treasury);
    error CharterExpired(address treasury, uint64 expiry);
    error TreasuryHalted(address treasury);
    error AssetNotInCharter(address asset);
    error PriceStale(address asset);
    error OverTradeLimit(uint256 notional, uint256 limit);
    error OverDailyLimit(uint256 spent, uint256 limit);
    error PriceOutOfBand(uint256 execPrice, uint256 refPrice, uint256 bandBps);
    error OverWeight(address asset, uint256 weightBps, uint256 maxWeightBps);
    error InsufficientOutput(uint256 amountOut, uint256 minAmountOut);
    error ZeroAmount();
    error OnlyGuardian(address caller);
    error OnlyTreasuryOrGuardian(address caller);
    error OnlyDelister(address caller);
    error HeldTradeClosed(uint256 id);
    error NotDelisted(address treasury);
    error OnlyPoolManager();

    constructor(IPoolManager _poolManager, VouchPriceFeed _feed, IERC20 _quote, address _registrar) {
        poolManager = _poolManager;
        feed = _feed;
        quote = _quote;
        registrar = _registrar;
    }

    // ---------------------------------------------------------------- wiring

    function setStockPoolHook(address hook) external {
        _onlyRegistrar();
        if (stockPoolHook != address(0) || hook == address(0)) revert AlreadySet();
        stockPoolHook = hook;
    }

    function setDelister(address delister_) external {
        _onlyRegistrar();
        if (delister != address(0) || delister_ == address(0)) revert AlreadySet();
        delister = delister_;
    }

    /// @notice Register the one pool an asset trades in. Set once per asset.
    function registerStockPool(PoolKey calldata key) external {
        _onlyRegistrar();
        address q = address(quote);
        address c0 = Currency.unwrap(key.currency0);
        address c1 = Currency.unwrap(key.currency1);
        if (address(key.hooks) != stockPoolHook || stockPoolHook == address(0)) revert InvalidPool();
        if (c0 != q && c1 != q) revert InvalidPool();
        address asset = c0 == q ? c1 : c0;
        if (assetUnit[asset] != 0 || asset == address(0)) revert AlreadySet();
        _pools[asset] = key;
        assetUnit[asset] = 10 ** IERC20Metadata(asset).decimals();
        emit StockPoolRegistered(asset, keccak256(abi.encode(key)));
    }

    // ---------------------------------------------------------------- charter

    /// @notice Allow a treasury to adopt a charter. The registrar calls it directly, or VouchMarket
    ///         calls it when the registrar approves the treasury's listing.
    function approveTreasury(address treasury) external {
        if ((msg.sender != registrar && msg.sender != delister) || msg.sender == address(0)) {
            revert OnlyRegistrar(msg.sender);
        }
        approvedTreasury[treasury] = true;
        emit TreasuryApproved(treasury);
    }

    /// @notice The calling treasury adopts its charter. Once only; it can never be loosened. Only an
    ///         approved treasury may adopt one, so no outside address can trade in the stock pools.
    function adoptCharter(Charter calldata c) external returns (bytes32 hash) {
        address treasury = msg.sender;
        if (!approvedTreasury[treasury]) revert TreasuryNotApproved(treasury);
        if (charterHash[treasury] != bytes32(0)) revert CharterAlreadyAdopted(treasury);
        uint256 n = c.assets.length;
        if (
            c.guardian == address(0) || c.guardian == treasury || c.expiry <= block.timestamp || n == 0
                || n > MAX_ASSETS || c.maxTradeQuote == 0 || c.dailyLimitQuote < c.maxTradeQuote || c.maxWeightBps == 0
                || c.maxWeightBps > BPS || c.bandBpsOpen > MAX_BAND_BPS || c.bandBpsClosed > MAX_BAND_BPS
                || c.maxPriceAge == 0
        ) revert InvalidCharter();
        for (uint256 i; i < n; ++i) {
            address a = c.assets[i];
            if (assetUnit[a] == 0 || allowedAsset[treasury][a]) revert InvalidCharter();
            allowedAsset[treasury][a] = true;
        }
        hash = keccak256(abi.encode(c));
        _charters[treasury] = c;
        charterHash[treasury] = hash;
        emit CharterAdopted(treasury, hash, c.guardian, c.expiry);
    }

    function charterOf(address treasury) external view returns (Charter memory) {
        return _charters[treasury];
    }

    function stockPool(address asset) external view returns (PoolKey memory) {
        return _pools[asset];
    }

    // ---------------------------------------------------------------- path a

    /// @notice Trade inside the automatic limit. Buying spends `amountIn` of the quote token;
    ///         selling spends `amountIn` of `asset`. The treasury approves this contract.
    function trade(address asset, bool buy, uint256 amountIn, uint256 minAmountOut)
        external
        returns (uint256 amountOut)
    {
        address treasury = msg.sender;
        Quote memory q = _check(treasury, asset, buy, amountIn);
        uint256 limit = _charters[treasury].maxTradeQuote;
        if (q.notional > limit) revert OverTradeLimit(q.notional, limit);
        return _settle(treasury, asset, buy, amountIn, minAmountOut, q);
    }

    // ---------------------------------------------------------------- path b

    /// @notice Hold a trade above the automatic limit for the guardian to approve.
    function requestTrade(address asset, bool buy, uint128 amountIn, uint128 minAmountOut)
        external
        returns (uint256 id)
    {
        _check(msg.sender, asset, buy, amountIn);
        id = nextHeldTradeId++;
        heldTrades[id] = HeldTrade({
            treasury: msg.sender, asset: asset, buy: buy, open: true, amountIn: amountIn, minAmountOut: minAmountOut
        });
        emit TradeHeld(id, msg.sender, asset, buy, amountIn);
    }

    /// @notice The guardian approves a held trade; it settles now if every other rule still holds.
    function approveTrade(uint256 id) external returns (uint256 amountOut) {
        HeldTrade memory h = heldTrades[id];
        if (!h.open) revert HeldTradeClosed(id);
        if (msg.sender != _charters[h.treasury].guardian) revert OnlyGuardian(msg.sender);
        heldTrades[id].open = false;
        Quote memory q = _check(h.treasury, h.asset, h.buy, h.amountIn);
        emit HeldTradeApproved(id, msg.sender);
        return _settle(h.treasury, h.asset, h.buy, h.amountIn, h.minAmountOut, q);
    }

    function cancelTrade(uint256 id) external {
        HeldTrade memory h = heldTrades[id];
        if (!h.open) revert HeldTradeClosed(id);
        if (msg.sender != h.treasury && msg.sender != _charters[h.treasury].guardian) {
            revert OnlyTreasuryOrGuardian(msg.sender);
        }
        heldTrades[id].open = false;
        emit TradeCancelled(id);
    }

    // ---------------------------------------------------------------- halt

    function halt(address treasury) external {
        if (msg.sender != _charters[treasury].guardian) revert OnlyGuardian(msg.sender);
        halted[treasury] = true;
        emit Halted(treasury, msg.sender);
    }

    /// @notice The guardian lifts its own halt. A delisted treasury stays halted.
    function resume(address treasury) external {
        if (msg.sender != _charters[treasury].guardian) revert OnlyGuardian(msg.sender);
        if (delisted[treasury]) revert TreasuryHalted(treasury);
        halted[treasury] = false;
        emit Resumed(treasury);
    }

    /// @notice VouchMarket stops a delisted agent's trading for good.
    function markDelisted(address treasury) external {
        if (msg.sender != delister || delister == address(0)) revert OnlyDelister(msg.sender);
        delisted[treasury] = true;
        halted[treasury] = true;
        emit Delisted(treasury);
    }

    // ---------------------------------------------------------------- liquidation

    /// @notice After delisting, the guardian sells a charter asset's whole balance back to the quote
    ///         token for redemption. Trade limits no longer apply; a fresh price and the band still do.
    function liquidate(address treasury, address asset, uint256 minAmountOut) external returns (uint256 amountOut) {
        return _liquidate(treasury, asset, IERC20(asset).balanceOf(treasury), minAmountOut);
    }

    /// @notice As `liquidate`, for part of the balance: a holding too large for the pool's depth
    ///         inside the band can be sold in pieces.
    function liquidatePart(address treasury, address asset, uint256 amountIn, uint256 minAmountOut)
        external
        returns (uint256 amountOut)
    {
        return _liquidate(treasury, asset, amountIn, minAmountOut);
    }

    function _liquidate(address treasury, address asset, uint256 amountIn, uint256 minAmountOut)
        internal
        returns (uint256 amountOut)
    {
        Charter storage c = _charters[treasury];
        if (msg.sender != c.guardian || c.guardian == address(0)) revert OnlyGuardian(msg.sender);
        if (!delisted[treasury]) revert NotDelisted(treasury);
        if (!allowedAsset[treasury][asset]) revert AssetNotInCharter(asset);
        if (amountIn == 0) revert ZeroAmount();
        Quote memory q = _price(c, asset);
        q.notional = amountIn * q.refPrice / q.unit;
        amountOut = _swap(treasury, asset, false, amountIn, minAmountOut, q);
        emit Liquidated(treasury, asset, amountIn, amountOut);
    }

    /// @notice VouchMarket moves a delisted treasury's quote balance into its redemption pot. The
    ///         only path out of a treasury that does not end in the treasury.
    function sweepToRedemption(address treasury) external returns (uint256 amount) {
        if (msg.sender != delister || delister == address(0)) revert OnlyDelister(msg.sender);
        if (!delisted[treasury]) revert NotDelisted(treasury);
        amount = quote.balanceOf(treasury);
        quote.safeTransferFrom(treasury, msg.sender, amount);
        emit SweptToRedemption(treasury, msg.sender, amount);
    }

    // ---------------------------------------------------------------- views

    function spentToday(address treasury) external view returns (uint256) {
        return spentOnDay[treasury][block.timestamp / 1 days];
    }

    /// @notice Value of the treasury's quote balance plus every charter asset at the reporter's
    ///         last price, in quote units.
    function navOf(address treasury) public view returns (uint256 nav) {
        nav = quote.balanceOf(treasury);
        address[] storage assets = _charters[treasury].assets;
        for (uint256 i; i < assets.length; ++i) {
            address a = assets[i];
            nav += IERC20(a).balanceOf(treasury) * feed.priceOf(a).price / assetUnit[a];
        }
    }

    // ---------------------------------------------------------------- internals

    function _check(address treasury, address asset, bool buy, uint256 amountIn)
        internal
        view
        returns (Quote memory q)
    {
        Charter storage c = _charters[treasury];
        if (c.guardian == address(0)) revert NoCharter(treasury);
        if (halted[treasury]) revert TreasuryHalted(treasury);
        if (block.timestamp >= c.expiry) revert CharterExpired(treasury, c.expiry);
        if (!allowedAsset[treasury][asset]) revert AssetNotInCharter(asset);
        if (amountIn == 0) revert ZeroAmount();
        q = _price(c, asset);
        q.notional = buy ? amountIn : amountIn * q.refPrice / q.unit;
        uint256 spent = spentOnDay[treasury][block.timestamp / 1 days] + q.notional;
        if (spent > c.dailyLimitQuote) revert OverDailyLimit(spent, c.dailyLimitQuote);
    }

    function _price(Charter storage c, address asset) internal view returns (Quote memory q) {
        VouchPriceFeed.Price memory p = feed.priceOf(asset);
        if (p.price == 0 || p.stale || block.timestamp > uint256(p.updatedAt) + c.maxPriceAge) {
            revert PriceStale(asset);
        }
        q.refPrice = p.price;
        q.bandBps = p.marketOpen ? c.bandBpsOpen : c.bandBpsClosed;
        q.unit = assetUnit[asset];
    }

    function _settle(address treasury, address asset, bool buy, uint256 amountIn, uint256 minAmountOut, Quote memory q)
        internal
        returns (uint256 amountOut)
    {
        spentOnDay[treasury][block.timestamp / 1 days] += q.notional;
        return _swap(treasury, asset, buy, amountIn, minAmountOut, q);
    }

    function _swap(address treasury, address asset, bool buy, uint256 amountIn, uint256 minAmountOut, Quote memory q)
        internal
        returns (uint256 amountOut)
    {
        PoolKey memory key = _pools[asset];
        address tokenIn = buy ? address(quote) : asset;
        bool zeroForOne = Currency.unwrap(key.currency0) == tokenIn;
        uint256 paid;
        (paid, amountOut) =
            abi.decode(poolManager.unlock(abi.encode(treasury, key, zeroForOne, amountIn)), (uint256, uint256));
        if (amountOut == 0 || amountOut < minAmountOut) revert InsufficientOutput(amountOut, minAmountOut);
        uint256 execPrice = _checkExecution(treasury, asset, buy, paid, amountOut, q);
        emit TradeSettled(treasury, tokenIn, buy ? asset : address(quote), paid, amountOut, q.refPrice, execPrice);
    }

    /// @dev The executed price must sit inside the band around the reporter's price, and a buy may
    ///      not lift the asset above its maximum share of NAV.
    function _checkExecution(address treasury, address asset, bool buy, uint256 paid, uint256 amountOut, Quote memory q)
        internal
        view
        returns (uint256 execPrice)
    {
        if (!buy) {
            execPrice = amountOut * q.unit / paid;
            if (execPrice * BPS < q.refPrice * (BPS - q.bandBps)) {
                revert PriceOutOfBand(execPrice, q.refPrice, q.bandBps);
            }
            return execPrice;
        }
        execPrice = paid * q.unit / amountOut;
        if (execPrice * BPS > q.refPrice * (BPS + q.bandBps)) revert PriceOutOfBand(execPrice, q.refPrice, q.bandBps);
        uint256 held = IERC20(asset).balanceOf(treasury) * q.refPrice / q.unit;
        uint256 weightBps = held * BPS / navOf(treasury);
        uint256 maxW = _charters[treasury].maxWeightBps;
        if (weightBps > maxW) revert OverWeight(asset, weightBps, maxW);
    }

    /// @inheritdoc IUnlockCallback
    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(poolManager)) revert OnlyPoolManager();
        (address treasury, PoolKey memory key, bool zeroForOne, uint256 amountIn) =
            abi.decode(data, (address, PoolKey, bool, uint256));
        BalanceDelta delta = poolManager.swap(
            key,
            SwapParams({
                zeroForOne: zeroForOne,
                amountSpecified: -int256(amountIn),
                sqrtPriceLimitX96: zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            }),
            ""
        );
        (Currency cin, Currency cout, int128 din, int128 dout) = zeroForOne
            ? (key.currency0, key.currency1, delta.amount0(), delta.amount1())
            : (key.currency1, key.currency0, delta.amount1(), delta.amount0());
        uint256 paid = uint128(-din);
        uint256 received = uint128(dout);
        poolManager.sync(cin);
        IERC20(Currency.unwrap(cin)).safeTransferFrom(treasury, address(poolManager), paid);
        poolManager.settle();
        poolManager.take(cout, treasury, received);
        return abi.encode(paid, received);
    }

    function _onlyRegistrar() internal view {
        if (msg.sender != registrar) revert OnlyRegistrar(msg.sender);
    }
}
