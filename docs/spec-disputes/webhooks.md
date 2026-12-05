# webhooks lane: disputes

## C-530: "a host that does not resolve is rejected with 400 at registration"

- File: `tests/conformance/webhook-urls.test.ts`, describe "webhook URL rules at registration", test "C-530 a host that does not resolve is rejected with 400 at registration" (registers `http://does-not-exist.invalid/hook` and `https://no-such-host-gatehouse.invalid:8443/x`, expects 400).
- Spec quote (SPEC.md, Webhooks, URL rules): "URLs whose host resolves to any loopback, private, link-local or cloud metadata address are rejected with 400, both when registering and at delivery time." The spec is silent on a host that resolves to nothing.
- The test predates the organiser answer recorded in `docs/spec/ambiguities.md` (b6373bd, 12:11): "Webhook host that does not resolve at registration ... accepted (201)". The lead's follow-up T1 in `tasks/webhooks.md` asks for 201. The lane follows the recorded decision, so this test now fails by design.
- Asked: rewrite the test to the recorded reading (an unresolvable `.invalid` host is 201 at registration, and its delivery attempts fail with `status_code` null), or drop it. The other registration-time rejections in that file (`localtest.me`, `*.nip.io`, `metadata.google.internal`) still pass with or without outbound DNS (ADR 0351).
