// The seller's description of an item, and how a receiver's reading is compared with it.
// Shared by the server and the browser so both compute the same hash.
import { keccak256, toBytes } from "viem";

const clean = (s) => String(s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

export function normalise(f) {
  const out = {
    serial: clean(f.serial),
    weight: Math.round(Number(f.weight)),
    accessories: Math.round(Number(f.accessories)),
    powersOn: f.powersOn === true,
    screenIntact: f.screenIntact === true,
    unlocked: f.unlocked === true,
  };
  if (!out.serial || out.serial.length > 64) throw new Error("Enter the serial number.");
  if (!(out.weight > 0 && out.weight < 1e6)) throw new Error("Enter the weight in grams.");
  if (!(out.accessories >= 0 && out.accessories < 100)) throw new Error("Enter how many accessories are in the box.");
  return out;
}

export const hashFacts = (f, salt) =>
  keccak256(toBytes(JSON.stringify([f.serial, f.weight, f.accessories, f.powersOn, f.screenIntact, f.unlocked, salt])));

/** Names of the checks that failed. Never returns what the right answer was. */
export function compare(record, reading) {
  const slack = Math.max(5, record.weight * 0.02);
  const failed = [];
  if (record.serial !== reading.serial) failed.push("serial number");
  if (Math.abs(record.weight - reading.weight) > slack) failed.push("weight");
  if (record.accessories !== reading.accessories) failed.push("accessories");
  if (!reading.powersOn) failed.push("powers on");
  if (!reading.screenIntact) failed.push("screen");
  if (!reading.unlocked) failed.push("account lock");
  return failed;
}
