# The project in simple words

## 1. The problem

A bus goes Delhi → Agra → Kanpur → Lucknow. Two things are hard:

1. **Two people click seat 12 at the same moment.** Only one may get it.
2. **A seat can be used twice.** If Ravi gets off at Agra, Sam can sit there from
   Agra onwards. If we only stored "seat 12 is sold", that seat would travel empty.

## 2. Storing a journey as numbers

Every stop has a position: Delhi 0, Agra 1, Kanpur 2, Lucknow 3. A journey is a
range that includes the start but not the end.

| Person | Journey | Range | Parts of the road used |
|---|---|---|---|
| Ravi | Delhi → Agra | `[0,1)` | 0 |
| Sam | Agra → Lucknow | `[1,3)` | 1, 2 |
| Priya | Delhi → Kanpur | `[0,2)` | 0, 1 |

Ravi and Sam share no part, so both fit. Priya shares part 0 with Ravi and part 1
with Sam, so she is refused. PostgreSQL has a sign for "these overlap": `&&`.

## 3. The race, and how it is solved

The obvious code is wrong:

```
is seat 12 free?   -> yes
book seat 12
```

Ravi and Sam can both ask before either has booked. Both hear "yes", and both
book. Run `npm run demo:race` to see it: with 50 people, that code sold one seat
44 times on my laptop.

The fix is to **not ask first**. We just try to insert the booking, and a rule in
the database decides:

```sql
EXCLUDE USING gist (trip_id WITH =, seat_no WITH =, segment WITH &&)
WHERE (status IN ('held', 'confirmed'))
```

In words: *two active bookings can't have the same trip, the same seat and
overlapping journeys.* If two inserts arrive together, PostgreSQL makes one wait
for the other. The second then adds nothing (`ON CONFLICT DO NOTHING`), and we
answer "Someone else just took this seat".

A normal `UNIQUE` rule can't do this, because it only compares for *equal*.
`[0,1)` and `[0,2)` are not equal, but they do overlap.

Code: [002_bookings.sql](src/db/migrations/002_bookings.sql) and
[seats.js](src/services/seats.js).

## 4. The life of a booking

```mermaid
stateDiagram-v2
    [*] --> held: choose a seat
    held --> confirmed: pay in time
    held --> expired: 5 minutes pass
    held --> cancelled: release it
    confirmed --> cancelled: cancel, with a refund
```

Only `held` and `confirmed` block a seat. When a booking becomes `expired` or
`cancelled`, the rule stops counting it and the seat is free again.

### Following one booking

1. **Search.** The website asks for buses from Agra to Lucknow on a date. The date
   means the day the bus reaches *Agra*, in India time.
2. **Hold.** Ravi clicks seat 12. The API checks his login, that booking is still
   open (it closes 30 minutes before boarding), and that he holds fewer than 4
   seats on this trip. Then it tries the insert.
3. **Pay.** The booking row is locked, the payment is made, a `payment` line is
   added to the ledger, and the status becomes `confirmed`. All of that is one
   transaction, so it happens completely or not at all.
4. **Cancel.** The refund is worked out, a `refund` line is added, and the seat is
   offered to the waitlist in the same transaction.

## 5. Money

- Amounts are whole **paise**, never decimals. In JavaScript `0.1 + 0.2` is
  `0.30000000000000004`, which is not acceptable for money.
- The `ledger` table is a history. Rows are only added, never changed.
- Each booking can have one payment and one refund, enforced by
  `UNIQUE (booking_id, kind)`. So 20 fast clicks on "Pay" charge once.

| Cancelled before boarding | Refund on a ₹900 ticket |
|---|---|
| 24 hours or more | 90%: ₹810 |
| 6 to 24 hours | 50%: ₹450 |
| Less than 6 hours | Nothing |
| The company cancels the trip | 100%: ₹900 |

Hours are counted from the passenger's own stop, not from where the bus starts.

## 6. The waitlist

The bus is full. Sam joins the queue, then Priya. Ravi cancels:

1. In the same transaction as the cancellation, the seat is **held for Sam** for
   15 minutes. A stranger can't grab it in between.
2. If Sam pays, it's his. If not, it is held for Priya next.
3. If the first person needs Delhi → Lucknow but only Delhi → Agra is free, they
   are skipped but keep their place.

**The hidden race:** Sam sees "full" and is about to join. At that exact moment
Ravi's cancellation looks at the queue, finds it empty, and finishes. Then Sam
joins, and waits for a seat that is already free. To stop this, joining and
cancelling both lock the trip row first, so they happen one after the other.

Normal booking does *not* take that lock, so 40 people can book 40 different
seats of one bus without waiting for each other.

Code: [waitlist.js](src/services/waitlist.js) and
[cancellations.js](src/services/cancellations.js).

## 7. Holds that run out

A background job looks for expired holds every 2 seconds. If someone tries to book
such a seat before the job gets there, the booking request cleans it up itself, so
nobody waits for the job. The waitlist still goes first.

## 8. Live seat map

When a seat changes, the transaction sends a small PostgreSQL message (`NOTIFY`).
Every API server is listening and tells its open browsers "something changed"
through a connection that stays open (Server-Sent Events). The browsers then fetch
the seats again. It works with several servers and needs no Redis.

## 9. Login

- Passwords are stored as slow, salted hashes (scrypt), never as text.
- After login you get a signed token (JWT). The user id always comes from the
  token, never from the request body, so nobody can book or cancel as someone else.
- Another person's booking answers "not found", so ids can't be used to snoop.
- Login attempts are limited to 10 a minute.

## 10. How it was tested

35 tests run against a real PostgreSQL database. The interesting ones are races:

- 200 people want one seat: exactly 1 gets it
- 20 payment clicks: 1 charge. 20 cancel clicks: 1 refund, 1 waitlist offer
- A trip is cancelled while people are booking it: nobody keeps a seat
- 80 people hold, pay, cancel and queue at once: every rule still holds

A passing test only means something if it can fail. So I removed each lock on
purpose and checked that a test noticed. One didn't, because it depended on lucky
timing. I replaced luck with a test that pauses a cancellation halfway.

### Bugs found along the way

| Bug | How it was found | Fix |
|---|---|---|
| Search showed too few free seats for people boarding mid-route. A column name inside a subquery meant the booking's stop, not the searched one. | A test | Name the table explicitly |
| The server took too long to stop while a live seat map was open | GitHub's test run on Node 22 failed; my laptop has Node 24 | Close those connections on shutdown |
| The load test reported 416 refusals instead of 499 | Its own check. 83 users could not connect in the same instant. | Everyone connects first, then asks together |

## 11. The code

| Folder | What is in it |
|---|---|
| `src/db/migrations` | The tables and the seat rule |
| `src/services` | The logic: trips, bookings, payments, cancellations, waitlist |
| `src/routes` | The web addresses, and checks on what people send |
| `src/jobs.js`, `src/live.js` | Background work and live updates |
| `public` | The website, in plain JavaScript |
| `test`, `load-tests` | Tests and the k6 load test |

Good reading order: `002_bookings.sql`, `seats.js`, `bookings.js`, `payments.js`,
`cancellations.js`, `waitlist.js`.

## 12. Interview questions

**Why not check whether the seat is free first?**
Two people can both get "yes" before either books. The check and the booking must
be one step, so the database does both.

**Why not lock the whole bus?**
It would work, but everyone booking any seat on that bus would queue. The rule
only makes people wait if they want the same seat.

**Why PostgreSQL and not a Redis lock?**
The booking is stored in PostgreSQL, so the rule belongs beside it. A Redis lock
can expire too early or be forgotten by some new code. The database rule can't be
skipped.

**What is a deadlock, and what do you do about it?**
Two transactions each wait for the other. PostgreSQL cancels one. Our
`transaction()` helper runs that one again, up to 3 times.

**What if the server crashes in the middle of a payment?**
The transaction is undone, so the seat is still only held. The payment company
gets the booking id as a key, so paying again means the same charge. With a real
company I would also add its webhook, for a payment that succeeds just before a
crash and is never retried.

**What would you improve next?**
A real payment company, group bookings, women-only seats, and prices that change
with demand.

### The project as a story (STAR)

- **Situation:** Bus seats are sold for parts of a route, and popular seats are
  clicked by many people at once.
- **Task:** Never sell one seat twice for overlapping journeys, and still reuse it
  after a passenger gets off.
- **Action:** I stored journeys as ranges and used a PostgreSQL exclusion
  constraint as the final judge. I added timed holds, payments that are safe to
  repeat, and a waitlist that fills freed seats in the same transaction. I tested
  it with races and broke the locks on purpose to prove the tests worked.
- **Result:** With 500 users asking for one seat at once, 1 got it and 499 were
  refused. In a 30-second load test, 3,981 bookings were made with none sold twice.

### Resume lines

- Built a bus booking API (Node.js, Fastify, PostgreSQL) that resells seats across
  non-overlapping journeys, using a **GiST exclusion constraint** to prevent double
  booking: **500 concurrent users, one seat, exactly one booking**.
- Designed timed seat holds, **idempotent payments** and refunds, and a waitlist
  that reassigns freed seats in the same transaction; verified **0 double bookings
  across 3,981** in a k6 load test with a **274 ms p95** for 100 concurrent users.
- Cut the seat-map query from **34 ms to 0.12 ms** on 200,000 rows with partial
  indexes; 35 automated tests, including race conditions, run in GitHub Actions.
