#!/usr/bin/env python3
"""Writes docs/DEMO.md by calling a running Gatehouse stack and pasting each real response.
Usage: python3 docs/demo.py [base-url]   (default http://localhost:8080)
Every request is shown as the curl command a reader can rerun; tokens, ids and codes from earlier
responses appear as shell variables so the commands chain."""
import http.client, json, sys, time, urllib.parse, uuid

BASE = (sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8080").rstrip("/")
RUN = uuid.uuid4().hex[:8]
out = []
subst = {}


def shown(text):
    for value, name in sorted(subst.items(), key=lambda kv: -len(kv[0])):
        text = text.replace(value, "$" + name)
    return text


def runnable(cmd):
    cmd = shown(cmd)
    for name in sorted(subst.values(), key=len, reverse=True):
        cmd = cmd.replace('"$' + name + '"', '"\'"$' + name + '"\'"')
    return cmd


def call(title, method, path, body=None, token=None, headers=None, note=None, raw=False):
    hdrs = dict(headers or {})
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        hdrs["Content-Type"] = "application/json"
    if token:
        hdrs["Authorization"] = "Bearer " + token
    url = urllib.parse.urlsplit(BASE)
    conn = http.client.HTTPConnection(url.hostname, url.port or 80, timeout=30)
    conn.request(method, path, body=data, headers=hdrs)
    r = conn.getresponse()
    status, text, ctype = r.status, r.read().decode(), r.getheader("content-type", "")
    conn.close()
    cmd = ["curl -s"]
    if method != "GET":
        cmd.append(f"-X {method}")
    for k, v in hdrs.items():
        cmd.append(f'-H "{k}: {v}"')
    if data is not None:
        cmd.append(f"-d '{data.decode()}'")
    cmd.append(f"http://localhost:8080{path}")
    parsed = None
    if text and "json" in ctype:
        parsed = json.loads(text)
        text = json.dumps(parsed, indent=2)
    out.append(f"### {title}\n")
    if note:
        out.append(note + "\n")
    out.append(("cmd", " \\\n  ".join(cmd)))
    out.append(f"`{status}`\n")
    if text:
        out.append(("text", ("```\n" if raw else "```json\n") + text.rstrip() + "\n```\n"))
    return status, parsed


def name(value, var):
    subst[value] = var
    return value


def main():
    started = time.strftime("%Y-%m-%d %H:%M %Z")
    pw = name(uuid.uuid4().hex, "PASSWORD")
    call("The stack is up", "GET", "/api/health")
    _, o = call("An organiser registers", "POST", "/api/auth/register",
                {"email": f"ada-{RUN}@example.com", "password": pw, "name": "Ada Organiser"})
    owner = name(o["token"], "OWNER")
    name(o["user"]["id"], "OWNER_ID")
    _, org = call("They create an organization and become its owner", "POST", "/api/orgs",
                  {"name": "Harbour Hall", "slug": f"harbour-{RUN}"}, owner)
    org_id = name(org["org"]["id"], "ORG")
    call("A local time skipped by the spring-forward jump is refused", "POST", f"/api/orgs/{org_id}/events",
         {"title": "Gap", "timezone": "America/Toronto", "starts_at_local": "2027-03-14T02:30", "ends_at_local": "2027-03-14T04:00"}, owner)
    _, ev = call("An event in local time; the response adds UTC", "POST", f"/api/orgs/{org_id}/events",
                 {"title": "Night Market", "description": "Food and music", "timezone": "America/Toronto",
                  "starts_at_local": "2027-11-07T01:30", "ends_at_local": "2027-11-07T05:00", "tax_rate_bps": 1300}, owner,
                 note="`01:30` happens twice in Toronto that night; the earlier one (EDT, 05:30Z) is taken. The event charges 13% tax.")
    ev_id = name(ev["event"]["id"], "EVENT")
    _, tt = call("A ticket type with three tickets and a booking fee", "POST", f"/api/orgs/{org_id}/events/{ev_id}/ticket-types",
                 {"name": "General", "price_cents": 2500, "fee_cents": 150, "quantity": 3, "max_per_order": 3}, owner)
    tt_id = name(tt["ticket_type"]["id"], "TT")
    call("A promo code: 20% off", "POST", f"/api/orgs/{org_id}/events/{ev_id}/promo-codes",
         {"code": "EARLYBIRD", "discount_type": "percent", "discount_value": 20, "max_redemptions": 100}, owner)
    call("Publish", "POST", f"/api/orgs/{org_id}/events/{ev_id}/publish", None, owner)
    call("The public list shows it, with no token", "GET", f"/api/events?org=harbour-{RUN}")
    _, b = call("A buyer registers", "POST", "/api/auth/register",
                {"email": f"bo-{RUN}@example.com", "password": pw, "name": "Bo Buyer"})
    buyer = name(b["token"], "BUYER")
    name(b["user"]["id"], "BUYER_ID")
    key = {"Idempotency-Key": "demo-order"}
    _, od = call("The buyer orders all three tickets with the promo code; inventory is held", "POST", f"/api/events/{ev_id}/orders",
                 {"items": [{"ticket_type_id": tt_id, "quantity": 3}], "promo_code": "earlybird"}, buyer, key,
                 note="The code matches ignoring case. The discount applies to the price, never the fee; tax is on price paid plus fee.")
    order_id = name(od["order"]["id"], "ORDER")
    call("The same key and body replays the same order, creating nothing", "POST", f"/api/events/{ev_id}/orders",
         {"items": [{"ticket_type_id": tt_id, "quantity": 2}, {"ticket_type_id": tt_id, "quantity": 1}], "promo_code": "EARLYBIRD"}, buyer, key,
         note="The lines are split differently and the code is upper case; the body still counts as the same, and the code is not redeemed twice.")
    call("Nothing is left for anyone else", "POST", f"/api/events/{ev_id}/orders",
         {"items": [{"ticket_type_id": tt_id, "quantity": 1}]}, owner, {"Idempotency-Key": "demo-other-order"})
    call("A declined card leaves the order pending", "POST", f"/api/orders/{order_id}/pay",
         {"card_number": "4000000000000002"}, buyer)
    _, paid = call("The test card pays: tickets are issued, only the last four digits are kept", "POST",
                   f"/api/orders/{order_id}/pay", {"card_number": "4242424242424242"}, buyer)
    t1, t2, t3 = paid["tickets"][0], paid["tickets"][1], paid["tickets"][2]
    code = name(t1["code"], "CODE")
    name(t2["code"], "CODE2")
    name(t1["id"], "TICKET1")
    t2_id = name(t2["id"], "TICKET2")
    old3 = name(t3["code"], "CODE3")
    t3_id = name(t3["id"], "TICKET3")
    call("Door staff check the first ticket in", "POST", f"/api/orgs/{org_id}/events/{ev_id}/check-in", {"code": code}, owner)
    call("The same code again is refused", "POST", f"/api/orgs/{org_id}/events/{ev_id}/check-in", {"code": code}, owner)
    call("The owner refunds the second ticket", "POST", f"/api/orgs/{org_id}/orders/{order_id}/refunds",
         {"ticket_ids": [t2_id]}, owner, {"Idempotency-Key": "demo-refund"})
    _, f = call("A friend registers", "POST", "/api/auth/register",
                {"email": f"cy-{RUN}@example.com", "password": pw, "name": "Cy Friend"})
    friend = name(f["token"], "FRIEND")
    name(f["user"]["id"], "FRIEND_ID")
    call("The buyer gives the third ticket to the friend", "POST", f"/api/tickets/{t3_id}/transfer",
         {"to_email": f"cy-{RUN}@example.com"}, buyer, note="The response has no code: the buyer no longer holds the ticket.")
    _, nt = call("The friend now holds it, with a new code", "GET", f"/api/tickets/{t3_id}", None, friend)
    name(nt["ticket"]["code"], "CODE3_NEW")
    call("The old code no longer gets anyone in", "POST", f"/api/orgs/{org_id}/events/{ev_id}/check-in", {"code": old3}, owner)
    call("The buyer can no longer read the ticket", "GET", f"/api/tickets/{t3_id}", None, buyer)
    call("The ledger balances: one payment, one refund; fees and tax are reported apart", "GET", f"/api/orgs/{org_id}/ledger", None, owner)
    call("The attendee export is safe to open in a spreadsheet", "GET",
         f"/api/orgs/{org_id}/events/{ev_id}/attendees.csv", None, owner, raw=True)
    call("Inside an org, a non-member gets 404, never 403", "GET", f"/api/orgs/{org_id}/events/{ev_id}", None, buyer)
    head = ["# Demo", "",
            f"Generated on {started} by `python3 docs/demo.py`, run against a freshly booted stack (`docker compose up`). "
            "Each status and body is pasted exactly as the API returned it. Ids, tokens and ticket codes are shown as "
            "shell variables named where they first appear (`\"token\": \"$OWNER\"`), so the commands chain in a shell "
            "once those variables are set. `$PASSWORD` is any password of 10 to 1,024 characters.", ""]
    body = []
    for item in out:
        if isinstance(item, tuple) and item[0] == "cmd":
            body.append("```bash\n" + runnable(item[1]) + "\n```\n")
        elif isinstance(item, tuple):
            body.append(shown(item[1]))
        else:
            body.append(item)
    open("docs/DEMO.md", "w").write("\n".join(head) + "\n" + "\n".join(body))


main()
