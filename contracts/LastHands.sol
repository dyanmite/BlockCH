// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Permit.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ERC2771Context} from "@openzeppelin/contracts/metatx/ERC2771Context.sol";
import {P256} from "@openzeppelin/contracts/utils/cryptography/P256.sol";

/// @title LastHands: whoever accepts a parcel is responsible for it.
/// @notice One serialised item = one Unit. Accepting a unit locks its full price from the receiver
///         (or their insurer) and frees the previous holder. A return pays the buyer in the same
///         transaction in which the courier becomes liable. Nobody becomes liable without signing.
/// @dev    The operator admits custodians and publishes bench panels. It cannot move money, pause
///         the contract, or touch a unit that is already listed.
contract LastHands is ERC2771Context, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum State { None, Listed, Funded, Outbound, Delivered, ReturnOpen, Inbound, Closed }

    struct Unit {
        address seller;
        uint96 price;
        address buyer;
        uint96 advance; // paid early to the seller by their guarantor, still owed back
        address holder; // the firm liable right now (Outbound and Inbound only)
        uint40 deadline;
        uint40 windowEnd;
        State state;
        uint8 hop;
        address bench; // drawn at random after escalate()
        uint40 drawBlock; // non-zero once this leg has used its single bench draw
        uint32 panel;
        bool backed; // holder's deposit came from their guarantor
        bytes32 record; // salted hash of the seller's description of the item
        bytes32 tagX; // P-256 key of the chip on the item, 0 if it has none
        bytes32 tagY;
    }

    /// A guarantor funds early payouts for a seller, or custody deposits for a courier.
    struct Line {
        address guarantor;
        uint16 feeBps;
        uint128 limit;
        uint128 used; // everything outstanding, including overdue
        uint128 overdue; // lost through a return or a forfeited deposit; blocks new credit
    }

    struct Offer { uint128 limit; uint16 feeBps; }
    struct Device { address firm; uint96 cap; }
    struct Times { uint40 ship; uint40 leg; uint40 window; uint40 pickup; uint40 bench; }

    uint256 public constant ADVANCE_BPS = 7500;
    uint256 private constant BPS = 10_000;

    IERC20 public immutable token;
    address public immutable operator;
    uint40 public immutable SHIP_TIME;
    uint40 public immutable LEG_TIME;
    uint40 public immutable WINDOW;
    uint40 public immutable PICKUP_TIME;
    uint40 public immutable BENCH_TIME;

    uint256 public unitCount;
    mapping(uint256 => Unit) private _units;
    mapping(address => uint256) public balanceOf; // free money: withdraw any time
    mapping(address => bool) public isCustodian;
    mapping(address => Device) public devices;
    mapping(address => Line) public lines;
    mapping(address => mapping(address => Offer)) public offers; // guarantor => client
    address[][] private _panels;

    event Listed(uint256 indexed id, address indexed seller, uint256 price, bytes32 record);
    event Bought(uint256 indexed id, address indexed buyer);
    event Accepted(uint256 indexed id, address indexed firm, address device, uint8 hop, bytes32 reading);
    event Delivered(uint256 indexed id, uint256 advance);
    event ReturnOpened(uint256 indexed id);
    event Refunded(uint256 indexed id, address indexed buyer, uint256 amount);
    event Escalated(uint256 indexed id, uint256 drawBlock);
    event BenchDrawn(uint256 indexed id, address indexed bench);
    event Forfeited(uint256 indexed id, address indexed firm, uint256 amount);
    event ReturnExpired(uint256 indexed id);
    event Closed(uint256 indexed id);
    event Deposited(address indexed who, uint256 amount);
    event Withdrawn(address indexed who, uint256 amount);
    event CustodianSet(address indexed firm, bool ok);
    event DeviceSet(address indexed firm, address indexed device, uint256 cap);
    event PanelSet(uint256 indexed panel, address[] benches);
    event OfferSet(address indexed guarantor, address indexed client, uint256 limit, uint256 feeBps);
    event GuarantorChosen(address indexed client, address indexed guarantor);

    error WrongState();
    error NotAllowed();
    error TooLate();
    error TooEarly();
    error BadInput();
    error RecordMismatch();
    error TagSignatureInvalid();
    error OverDeviceCap();
    error NotEnoughBalance();

    constructor(IERC20 token_, address operator_, address forwarder, Times memory t) ERC2771Context(forwarder) {
        if (operator_ == address(0) || t.ship == 0 || t.leg == 0 || t.window == 0 || t.pickup == 0 || t.bench == 0) {
            revert BadInput();
        }
        token = token_;
        operator = operator_;
        SHIP_TIME = t.ship;
        LEG_TIME = t.leg;
        WINDOW = t.window;
        PICKUP_TIME = t.pickup;
        BENCH_TIME = t.bench;
    }

    // ───────────── money in and out ─────────────

    function deposit(uint256 amount) public nonReentrant {
        address who = _msgSender();
        token.safeTransferFrom(who, address(this), amount);
        balanceOf[who] += amount;
        emit Deposited(who, amount);
    }

    function depositWithPermit(uint256 amount, uint256 expiry, uint8 v, bytes32 r, bytes32 s) external {
        // Someone may have already submitted this permit; the transfer below decides either way.
        try IERC20Permit(address(token)).permit(_msgSender(), address(this), amount, expiry, v, r, s) {} catch {}
        deposit(amount);
    }

    function withdraw(uint256 amount) external nonReentrant {
        address who = _msgSender();
        _debit(who, amount);
        emit Withdrawn(who, amount);
        token.safeTransfer(who, amount);
    }

    // ───────────── network admission (operator) ─────────────

    function setCustodian(address firm, bool ok) external {
        if (_msgSender() != operator) revert NotAllowed();
        isCustodian[firm] = ok;
        emit CustodianSet(firm, ok);
    }

    /// Existing units keep the panel they were listed with.
    function addPanel(address[] calldata benches) external {
        if (_msgSender() != operator) revert NotAllowed();
        if (benches.length < 3 || benches.length > 50) revert BadInput();
        for (uint256 i; i < benches.length; ++i) {
            if (benches[i] == address(0)) revert BadInput();
            for (uint256 j; j < i; ++j) if (benches[i] == benches[j]) revert BadInput();
        }
        _panels.push(benches);
        emit PanelSet(_panels.length - 1, benches);
    }

    /// A firm authorises a phone or scanner up to a value per item. cap = 0 revokes it.
    function setDevice(address device, uint96 cap) external {
        address firm = _msgSender();
        address current = devices[device].firm;
        if (!isCustodian[firm] || (current != address(0) && current != firm)) revert NotAllowed();
        devices[device] = Device(firm, cap);
        emit DeviceSet(firm, device, cap);
    }

    // ───────────── guarantors: seller advances and courier deposits ─────────────

    function setOffer(address client, uint128 limit, uint16 feeBps) external {
        if (feeBps > BPS) revert BadInput();
        address g = _msgSender();
        offers[g][client] = Offer(limit, feeBps);
        if (lines[client].guarantor == g) lines[client].limit = limit; // the agreed fee stays
        emit OfferSet(g, client, limit, feeBps);
    }

    function chooseGuarantor(address guarantor, uint16 maxFeeBps) external {
        address client = _msgSender();
        Line storage l = lines[client];
        Offer memory o = offers[guarantor][client];
        if (l.used != 0 || o.feeBps > maxFeeBps) revert NotAllowed();
        lines[client] = Line(guarantor, o.feeBps, o.limit, 0, 0);
        emit GuarantorChosen(client, guarantor);
    }

    function repay() external {
        _collect(_msgSender());
    }

    // ───────────── selling ─────────────

    function list(uint96 price, bytes32 record, bytes32 tagX, bytes32 tagY) external returns (uint256 id) {
        if (price == 0 || record == 0 || _panels.length == 0) revert BadInput();
        if ((tagX != 0 || tagY != 0) && !P256.isValidPublicKey(tagX, tagY)) revert BadInput();
        id = ++unitCount;
        Unit storage u = _units[id];
        u.seller = _msgSender();
        u.price = price;
        u.record = record;
        u.tagX = tagX;
        u.tagY = tagY;
        u.panel = uint32(_panels.length - 1);
        u.state = State.Listed;
        emit Listed(id, u.seller, price, record);
    }

    function unlist(uint256 id) external {
        Unit storage u = _in(id, State.Listed);
        if (_msgSender() != u.seller) revert NotAllowed();
        _close(id, u);
    }

    function buy(uint256 id) external {
        Unit storage u = _in(id, State.Listed);
        address buyer = _msgSender();
        _debit(buyer, u.price);
        u.buyer = buyer;
        u.state = State.Funded;
        u.deadline = _after(SHIP_TIME);
        emit Bought(id, buyer);
    }

    // ───────────── custody ─────────────

    /// @notice "I checked this item and I take responsibility for it."
    /// @param reading salted hash of what the receiver recorded, kept as evidence
    /// @param r,s     signature by the item's own chip over tagMessage(), ignored if it has none
    function accept(uint256 id, bytes32 reading, bytes32 r, bytes32 s) external {
        Unit storage u = _units[id];
        address device = _msgSender();
        Device memory d = devices[device];
        State st = u.state;
        if (st != State.Funded && st != State.Outbound && st != State.ReturnOpen && st != State.Inbound) {
            revert WrongState();
        }
        if (!isCustodian[d.firm] || d.firm == u.holder) revert NotAllowed();
        if (u.price > d.cap) revert OverDeviceCap();
        _onTime(u);
        _checkTag(id, u, device, r, s);

        if (st == State.Outbound || st == State.Inbound) _release(u);
        _hold(u, d.firm);

        // The leg deadline is set once, so firms cannot pass an item back and forth to stall.
        if (st == State.Funded) {
            u.state = State.Outbound;
            u.deadline = _after(LEG_TIME);
        } else if (st == State.ReturnOpen) {
            _beginReturnLeg(id, u);
        }
        emit Accepted(id, d.firm, device, ++u.hop, reading);
    }

    /// @notice Buyer opened the box, checked the item against the record, and is keeping it.
    function confirmDelivery(uint256 id, bytes32 record, bytes32 r, bytes32 s) external {
        Unit storage u = _in(id, State.Outbound);
        if (_msgSender() != u.buyer) revert NotAllowed();
        if (record != u.record) revert RecordMismatch();
        _onTime(u);
        _checkTag(id, u, u.buyer, r, s);
        _release(u);
        u.holder = address(0);
        ++u.hop;
        u.state = State.Delivered;
        u.windowEnd = u.deadline = _after(WINDOW);
        _advance(u);
        emit Delivered(id, u.advance);
    }

    /// @notice Buyer refuses at the door. The courier keeps the item and must take it back.
    function refuse(uint256 id) external {
        Unit storage u = _in(id, State.Outbound);
        if (_msgSender() != u.buyer) revert NotAllowed();
        _beginReturnLeg(id, u);
    }

    function openReturn(uint256 id) external {
        Unit storage u = _in(id, State.Delivered);
        if (_msgSender() != u.buyer) revert NotAllowed();
        _onTime(u);
        u.state = State.ReturnOpen;
        u.deadline = _after(PICKUP_TIME);
        emit ReturnOpened(id);
    }

    function sellerAccept(uint256 id) external {
        Unit storage u = _in(id, State.Inbound);
        if (_msgSender() != u.seller) revert NotAllowed();
        _release(u);
        _close(id, u);
    }

    /// @notice The holder admits the item is lost, damaged or swapped and pays the seller now.
    function concede(uint256 id) external {
        Unit storage u = _in(id, State.Inbound);
        address who = _msgSender();
        if (who != u.holder) revert NotAllowed(); // the firm itself, not one of its devices
        _forfeit(id, u);
    }

    // ───────────── the bench: acceptor of last resort ─────────────

    /// @notice Whoever is stuck with the item asks for a neutral bench. One draw per leg.
    function escalate(uint256 id) external {
        Unit storage u = _units[id];
        address who = _msgSender();
        if (u.state == State.ReturnOpen) {
            if (who != u.buyer) revert NotAllowed();
        } else if (u.state == State.Inbound) {
            if (who != u.holder && devices[who].firm != u.holder) revert NotAllowed();
        } else {
            revert WrongState();
        }
        if (u.drawBlock != 0) revert NotAllowed();
        _onTime(u);
        u.drawBlock = uint40(block.number + 2);
        u.deadline += BENCH_TIME;
        emit Escalated(id, u.drawBlock);
    }

    /// @notice Anyone may trigger the draw, so the person who escalated cannot sit on a bad result.
    // shortcut: blockhash can be nudged by the block producer, move to Chainlink VRF for real money.
    function drawBench(uint256 id) external {
        Unit storage u = _units[id];
        if (u.drawBlock == 0 || u.bench != address(0)) revert WrongState();
        if (block.number <= u.drawBlock) revert TooEarly();
        bytes32 seed = blockhash(u.drawBlock);
        if (seed == 0) {
            u.drawBlock = uint40(block.number + 2); // older than 256 blocks: draw again
            emit Escalated(id, u.drawBlock);
            return;
        }
        address[] storage p = _panels[u.panel];
        uint256 i = uint256(keccak256(abi.encode(seed, id))) % p.length;
        if (p[i] == u.holder) i = (i + 1) % p.length;
        u.bench = p[i];
        emit BenchDrawn(id, u.bench);
    }

    /// @notice The drawn bench inspected the item and takes it. From a buyer, the bench becomes the
    ///         liable holder like anyone else. From a custodian, this ends the return.
    function benchAccept(uint256 id, bytes32 reading) external {
        Unit storage u = _units[id];
        address bench = _msgSender();
        if (u.bench == address(0) || bench != u.bench) revert NotAllowed();
        _onTime(u);
        if (u.state == State.ReturnOpen) {
            _hold(u, bench);
            _beginReturnLeg(id, u);
            emit Accepted(id, bench, bench, ++u.hop, reading);
        } else if (u.state == State.Inbound) {
            emit Accepted(id, bench, bench, ++u.hop, reading);
            _release(u);
            _close(id, u);
        } else {
            revert WrongState();
        }
    }

    // ───────────── every state has a way out ─────────────

    function timeout(uint256 id) external {
        Unit storage u = _units[id];
        State st = u.state;
        if (st == State.None || st == State.Listed || st == State.Closed) revert WrongState();
        if (block.timestamp <= u.deadline) revert TooEarly();

        if (st == State.Funded) {
            _refund(id, u);
            _close(id, u);
        } else if (st == State.Outbound) {
            _beginReturnLeg(id, u); // buyer is refunded, the holder still has to bring it back
        } else if (st == State.Delivered) {
            uint256 advance = u.advance;
            if (advance != 0) {
                Line storage l = lines[u.seller];
                l.used -= uint128(advance);
                balanceOf[l.guarantor] += advance;
                u.advance = 0;
            }
            _paySeller(u.seller, u.price - advance);
            _close(id, u);
        } else if (st == State.ReturnOpen) {
            u.state = State.Delivered; // the bench draw is kept, so reopening cannot re-roll it
            u.deadline = u.windowEnd;
            emit ReturnExpired(id);
        } else {
            _forfeit(id, u);
        }
    }

    // ───────────── views ─────────────

    function getUnit(uint256 id) external view returns (Unit memory) {
        return _units[id];
    }

    function getPanel(uint256 i) external view returns (address[] memory) {
        return _panels[i];
    }

    /// @notice Bytes the item's chip signs (ECDSA P-256 with SHA-256). Bound to one hop and one receiver.
    function tagMessage(uint256 id, address receiver) public view returns (bytes memory) {
        return abi.encode(block.chainid, address(this), id, _units[id].hop, receiver);
    }

    // ───────────── internals ─────────────

    function _in(uint256 id, State st) private view returns (Unit storage u) {
        u = _units[id];
        if (u.state != st) revert WrongState();
    }

    function _onTime(Unit storage u) private view {
        if (block.timestamp > u.deadline) revert TooLate();
    }

    function _after(uint40 t) private view returns (uint40) {
        return uint40(block.timestamp) + t;
    }

    function _checkTag(uint256 id, Unit storage u, address receiver, bytes32 r, bytes32 s) private view {
        if (u.tagX == 0 && u.tagY == 0) return;
        if (!P256.verify(sha256(tagMessage(id, receiver)), r, s, u.tagX, u.tagY)) revert TagSignatureInvalid();
    }

    function _debit(address who, uint256 amount) private {
        if (balanceOf[who] < amount) revert NotEnoughBalance();
        balanceOf[who] -= amount;
    }

    /// Lock the price from the firm's insurer if the line covers it, otherwise from the firm itself.
    function _hold(Unit storage u, address firm) private {
        Line storage l = lines[firm];
        u.backed = _hasCredit(l, u.price);
        if (u.backed) {
            l.used += u.price;
            balanceOf[l.guarantor] -= u.price;
        } else {
            _debit(firm, u.price);
        }
        u.holder = firm;
    }

    function _release(Unit storage u) private {
        if (u.backed) {
            Line storage l = lines[u.holder];
            l.used -= u.price;
            balanceOf[l.guarantor] += u.price;
        } else {
            balanceOf[u.holder] += u.price;
        }
    }

    function _hasCredit(Line storage l, uint256 amount) private view returns (bool) {
        return l.guarantor != address(0) && l.overdue == 0 && l.used + amount <= l.limit
            && balanceOf[l.guarantor] >= amount;
    }

    /// Refund the buyer and start a fresh return leg with its own deadline and bench draw.
    function _beginReturnLeg(uint256 id, Unit storage u) private {
        _refund(id, u);
        u.state = State.Inbound;
        u.deadline = _after(LEG_TIME);
        u.bench = address(0);
        u.drawBlock = 0;
    }

    function _refund(uint256 id, Unit storage u) private {
        balanceOf[u.buyer] += u.price;
        emit Refunded(id, u.buyer, u.price);
        if (u.advance != 0) {
            lines[u.seller].overdue += u.advance;
            u.advance = 0;
            _collect(u.seller);
        }
    }

    /// Never blocks a delivery: without credit the seller is simply paid when the window ends.
    function _advance(Unit storage u) private {
        Line storage l = lines[u.seller];
        uint256 amount = (uint256(u.price) * ADVANCE_BPS) / BPS;
        if (amount == 0 || !_hasCredit(l, amount)) return;
        uint256 net = amount - (amount * l.feeBps) / BPS;
        l.used += uint128(amount);
        u.advance = uint96(amount);
        balanceOf[l.guarantor] -= net;
        balanceOf[u.seller] += net;
    }

    function _paySeller(address seller, uint256 amount) private {
        balanceOf[seller] += amount;
        _collect(seller);
    }

    /// Money a client receives goes to an overdue guarantor first.
    function _collect(address client) private {
        Line storage l = lines[client];
        uint256 due = l.overdue;
        if (due > balanceOf[client]) due = balanceOf[client];
        if (due == 0) return;
        balanceOf[client] -= due;
        l.overdue -= uint128(due);
        l.used -= uint128(due);
        balanceOf[l.guarantor] += due;
    }

    function _forfeit(uint256 id, Unit storage u) private {
        if (u.backed) lines[u.holder].overdue += u.price; // the firm now owes its insurer
        emit Forfeited(id, u.holder, u.price);
        _paySeller(u.seller, u.price);
        _close(id, u);
    }

    function _close(uint256 id, Unit storage u) private {
        u.state = State.Closed;
        emit Closed(id);
    }
}
