// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {LastHands} from "../contracts/LastHands.sol";
import {TestINR} from "../contracts/TestINR.sol";
import {Forwarder} from "../contracts/Forwarder.sol";

abstract contract Base is Test {
    uint96 constant PRICE = 20_000_00;
    bytes32 constant RECORD = keccak256("record");
    bytes32 constant READING = keccak256("reading");

    TestINR token;
    LastHands lh;
    Forwarder fwd;
    address op = makeAddr("operator");
    address seller = makeAddr("seller");
    address buyer = makeAddr("buyer");
    address courier = makeAddr("courier");
    address rider = makeAddr("rider");
    address warehouse = makeAddr("warehouse");
    address funder = makeAddr("funder");
    address insurer = makeAddr("insurer");
    address[] benches;

    function setUp() public virtual {
        token = new TestINR();
        fwd = new Forwarder();
        lh = new LastHands(token, op, address(fwd), LastHands.Times(1 days, 10 days, 7 days, 3 days, 5 days));
        for (uint256 i; i < 3; ++i) benches.push(makeAddr(string.concat("bench", vm.toString(i))));
        vm.startPrank(op);
        lh.setCustodian(courier, true);
        lh.setCustodian(warehouse, true);
        lh.addPanel(benches);
        vm.stopPrank();
        vm.prank(courier);
        lh.setDevice(rider, 50_000_00);
        vm.prank(warehouse);
        lh.setDevice(warehouse, type(uint96).max);
        fund(buyer, 10 * uint256(PRICE));
        fund(courier, 10 * uint256(PRICE));
        fund(warehouse, 10 * uint256(PRICE));
        fund(funder, 10 * uint256(PRICE));
        for (uint256 i; i < 3; ++i) fund(benches[i], PRICE);
    }

    function fund(address who, uint256 amount) internal {
        token.mint(who, amount);
        vm.startPrank(who);
        token.approve(address(lh), amount);
        lh.deposit(amount);
        vm.stopPrank();
    }

    function creditLine(address g, address client, uint128 limit, uint16 fee) internal {
        vm.prank(g);
        lh.setOffer(client, limit, fee);
        vm.prank(client);
        lh.chooseGuarantor(g, fee);
    }

    function accept(address device, uint256 id) internal {
        vm.prank(device);
        lh.accept(id, READING, 0, 0);
    }

    function bought() internal returns (uint256 id) {
        vm.prank(seller);
        id = lh.list(PRICE, RECORD, 0, 0);
        vm.prank(buyer);
        lh.buy(id);
    }

    function delivered() internal returns (uint256 id) {
        id = bought();
        accept(rider, id);
        vm.prank(buyer);
        lh.confirmDelivery(id, RECORD, 0, 0);
    }

    function returning() internal returns (uint256 id) {
        id = delivered();
        vm.prank(buyer);
        lh.openReturn(id);
    }

    function inbound() internal returns (uint256 id) {
        id = returning();
        accept(rider, id);
    }

    function draw(uint256 id) internal returns (address) {
        vm.roll(block.number + 3);
        lh.drawBench(id);
        return lh.getUnit(id).bench;
    }

    function state(uint256 id) internal view returns (LastHands.State) {
        return lh.getUnit(id).state;
    }

    function skipPast(uint256 id) internal {
        vm.warp(uint256(lh.getUnit(id).deadline) + 1);
    }

    function isState(uint256 id, LastHands.State s) internal view {
        assertEq(uint8(state(id)), uint8(s));
    }
}
