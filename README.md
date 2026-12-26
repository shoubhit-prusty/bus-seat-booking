# Bus Seat Booking

[![Tests](https://github.com/shoubhit-prusty/bus-seat-booking/actions/workflows/test.yml/badge.svg)](https://github.com/shoubhit-prusty/bus-seat-booking/actions/workflows/test.yml)

A bus booking API and website that never sells the same seat twice, even when
hundreds of people click it at the same moment.

One seat **can** be sold to several people if their journeys don't overlap. On a
Delhi → Agra → Kanpur → Lucknow bus:

| Passenger | Seat 12 | Result |
|---|---|---|
| Ravi | Delhi → Agra | Booked |
| Sam | Agra → Lucknow | Booked, because Ravi has got off |
| Priya | Delhi → Kanpur | Refused, because it overlaps both |

**New here?** [PROJECT.md](PROJECT.md) explains the whole project in simple words.

## What it does

- Search buses between any two stops and see which seats are free for that part
- Hold a seat for 5 minutes while you pay
- Pay and cancel safely: repeated clicks never charge or refund twice
- Refund 90%, 50% or nothing, depending on how early you cancel
- Waitlist that gives a freed seat to the next person automatically
- Live seat map: seats change on everyone's screen without reloading
- Admin: add routes and trips, see sales, cancel a trip with full refunds
- Emails about waitlist seats through [PingFlow](https://github.com/shoubhit-prusty/PingFlow) (optional)

Payments are simulated. No real money moves.

## Run it

Needs Node.js 22 or newer, and Docker for PostgreSQL.

```bash
docker compose up -d
npm install
npm run seed
npm start
```

Open http://localhost:4100. The API docs are at http://localhost:4100/docs, and
the demo logins are at the top of [scripts/seed.js](scripts/seed.js).

| Command | What it does |
|---|---|
| `npm test` | All tests, on a separate test database |
| `npm run demo:race` | Shows double booking happening, then prevented |
| `npm run bench:queries` | Measures the seat-map query on 200,000 bookings |
| `npm run setup:pingflow` | Creates the email template in PingFlow |

Settings are optional; see [.env.example](.env.example).

## How it works

```mermaid
flowchart LR
    browser["Website"]
    api["API<br/>Fastify"]
    jobs["Background job<br/>every 2 seconds"]
    pg[("PostgreSQL")]
    pingflow["PingFlow<br/>(optional)"]

    browser -->|HTTP| api
    api -->|"live updates"| browser
    api --> pg
    pg -->|"NOTIFY: seats changed"| api
    jobs -->|"free expired holds,<br/>offer to waitlist"| pg
    jobs -->|email| pingflow
```

The central rule is in the database, not in the JavaScript:

```sql
EXCLUDE USING gist (trip_id WITH =, seat_no WITH =, segment WITH &&)
WHERE (status IN ('held', 'confirmed'))
```

"No two active bookings may have the same trip, the same seat and overlapping
journeys."

## Measured results

On one laptop, with the API, PostgreSQL and the load generator (k6) all sharing it.

| Test | Result |
|---|---|
| 500 different users ask for one seat at once | 1 booked, 499 refused |
| 100 users at a time booking on 20 buses for 30 seconds | 3,981 bookings, 0 failed requests, 0 seats sold twice |
| Response time in that test (95% were faster than) | 274 ms overall, 278 ms to hold a seat |
| Seat-map query on 200,000 bookings (database time) | 0.12 ms with indexes, 34 ms without |

`load:verify` checks the data by comparing every pair of bookings, so the result
doesn't depend on trusting the rule. To repeat the load test, run
`npm run load:setup`, then `npm run load:server`, and in a second terminal
`npm run load:run` and `npm run load:verify`.

## Limits

- The payment company is simulated. A real one would confirm by webhook.
- One seat per booking. A group books seats one at a time.
- Not deployed yet.
