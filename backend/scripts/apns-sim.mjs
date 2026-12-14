#!/usr/bin/env node
// Prints a Live Activity update push payload for the iOS Simulator.
// Usage: node scripts/apns-sim.mjs > payload.json
//        xcrun simctl push <device-udid> com.pressbuy.app payload.json
// Optional flags: --title "..." --subtitle "..." --phase purchased|shipped|needsAction
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const nowSec = Math.floor(Date.now() / 1000);
const payload = {
  aps: {
    timestamp: nowSec,
    event: "update",
    "content-state": {
      phase: flag("--phase", "purchased"),
      title: flag("--title", "Order purchased"),
      subtitle: flag("--subtitle", "Tracking from PressBuy"),
      chainWindowEndsAt: nowSec + 28200,
    },
    stale-date: nowSec + 3600,
  },
};
process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
process.stderr.write("xcrun simctl push <device-udid> com.pressbuy.app payload.json\n");
