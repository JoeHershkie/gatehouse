# Demo

Generated on 2026-12-05 17:51 EST by `python3 docs/demo.py`, run against a freshly booted stack (`docker compose up`). Each status and body is pasted exactly as the API returned it. Ids, tokens and ticket codes are shown as shell variables named where they first appear (`"token": "$OWNER"`), so the commands chain in a shell once those variables are set. `$PASSWORD` is any password of 10 to 1,024 characters.

### The stack is up

```bash
curl -s \
  http://localhost:8080/api/health
```

`200`

```json
{
  "status": "ok"
}
```

### An organiser registers

```bash
curl -s \
  -X POST \
  -H "Content-Type: application/json" \
  -d '{"email": "ada-8ce3ae02@example.com", "password": "'"$PASSWORD"'", "name": "Ada Organiser"}' \
  http://localhost:8080/api/auth/register
```

`201`

```json
{
  "user": {
    "id": "$OWNER_ID",
    "email": "ada-8ce3ae02@example.com",
    "name": "Ada Organiser",
    "created_at": "2026-12-05T22:51:45.410Z"
  },
  "token": "$OWNER"
}
```

### They create an organization and become its owner

```bash
curl -s \
  -X POST \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $OWNER" \
  -d '{"name": "Harbour Hall", "slug": "harbour-8ce3ae02"}' \
  http://localhost:8080/api/orgs
```

`201`

```json
{
  "org": {
    "id": "$ORG",
    "name": "Harbour Hall",
    "slug": "harbour-8ce3ae02",
    "created_at": "2026-12-05T22:51:45.730Z"
  }
}
```

### A local time skipped by the spring-forward jump is refused

```bash
curl -s \
  -X POST \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $OWNER" \
  -d '{"title": "Gap", "timezone": "America/Toronto", "starts_at_local": "2027-03-14T02:30", "ends_at_local": "2027-03-14T04:00"}' \
  http://localhost:8080/api/orgs/$ORG/events
```

`400`

```json
{
  "error": {
    "code": "invalid_local_time",
    "message": "2027-03-14T02:30 does not exist in America/Toronto (DST jump forward)"
  }
}
```

### An event in local time; the response adds UTC

`01:30` happens twice in Toronto that night; the earlier one (EDT, 05:30Z) is taken. The event charges 13% tax.

```bash
curl -s \
  -X POST \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $OWNER" \
  -d '{"title": "Night Market", "description": "Food and music", "timezone": "America/Toronto", "starts_at_local": "2027-11-07T01:30", "ends_at_local": "2027-11-07T05:00", "tax_rate_bps": 1300}' \
  http://localhost:8080/api/orgs/$ORG/events
```

`201`

```json
{
  "event": {
    "id": "$EVENT",
    "org_id": "$ORG",
    "title": "Night Market",
    "description": "Food and music",
    "timezone": "America/Toronto",
    "starts_at_local": "2027-11-07T01:30",
    "ends_at_local": "2027-11-07T05:00",
    "starts_at": "2027-11-07T05:30:00.000Z",
    "ends_at": "2027-11-07T10:00:00.000Z",
    "status": "draft",
    "cover_url": null,
    "team_id": null,
    "tax_rate_bps": 1300,
    "created_at": "2026-12-05T22:51:46.046Z",
    "updated_at": "2026-12-05T22:51:46.046Z"
  }
}
```

### A ticket type with three tickets and a booking fee

```bash
curl -s \
  -X POST \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $OWNER" \
  -d '{"name": "General", "price_cents": 2500, "fee_cents": 150, "quantity": 3, "max_per_order": 3}' \
  http://localhost:8080/api/orgs/$ORG/events/$EVENT/ticket-types
```

`201`

```json
{
  "ticket_type": {
    "id": "$TT",
    "event_id": "$EVENT",
    "name": "General",
    "price_cents": 2500,
    "fee_cents": 150,
    "seated": false,
    "quantity": 3,
    "max_per_order": 3,
    "sales_start": null,
    "sales_end": null,
    "remaining": 3,
    "created_at": "2026-12-05T22:51:46.178Z",
    "updated_at": "2026-12-05T22:51:46.169Z"
  }
}
```

### A promo code: 20% off

```bash
curl -s \
  -X POST \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $OWNER" \
  -d '{"code": "EARLYBIRD", "discount_type": "percent", "discount_value": 20, "max_redemptions": 100}' \
  http://localhost:8080/api/orgs/$ORG/events/$EVENT/promo-codes
```

`201`

```json
{
  "promo_code": {
    "id": "839b96f9-ada5-421d-8275-e8297be74037",
    "event_id": "$EVENT",
    "code": "EARLYBIRD",
    "discount_type": "percent",
    "discount_value": 20,
    "max_redemptions": 100,
    "ticket_type_ids": [],
    "starts_at": null,
    "ends_at": null,
    "active": true,
    "redemptions": 0,
    "created_at": "2026-12-05T22:51:46.255Z"
  }
}
```

### Publish

```bash
curl -s \
  -X POST \
  -H "Authorization: Bearer $OWNER" \
  http://localhost:8080/api/orgs/$ORG/events/$EVENT/publish
```

`200`

```json
{
  "event": {
    "id": "$EVENT",
    "org_id": "$ORG",
    "title": "Night Market",
    "description": "Food and music",
    "timezone": "America/Toronto",
    "starts_at_local": "2027-11-07T01:30",
    "ends_at_local": "2027-11-07T05:00",
    "starts_at": "2027-11-07T05:30:00.000Z",
    "ends_at": "2027-11-07T10:00:00.000Z",
    "status": "published",
    "cover_url": null,
    "team_id": null,
    "tax_rate_bps": 1300,
    "created_at": "2026-12-05T22:51:46.046Z",
    "updated_at": "2026-12-05T22:51:46.333Z"
  }
}
```

### The public list shows it, with no token

```bash
curl -s \
  http://localhost:8080/api/events?org=harbour-8ce3ae02
```

`200`

```json
{
  "items": [
    {
      "id": "$EVENT",
      "org_id": "$ORG",
      "title": "Night Market",
      "description": "Food and music",
      "timezone": "America/Toronto",
      "starts_at_local": "2027-11-07T01:30",
      "ends_at_local": "2027-11-07T05:00",
      "starts_at": "2027-11-07T05:30:00.000Z",
      "ends_at": "2027-11-07T10:00:00.000Z",
      "status": "published",
      "cover_url": null,
      "team_id": null,
      "tax_rate_bps": 1300,
      "created_at": "2026-12-05T22:51:46.046Z",
      "updated_at": "2026-12-05T22:51:46.333Z"
    }
  ],
  "next_cursor": null
}
```

### A buyer registers

```bash
curl -s \
  -X POST \
  -H "Content-Type: application/json" \
  -d '{"email": "bo-8ce3ae02@example.com", "password": "'"$PASSWORD"'", "name": "Bo Buyer"}' \
  http://localhost:8080/api/auth/register
```

`201`

```json
{
  "user": {
    "id": "$BUYER_ID",
    "email": "bo-8ce3ae02@example.com",
    "name": "Bo Buyer",
    "created_at": "2026-12-05T22:51:46.627Z"
  },
  "token": "$BUYER"
}
```

### The buyer orders all three tickets with the promo code; inventory is held

The code matches ignoring case. The discount applies to the price, never the fee; tax is on price paid plus fee.

```bash
curl -s \
  -X POST \
  -H "Idempotency-Key: demo-order" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $BUYER" \
  -d '{"items": [{"ticket_type_id": "'"$TT"'", "quantity": 3}], "promo_code": "earlybird"}' \
  http://localhost:8080/api/events/$EVENT/orders
```

`201`

```json
{
  "order": {
    "id": "$ORDER",
    "user_id": "$BUYER_ID",
    "event_id": "$EVENT",
    "org_id": "$ORG",
    "status": "pending",
    "items": [
      {
        "ticket_type_id": "$TT",
        "quantity": 3,
        "unit_price_cents": 2500,
        "seats": null
      }
    ],
    "subtotal_cents": 7500,
    "discount_cents": 1500,
    "fees_cents": 450,
    "tax_cents": 840,
    "total_cents": 7290,
    "promo_code": "EARLYBIRD",
    "expires_at": "2026-12-05T23:01:46.826Z",
    "card_last4": null,
    "paid_at": null,
    "created_at": "2026-12-05T22:51:46.838Z",
    "updated_at": "2026-12-05T22:51:46.826Z"
  },
  "tickets": []
}
```

### The same key and body replays the same order, creating nothing

The lines are split differently and the code is upper case; the body still counts as the same, and the code is not redeemed twice.

```bash
curl -s \
  -X POST \
  -H "Idempotency-Key: demo-order" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $BUYER" \
  -d '{"items": [{"ticket_type_id": "'"$TT"'", "quantity": 2}, {"ticket_type_id": "'"$TT"'", "quantity": 1}], "promo_code": "EARLYBIRD"}' \
  http://localhost:8080/api/events/$EVENT/orders
```

`201`

```json
{
  "order": {
    "id": "$ORDER",
    "items": [
      {
        "seats": null,
        "quantity": 3,
        "ticket_type_id": "$TT",
        "unit_price_cents": 2500
      }
    ],
    "org_id": "$ORG",
    "status": "pending",
    "paid_at": null,
    "user_id": "$BUYER_ID",
    "event_id": "$EVENT",
    "tax_cents": 840,
    "card_last4": null,
    "created_at": "2026-12-05T22:51:46.838Z",
    "expires_at": "2026-12-05T23:01:46.826Z",
    "fees_cents": 450,
    "promo_code": "EARLYBIRD",
    "updated_at": "2026-12-05T22:51:46.826Z",
    "total_cents": 7290,
    "discount_cents": 1500,
    "subtotal_cents": 7500
  },
  "tickets": []
}
```

### Nothing is left for anyone else

```bash
curl -s \
  -X POST \
  -H "Idempotency-Key: demo-other-order" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $OWNER" \
  -d '{"items": [{"ticket_type_id": "'"$TT"'", "quantity": 1}]}' \
  http://localhost:8080/api/events/$EVENT/orders
```

`409`

```json
{
  "error": {
    "code": "sold_out",
    "message": "Not enough tickets left"
  }
}
```

### A declined card leaves the order pending

```bash
curl -s \
  -X POST \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $BUYER" \
  -d '{"card_number": "4000000000000002"}' \
  http://localhost:8080/api/orders/$ORDER/pay
```

`402`

```json
{
  "error": {
    "code": "payment_declined",
    "message": "The card was declined"
  }
}
```

### The test card pays: tickets are issued, only the last four digits are kept

```bash
curl -s \
  -X POST \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $BUYER" \
  -d '{"card_number": "4242424242424242"}' \
  http://localhost:8080/api/orders/$ORDER/pay
```

`200`

```json
{
  "order": {
    "id": "$ORDER",
    "user_id": "$BUYER_ID",
    "event_id": "$EVENT",
    "org_id": "$ORG",
    "status": "paid",
    "items": [
      {
        "ticket_type_id": "$TT",
        "quantity": 3,
        "unit_price_cents": 2500,
        "seats": null
      }
    ],
    "subtotal_cents": 7500,
    "discount_cents": 1500,
    "fees_cents": 450,
    "tax_cents": 840,
    "total_cents": 7290,
    "promo_code": "EARLYBIRD",
    "expires_at": "2026-12-05T23:01:46.826Z",
    "card_last4": "4242",
    "paid_at": "2026-12-05T22:51:46.929Z",
    "created_at": "2026-12-05T22:51:46.838Z",
    "updated_at": "2026-12-05T22:51:46.929Z"
  },
  "tickets": [
    {
      "id": "$TICKET1",
      "order_id": "$ORDER",
      "ticket_type_id": "$TT",
      "event_id": "$EVENT",
      "holder_email": "bo-8ce3ae02@example.com",
      "holder_name": "Bo Buyer",
      "status": "valid",
      "seat": null,
      "price_cents": 2500,
      "price_paid_cents": 2000,
      "fee_cents": 150,
      "tax_cents": 280,
      "refunded_cents": 0,
      "transfer_count": 0,
      "checked_in_at": null,
      "created_at": "2026-12-05T22:51:46.958Z",
      "code": "$CODE"
    },
    {
      "id": "$TICKET2",
      "order_id": "$ORDER",
      "ticket_type_id": "$TT",
      "event_id": "$EVENT",
      "holder_email": "bo-8ce3ae02@example.com",
      "holder_name": "Bo Buyer",
      "status": "valid",
      "seat": null,
      "price_cents": 2500,
      "price_paid_cents": 2000,
      "fee_cents": 150,
      "tax_cents": 280,
      "refunded_cents": 0,
      "transfer_count": 0,
      "checked_in_at": null,
      "created_at": "2026-12-05T22:51:46.960Z",
      "code": "$CODE2"
    },
    {
      "id": "$TICKET3",
      "order_id": "$ORDER",
      "ticket_type_id": "$TT",
      "event_id": "$EVENT",
      "holder_email": "bo-8ce3ae02@example.com",
      "holder_name": "Bo Buyer",
      "status": "valid",
      "seat": null,
      "price_cents": 2500,
      "price_paid_cents": 2000,
      "fee_cents": 150,
      "tax_cents": 280,
      "refunded_cents": 0,
      "transfer_count": 0,
      "checked_in_at": null,
      "created_at": "2026-12-05T22:51:46.960Z",
      "code": "$CODE3"
    }
  ]
}
```

### Door staff check the first ticket in

```bash
curl -s \
  -X POST \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $OWNER" \
  -d '{"code": "'"$CODE"'"}' \
  http://localhost:8080/api/orgs/$ORG/events/$EVENT/check-in
```

`200`

```json
{
  "ticket": {
    "id": "$TICKET1",
    "order_id": "$ORDER",
    "ticket_type_id": "$TT",
    "event_id": "$EVENT",
    "holder_email": "bo-8ce3ae02@example.com",
    "holder_name": "Bo Buyer",
    "status": "checked_in",
    "seat": null,
    "price_cents": 2500,
    "price_paid_cents": 2000,
    "fee_cents": 150,
    "tax_cents": 280,
    "refunded_cents": 0,
    "transfer_count": 0,
    "checked_in_at": "2026-12-05T22:51:47.039Z",
    "created_at": "2026-12-05T22:51:46.958Z",
    "code": "$CODE"
  }
}
```

### The same code again is refused

```bash
curl -s \
  -X POST \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $OWNER" \
  -d '{"code": "'"$CODE"'"}' \
  http://localhost:8080/api/orgs/$ORG/events/$EVENT/check-in
```

`409`

```json
{
  "error": {
    "code": "already_checked_in",
    "message": "This ticket is already checked in"
  }
}
```

### The owner refunds the second ticket

```bash
curl -s \
  -X POST \
  -H "Idempotency-Key: demo-refund" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $OWNER" \
  -d '{"ticket_ids": ["'"$TICKET2"'"]}' \
  http://localhost:8080/api/orgs/$ORG/orders/$ORDER/refunds
```

`201`

```json
{
  "refund": {
    "id": "980fd77e-a294-438e-ac2e-6a33dbf80544",
    "order_id": "$ORDER",
    "amount_cents": 2280,
    "ticket_ids": [
      "$TICKET2"
    ],
    "created_at": "2026-12-05T22:51:47.172Z"
  },
  "order": {
    "id": "$ORDER",
    "user_id": "$BUYER_ID",
    "event_id": "$EVENT",
    "org_id": "$ORG",
    "status": "partially_refunded",
    "items": [
      {
        "ticket_type_id": "$TT",
        "quantity": 3,
        "unit_price_cents": 2500,
        "seats": null
      }
    ],
    "subtotal_cents": 7500,
    "discount_cents": 1500,
    "fees_cents": 450,
    "tax_cents": 840,
    "total_cents": 7290,
    "promo_code": "EARLYBIRD",
    "expires_at": "2026-12-05T23:01:46.826Z",
    "card_last4": "4242",
    "paid_at": "2026-12-05T22:51:46.929Z",
    "created_at": "2026-12-05T22:51:46.838Z",
    "updated_at": "2026-12-05T22:51:47.160Z"
  }
}
```

### A friend registers

```bash
curl -s \
  -X POST \
  -H "Content-Type: application/json" \
  -d '{"email": "cy-8ce3ae02@example.com", "password": "'"$PASSWORD"'", "name": "Cy Friend"}' \
  http://localhost:8080/api/auth/register
```

`201`

```json
{
  "user": {
    "id": "$FRIEND_ID",
    "email": "cy-8ce3ae02@example.com",
    "name": "Cy Friend",
    "created_at": "2026-12-05T22:51:47.380Z"
  },
  "token": "$FRIEND"
}
```

### The buyer gives the third ticket to the friend

The response has no code: the buyer no longer holds the ticket.

```bash
curl -s \
  -X POST \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $BUYER" \
  -d '{"to_email": "cy-8ce3ae02@example.com"}' \
  http://localhost:8080/api/tickets/$TICKET3/transfer
```

`200`

```json
{
  "ticket": {
    "id": "$TICKET3",
    "order_id": "$ORDER",
    "ticket_type_id": "$TT",
    "event_id": "$EVENT",
    "holder_email": "cy-8ce3ae02@example.com",
    "holder_name": "Cy Friend",
    "status": "valid",
    "seat": null,
    "price_cents": 2500,
    "price_paid_cents": 2000,
    "fee_cents": 150,
    "tax_cents": 280,
    "refunded_cents": 0,
    "transfer_count": 1,
    "checked_in_at": null,
    "created_at": "2026-12-05T22:51:46.960Z"
  }
}
```

### The friend now holds it, with a new code

```bash
curl -s \
  -H "Authorization: Bearer $FRIEND" \
  http://localhost:8080/api/tickets/$TICKET3
```

`200`

```json
{
  "ticket": {
    "id": "$TICKET3",
    "order_id": "$ORDER",
    "ticket_type_id": "$TT",
    "event_id": "$EVENT",
    "holder_email": "cy-8ce3ae02@example.com",
    "holder_name": "Cy Friend",
    "status": "valid",
    "seat": null,
    "price_cents": 2500,
    "price_paid_cents": 2000,
    "fee_cents": 150,
    "tax_cents": 280,
    "refunded_cents": 0,
    "transfer_count": 1,
    "checked_in_at": null,
    "created_at": "2026-12-05T22:51:46.960Z",
    "code": "$CODE3_NEW"
  }
}
```

### The old code no longer gets anyone in

```bash
curl -s \
  -X POST \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $OWNER" \
  -d '{"code": "'"$CODE3"'"}' \
  http://localhost:8080/api/orgs/$ORG/events/$EVENT/check-in
```

`404`

```json
{
  "error": {
    "code": "not_found",
    "message": "No ticket with this code for this event"
  }
}
```

### The buyer can no longer read the ticket

```bash
curl -s \
  -H "Authorization: Bearer $BUYER" \
  http://localhost:8080/api/tickets/$TICKET3
```

`404`

```json
{
  "error": {
    "code": "not_found",
    "message": "Not found"
  }
}
```

### The ledger balances: one payment, one refund; fees and tax are reported apart

```bash
curl -s \
  -H "Authorization: Bearer $OWNER" \
  http://localhost:8080/api/orgs/$ORG/ledger
```

`200`

```json
{
  "items": [
    {
      "id": "f0f2f2c9-6560-4809-b357-ea41895e0b9b",
      "org_id": "$ORG",
      "order_id": "$ORDER",
      "type": "payment",
      "amount_cents": 7290,
      "created_at": "2026-12-05T22:51:46.969Z"
    },
    {
      "id": "9e0856b5-4e3e-4688-80d2-81fb74ba3a01",
      "org_id": "$ORG",
      "order_id": "$ORDER",
      "type": "refund",
      "amount_cents": 2280,
      "created_at": "2026-12-05T22:51:47.176Z"
    }
  ],
  "next_cursor": null,
  "summary": {
    "gross_cents": 7290,
    "refunded_cents": 2280,
    "net_cents": 5010,
    "fees_cents": 450,
    "tax_cents": 560
  }
}
```

### The attendee export is safe to open in a spreadsheet

```bash
curl -s \
  -H "Authorization: Bearer $OWNER" \
  http://localhost:8080/api/orgs/$ORG/events/$EVENT/attendees.csv
```

`200`

```
"ticket_id","email","name","ticket_type","seat","status","checked_in_at"
"$TICKET1","bo-8ce3ae02@example.com","Bo Buyer","General","","checked_in","2026-12-05T22:51:47.039Z"
"$TICKET2","bo-8ce3ae02@example.com","Bo Buyer","General","","void",""
"$TICKET3","cy-8ce3ae02@example.com","Cy Friend","General","","valid",""
```

### Inside an org, a non-member gets 404, never 403

```bash
curl -s \
  -H "Authorization: Bearer $BUYER" \
  http://localhost:8080/api/orgs/$ORG/events/$EVENT
```

`404`

```json
{
  "error": {
    "code": "not_found",
    "message": "Not found"
  }
}
```
