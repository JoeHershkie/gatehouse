# Demo

Generated on 2026-12-05 12:34 EST by `python3 docs/demo.py`, run against a freshly booted stack (`docker compose up`). Each status and body is pasted exactly as the API returned it. Ids, tokens and ticket codes are shown as shell variables named where they first appear (`"token": "$OWNER"`), so the commands chain in a shell once those variables are set. `$PASSWORD` is any password of 10 to 1,024 characters.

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
  -d '{"email": "ada-3119d6aa@example.com", "password": "'"$PASSWORD"'", "name": "Ada Organiser"}' \
  http://localhost:8080/api/auth/register
```

`201`

```json
{
  "user": {
    "id": "$OWNER_ID",
    "email": "ada-3119d6aa@example.com",
    "name": "Ada Organiser",
    "created_at": "2026-12-05T17:34:13.649Z"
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
  -d '{"name": "Harbour Hall", "slug": "harbour-3119d6aa"}' \
  http://localhost:8080/api/orgs
```

`201`

```json
{
  "org": {
    "id": "$ORG",
    "name": "Harbour Hall",
    "slug": "harbour-3119d6aa",
    "created_at": "2026-12-05T17:34:13.662Z"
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

`01:30` happens twice in Toronto that night; the earlier one (EDT, 05:30Z) is taken.

```bash
curl -s \
  -X POST \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $OWNER" \
  -d '{"title": "Night Market", "description": "Food and music", "timezone": "America/Toronto", "starts_at_local": "2027-11-07T01:30", "ends_at_local": "2027-11-07T05:00"}' \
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
    "created_at": "2026-12-05T17:34:13.707Z",
    "updated_at": "2026-12-05T17:34:13.707Z"
  }
}
```

### A ticket type with two tickets

```bash
curl -s \
  -X POST \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $OWNER" \
  -d '{"name": "General", "price_cents": 2500, "quantity": 2, "max_per_order": 2}' \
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
    "quantity": 2,
    "max_per_order": 2,
    "sales_start": null,
    "sales_end": null,
    "remaining": 2,
    "created_at": "2026-12-05T17:34:13.717Z",
    "updated_at": "2026-12-05T17:34:13.717Z"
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
    "created_at": "2026-12-05T17:34:13.707Z",
    "updated_at": "2026-12-05T17:34:13.732Z"
  }
}
```

### The public list shows it, with no token

```bash
curl -s \
  http://localhost:8080/api/events?org=harbour-3119d6aa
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
      "created_at": "2026-12-05T17:34:13.707Z",
      "updated_at": "2026-12-05T17:34:13.732Z"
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
  -d '{"email": "bo-3119d6aa@example.com", "password": "'"$PASSWORD"'", "name": "Bo Buyer"}' \
  http://localhost:8080/api/auth/register
```

`201`

```json
{
  "user": {
    "id": "$BUYER_ID",
    "email": "bo-3119d6aa@example.com",
    "name": "Bo Buyer",
    "created_at": "2026-12-05T17:34:13.843Z"
  },
  "token": "$BUYER"
}
```

### The buyer orders both tickets; inventory is held

```bash
curl -s \
  -X POST \
  -H "Idempotency-Key: demo-order" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $BUYER" \
  -d '{"items": [{"ticket_type_id": "'"$TT"'", "quantity": 2}]}' \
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
        "quantity": 2,
        "unit_price_cents": 2500
      }
    ],
    "total_cents": 5000,
    "expires_at": "2026-12-05T17:44:13.871Z",
    "card_last4": null,
    "paid_at": null,
    "created_at": "2026-12-05T17:34:13.871Z",
    "updated_at": "2026-12-05T17:34:13.871Z"
  },
  "tickets": []
}
```

### The same key and body replays the same order, creating nothing

The lines are split differently; the body still counts as the same.

```bash
curl -s \
  -X POST \
  -H "Idempotency-Key: demo-order" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $BUYER" \
  -d '{"items": [{"ticket_type_id": "'"$TT"'", "quantity": 1}, {"ticket_type_id": "'"$TT"'", "quantity": 1}]}' \
  http://localhost:8080/api/events/$EVENT/orders
```

`201`

```json
{
  "order": {
    "id": "$ORDER",
    "items": [
      {
        "quantity": 2,
        "ticket_type_id": "$TT",
        "unit_price_cents": 2500
      }
    ],
    "org_id": "$ORG",
    "status": "pending",
    "paid_at": null,
    "user_id": "$BUYER_ID",
    "event_id": "$EVENT",
    "card_last4": null,
    "created_at": "2026-12-05T17:34:13.871Z",
    "expires_at": "2026-12-05T17:44:13.871Z",
    "updated_at": "2026-12-05T17:34:13.871Z",
    "total_cents": 5000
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
        "quantity": 2,
        "unit_price_cents": 2500
      }
    ],
    "total_cents": 5000,
    "expires_at": "2026-12-05T17:44:13.871Z",
    "card_last4": "4242",
    "paid_at": "2026-12-05T17:34:13.973Z",
    "created_at": "2026-12-05T17:34:13.871Z",
    "updated_at": "2026-12-05T17:34:13.973Z"
  },
  "tickets": [
    {
      "id": "$TICKET1",
      "order_id": "$ORDER",
      "ticket_type_id": "$TT",
      "event_id": "$EVENT",
      "holder_email": "bo-3119d6aa@example.com",
      "holder_name": "Bo Buyer",
      "status": "valid",
      "price_cents": 2500,
      "checked_in_at": null,
      "created_at": "2026-12-05T17:34:13.973Z",
      "code": "$CODE"
    },
    {
      "id": "$TICKET2",
      "order_id": "$ORDER",
      "ticket_type_id": "$TT",
      "event_id": "$EVENT",
      "holder_email": "bo-3119d6aa@example.com",
      "holder_name": "Bo Buyer",
      "status": "valid",
      "price_cents": 2500,
      "checked_in_at": null,
      "created_at": "2026-12-05T17:34:13.973Z",
      "code": "$CODE2"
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
    "holder_email": "bo-3119d6aa@example.com",
    "holder_name": "Bo Buyer",
    "status": "checked_in",
    "price_cents": 2500,
    "checked_in_at": "2026-12-05T17:34:13.996Z",
    "created_at": "2026-12-05T17:34:13.973Z",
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
    "id": "c5fa34d1-ed3c-4e7a-864b-3a446a29728b",
    "order_id": "$ORDER",
    "amount_cents": 2500,
    "ticket_ids": [
      "$TICKET2"
    ],
    "created_at": "2026-12-05T17:34:14.016Z"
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
        "quantity": 2,
        "unit_price_cents": 2500
      }
    ],
    "total_cents": 5000,
    "expires_at": "2026-12-05T17:44:13.871Z",
    "card_last4": "4242",
    "paid_at": "2026-12-05T17:34:13.973Z",
    "created_at": "2026-12-05T17:34:13.871Z",
    "updated_at": "2026-12-05T17:34:14.016Z"
  }
}
```

### The ledger balances: one payment, one refund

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
      "id": "09cc774d-04fd-4adf-a794-82a5986d27c9",
      "org_id": "$ORG",
      "order_id": "$ORDER",
      "type": "payment",
      "amount_cents": 5000,
      "created_at": "2026-12-05T17:34:13.973Z"
    },
    {
      "id": "d3bd3587-330b-4e30-91c0-fc1c0a1d0f0e",
      "org_id": "$ORG",
      "order_id": "$ORDER",
      "type": "refund",
      "amount_cents": 2500,
      "created_at": "2026-12-05T17:34:14.016Z"
    }
  ],
  "next_cursor": null,
  "summary": {
    "gross_cents": 5000,
    "refunded_cents": 2500,
    "net_cents": 2500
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
"ticket_id","email","name","ticket_type","status","checked_in_at"
"$TICKET1","bo-3119d6aa@example.com","Bo Buyer","General","checked_in","2026-12-05T17:34:13.996Z"
"$TICKET2","bo-3119d6aa@example.com","Bo Buyer","General","void",""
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
