import { test } from "node:test";
import assert from "node:assert/strict";
import { namesInternalTarget } from "../../../src/modules/webhooks/names.ts";

test("reserved and well-known internal names are internal, in any case and with a trailing dot", () => {
  for (const name of [
    "localhost",
    "api.localhost",
    "LOCALHOST.",
    "localtest.me",
    "x.localtest.me",
    "lvh.me",
    "metadata",
    "metadata.google.internal",
    "Metadata.Google.Internal.",
    "metadata.goog",
    "instance-data.ec2.internal",
    "db.internal",
    "printer.local",
    "router.home.arpa",
  ]) {
    assert.equal(namesInternalTarget(name), true, name);
  }
});

test("a name embedding a blocked address in dotted, dashed, hex or IPv6-dashed form is internal", () => {
  for (const name of [
    "127.0.0.1.nip.io",
    "10.0.0.1.nip.io",
    "magic.192.168.1.10.nip.io",
    "169.254.169.254.nip.io",
    "127-0-0-1.sslip.io",
    "app-10-1-2-3.nip.io",
    "7f000001.nip.io",
    "a9fea9fe.nip.io",
    "--1.sslip.io",
    "fe80--1.sslip.io",
    "fd00-ec2--254.sslip.io",
  ]) {
    assert.equal(namesInternalTarget(name), true, name);
  }
});

test("ordinary names, and names embedding only public addresses, are not internal", () => {
  for (const name of [
    "example.com",
    "hooks.example.org",
    "does-not-exist.invalid",
    "no-such-host-gatehouse.invalid",
    "93.184.215.14.nip.io",
    "8-8-8-8.sslip.io",
    "deadbeef.example.com",
    "local.example.com",
    "internal-api.example.com",
    "2606-4700--1111.sslip.io",
    "my-very-long-service-name.example.com",
    "1.2.3.example.com",
    "1234.5.6.7.example.com",
  ]) {
    assert.equal(namesInternalTarget(name), false, name);
  }
});

test("/etc/hosts loopback aliases and the .localdomain suffix are internal (T4)", () => {
  for (const name of [
    "localhost.localdomain",
    "LOCALHOST.LOCALDOMAIN.",
    "localdomain",
    "host.localdomain",
    "ip6-localhost",
    "ip6-loopback",
    "IP6-LOCALHOST.",
    "localhost6",
    "localhost6.localdomain6",
  ]) {
    assert.equal(namesInternalTarget(name), true, name);
  }
});

test("names that only contain a loopback alias as a substring are not internal", () => {
  for (const name of ["mylocaldomain.example.com", "ip6-localhost.example.com", "localdomain.example.org"]) {
    assert.equal(namesInternalTarget(name), false, name);
  }
});

test("every trailing dot is stripped before the name checks (T5)", () => {
  for (const name of ["localhost..", "LOCALHOST...", "metadata.google.internal..", "localhost.localdomain..", "127.0.0.1.nip.io.."]) {
    assert.equal(namesInternalTarget(name), true, name);
  }
  assert.equal(namesInternalTarget("example.com.."), false);
});

test("a name embedding a documentation or benchmarking address is internal (T5)", () => {
  for (const name of ["2001-db8--1.sslip.io", "203.0.113.10.nip.io", "198-51-100-7.sslip.io", "198.18.0.1.nip.io"]) {
    assert.equal(namesInternalTarget(name), true, name);
  }
});
