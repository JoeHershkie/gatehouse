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
    "2001-db8--1.sslip.io",
    "my-very-long-service-name.example.com",
    "1.2.3.example.com",
    "1234.5.6.7.example.com",
  ]) {
    assert.equal(namesInternalTarget(name), false, name);
  }
});
