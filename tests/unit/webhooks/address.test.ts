import { test } from "node:test";
import assert from "node:assert/strict";
import { blockReason, isBlockedAddress } from "../../../src/modules/webhooks/address.ts";

const blocked: [string, string][] = [
  ["127.0.0.1", "loopback"],
  ["127.255.255.254", "loopback"],
  ["::1", "loopback"],
  ["0.0.0.0", "unspecified"],
  ["0.1.2.3", "unspecified"],
  ["::", "unspecified"],
  ["10.0.0.1", "private"],
  ["10.255.255.255", "private"],
  ["172.16.0.1", "private"],
  ["172.31.255.255", "private"],
  ["192.168.1.1", "private"],
  ["198.18.0.1", "benchmarking"],
  ["100.64.0.1", "cgnat"],
  ["100.127.255.255", "cgnat"],
  ["169.254.0.1", "link-local"],
  ["169.254.169.254", "metadata"],
  ["169.254.170.2", "metadata"],
  ["100.100.100.200", "metadata"],
  ["192.0.0.192", "metadata"],
  ["fd00:ec2::254", "metadata"],
  ["fe80::1", "link-local"],
  ["fe80::1%eth0", "link-local"],
  ["febf:ffff::1", "link-local"],
  ["fc00::1", "unique-local"],
  ["fd12:3456:789a::1", "unique-local"],
  ["fec0::1", "private"],
  ["224.0.0.1", "multicast"],
  ["ff02::1", "multicast"],
  ["240.0.0.1", "reserved"],
  ["255.255.255.255", "reserved"],
  ["::ffff:127.0.0.1", "loopback"],
  ["::ffff:7f00:1", "loopback"],
  ["::ffff:10.1.2.3", "private"],
  ["::ffff:169.254.169.254", "metadata"],
  ["::ffff:0:169.254.169.254", "metadata"],
  ["::127.0.0.1", "loopback"],
  ["::8.8.8.8", "reserved"],
  ["64:ff9b::a9fe:a9fe", "metadata"],
  ["64:ff9b::7f00:1", "loopback"],
  ["2002:7f00:1::", "loopback"],
  ["2002:c0a8:101::1", "private"],
  ["2001::1", "reserved"],
  ["[::1]", "loopback"],
  ["192.0.2.1", "documentation"],
  ["192.0.2.255", "documentation"],
  ["198.51.100.7", "documentation"],
  ["203.0.113.10", "documentation"],
  ["203.0.113.255", "documentation"],
  ["2001:db8::1", "documentation"],
  ["2001:db8:ffff:ffff::1", "documentation"],
  ["3fff::1", "documentation"],
  ["::ffff:203.0.113.10", "documentation"],
  ["2002:c000:201::1", "documentation"],
  ["198.18.0.0", "benchmarking"],
  ["198.19.255.255", "benchmarking"],
  ["2001:2::1", "benchmarking"],
  ["100.64.0.0", "cgnat"],
  ["240.0.0.0", "reserved"],
  ["254.1.2.3", "reserved"],
  ["not-an-ip", "invalid"],
  ["", "invalid"],
  ["1.2.3", "invalid"],
];

for (const [address, reason] of blocked) {
  test(`${address || "(empty)"} is blocked as ${reason}`, () => {
    assert.equal(blockReason(address), reason);
    assert.equal(isBlockedAddress(address), true);
  });
}

const allowed = [
  "8.8.8.8",
  "1.1.1.1",
  "93.184.216.34",
  "172.15.255.255",
  "172.32.0.1",
  "100.63.255.255",
  "100.128.0.1",
  "169.253.255.255",
  "192.169.0.1",
  "11.0.0.1",
  "2606:4700:4700::1111",
  "2001:4860:4860::8888",
  "::ffff:8.8.8.8",
  "64:ff9b::808:808",
  "2002:808:808::1",
  "192.0.1.255",
  "192.0.3.0",
  "198.51.99.255",
  "198.51.101.0",
  "203.0.112.255",
  "203.0.114.0",
  "198.17.255.255",
  "198.20.0.0",
  "223.255.255.255",
  "2001:db7:ffff::1",
  "2001:db9::1",
  "3fff:1000::1",
];

for (const address of allowed) {
  test(`${address} is a public address`, () => {
    assert.equal(blockReason(address), null);
    assert.equal(isBlockedAddress(address), false);
  });
}
