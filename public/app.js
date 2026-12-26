const $ = (selector) => document.querySelector(selector);
const rupees = (paise) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(paise / 100);
const when = (time) => new Date(time).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const dayInIndia = (daysAhead) => new Date(Date.now() + daysAhead * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

let session = JSON.parse(localStorage.getItem('session') ?? 'null');
let search; // { from, to, date }
let tripId; // the bus whose seats are shown
let live; // the open "seats changed" stream
let mySeats = new Set();
let afterLogin;

// Builds an element. Text always goes in as text, never as HTML.
function make(tag, props = {}, ...children) {
  const { dataset, ...rest } = props;
  const element = Object.assign(document.createElement(tag), rest);
  Object.assign(element.dataset, dataset);
  element.append(...children.filter((child) => child != null));
  return element;
}

async function api(method, path, body) {
  const response = await fetch(`/api${path}`, {
    method,
    headers: { ...(body && { 'content-type': 'application/json' }), ...(session && { authorization: `Bearer ${session.token}` }) },
    body: body && JSON.stringify(body),
  });
  const data = response.status === 204 ? undefined : await response.json();
  if (response.ok) return data;
  if (response.status === 401 && session) setSession(null);
  throw Object.assign(new Error(data.message), { code: data.code });
}

function say(text, isError = false) {
  const box = $('#message');
  box.textContent = text;
  box.classList.toggle('error', isError);
  box.hidden = !text;
}

// Runs a button's work once at a time and shows any problem.
async function run(button, work) {
  button.disabled = true;
  say('');
  try { await work(); } catch (error) { say(error.message, true); } finally { button.disabled = false; }
}
const button = (text, work, className = '') => make('button', { type: 'button', textContent: text, className, onclick: (event) => run(event.currentTarget, work) });

// ---- Login ----
let isNewAccount = false;

function setSession(value) {
  session = value;
  if (value) localStorage.setItem('session', JSON.stringify(value)); else localStorage.removeItem('session');
  $('#who').textContent = value?.user.name ?? '';
  $('#login-button').textContent = value ? 'Log out' : 'Log in';
  loadMine().catch(() => {});
}

function askLogin(next) {
  afterLogin = next;
  $('#login-error').textContent = '';
  $('#login').showModal();
}

$('#login-button').onclick = () => {
  if (!session) return askLogin();
  setSession(null);
  return showSeats().catch(() => {});
};
$('#login-close').onclick = () => $('#login').close();
$('#login-switch').onclick = () => {
  isNewAccount = !isNewAccount;
  $('#name-row').hidden = !isNewAccount;
  $('#name-row input').required = isNewAccount;
  $('#login h2').textContent = isNewAccount ? 'Create an account' : 'Log in';
  $('#login-submit').textContent = isNewAccount ? 'Create account' : 'Log in';
  $('#login-switch').textContent = isNewAccount ? 'I have an account' : 'Create an account';
};
$('#login form').onsubmit = async (event) => {
  event.preventDefault();
  const { name, email, password } = Object.fromEntries(new FormData(event.target));
  $('#login-submit').disabled = true;
  try {
    setSession(await api('POST', isNewAccount ? '/auth/register' : '/auth/login', { ...(isNewAccount && { name }), email, password }));
    event.target.reset();
    $('#login').close();
    await afterLogin?.();
  } catch (error) {
    if ($('#login').open) $('#login-error').textContent = error.message;
    else say(error.message, true);
  } finally {
    $('#login-submit').disabled = false;
  }
};

// ---- Search ----
async function showTrips() {
  const trips = await api('GET', `/trips?${new URLSearchParams(search)}`);
  $('#trips').replaceChildren(...trips.map((trip) => make('article', { className: `card row${trip.trip_id === tripId ? ' chosen' : ''}` },
    make('div', {},
      make('h2', { textContent: trip.bus_name }),
      make('p', { textContent: `${when(trip.boards_at)} → ${when(trip.arrives_at)}` }),
      make('p', { className: 'soft', textContent: `${rupees(trip.price_paise)} · ${trip.is_closed ? 'booking closed' : `${trip.free_seats} of ${trip.seat_count} seats free`}` })),
    trip.is_closed ? null : button(trip.free_seats ? 'Choose seat' : 'Full: see waitlist', () => openTrip(trip.trip_id)))));
  if (!trips.length) $('#trips').append(make('p', { className: 'card', textContent: 'No buses that day. Try another date.' }));
}

$('#search').onsubmit = (event) => {
  event.preventDefault();
  run(event.submitter, async () => {
    search = Object.fromEntries(new FormData(event.target));
    closeTrip();
    await showTrips();
  });
};

// ---- Seats ----
function closeTrip() {
  live?.close();
  tripId = undefined;
  $('#seats').hidden = true;
}

async function openTrip(id) {
  live?.close();
  tripId = id;
  live = new EventSource(`/api/trips/${id}/live`);
  live.onmessage = refreshSoon;
  await refresh();
}

// Many changes close together cause one refresh, not many.
let timer;
function refreshSoon() {
  clearTimeout(timer);
  timer = setTimeout(() => refresh().catch(() => {}), 150);
}
const refresh = () => Promise.all([loadMine(), search && showTrips()]).then(showSeats);

async function showSeats() {
  if (!tripId) return;
  const shown = tripId;
  const trip = await api('GET', `/trips/${tripId}/seats?${new URLSearchParams({ from: search.from, to: search.to })}`);
  if (shown !== tripId) return; // another bus was opened meanwhile
  const isFull = trip.seats.every((seat) => !seat.isFree);
  $('#seats').hidden = false;
  $('#seats').replaceChildren(
    make('h2', { textContent: `${trip.bus_name}: ${trip.from_city} → ${trip.to_city}` }),
    make('p', { className: 'soft', textContent: `${rupees(trip.price_paise)} per seat. Crossed-out seats are taken on some part of this journey.` }),
    make('div', { className: 'bus' }, ...trip.seats.map(({ seatNo, isFree }) => {
      const isMine = !isFree && mySeats.has(`${trip.trip_id}:${seatNo}`);
      const seat = button(String(seatNo), () => take(seatNo), `seat${isMine ? ' mine' : ''}`);
      seat.disabled = !isFree;
      seat.setAttribute('aria-label', `Seat ${seatNo}, ${isMine ? 'yours' : isFree ? 'free' : 'taken'}`);
      return seat;
    })),
    isFull ? button('Join the waitlist', joinWaitlist) : null,
  );
}

async function take(seatNo) {
  if (!session) return askLogin(() => take(seatNo));
  try {
    await api('POST', '/bookings', { tripId, from: search.from, to: search.to, seatNo });
    say(`Seat ${seatNo} is held for you. Pay below to confirm it.`);
  } finally {
    await refresh();
  }
}

async function joinWaitlist() {
  if (!session) return askLogin(joinWaitlist);
  const entry = await api('POST', '/waitlist', { tripId, from: search.from, to: search.to });
  say(`You are number ${entry.place_in_queue} on the waitlist. If a seat is freed, it is held for you automatically.`);
  await refresh();
}

// ---- My bookings ----
const STATUS = { held: 'Held', confirmed: 'Confirmed', cancelled: 'Cancelled', expired: 'Ran out of time' };

async function loadMine() {
  if (!session) {
    mySeats = new Set();
    $('#mine').hidden = true;
    return;
  }
  const [bookings, waitlist] = await Promise.all([api('GET', '/bookings'), api('GET', '/waitlist')]);
  mySeats = new Set(bookings.filter((b) => ['held', 'confirmed'].includes(b.status)).map((b) => `${b.trip_id}:${b.seat_no}`));
  const waiting = waitlist.filter((entry) => entry.status === 'waiting');
  const act = (method, path, message, body) => async () => {
    try { say(message(await api(method, path, body))); } finally { await refresh(); }
  };
  $('#mine').hidden = !(bookings.length || waiting.length);
  $('#mine').replaceChildren(
    make('h2', { textContent: 'My bookings' }),
    ...waiting.map((entry) => make('article', { className: 'card row' },
      make('div', {},
        make('strong', { textContent: `${entry.from_city} → ${entry.to_city}: waitlist` }),
        make('p', { className: 'soft', textContent: `${entry.bus_name}, ${when(entry.boards_at)} · number ${entry.place_in_queue} in the queue` })),
      button('Leave waitlist', act('DELETE', `/waitlist/${entry.id}`, () => 'You left the waitlist.'), 'plain'))),
    ...bookings.map((booking) => make('article', { className: 'card row' },
      make('div', {},
        make('strong', { textContent: `${booking.from_city} → ${booking.to_city}, seat ${booking.seat_no}` }),
        make('p', { className: 'soft', textContent: `${booking.bus_name}, ${when(booking.boards_at)} · ${rupees(booking.price_paise)}` }),
        make('p', { textContent: STATUS[booking.status] + (booking.refund_paise ? `, ${rupees(booking.refund_paise)} refunded` : '') },
          booking.status === 'held' ? make('span', { className: 'time-left', dataset: { until: booking.hold_expires_at } }) : null)),
      make('div', { className: 'actions' },
        booking.status === 'held' ? button('Pay (test)', act('POST', `/bookings/${booking.id}/pay`, () => 'Paid. Your seat is confirmed.', { paymentToken: 'test_success' })) : null,
        ['held', 'confirmed'].includes(booking.status) && new Date(booking.boards_at) > new Date()
          ? button(booking.status === 'held' ? 'Release seat' : 'Cancel', act('POST', `/bookings/${booking.id}/cancel`,
            (result) => (booking.status === 'held' ? 'Seat released.' : `Cancelled. ${rupees(result.refund_paise)} refunded.`)), 'plain') : null))),
  );
  tick();
}

// Counts down the time left to pay.
function tick() {
  let hasEnded = false;
  document.querySelectorAll('[data-until]').forEach((element) => {
    const seconds = Math.max(0, Math.ceil((new Date(element.dataset.until) - Date.now()) / 1000));
    element.textContent = `, pay within ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    hasEnded ||= seconds === 0;
  });
  if (hasEnded) refreshSoon();
}
setInterval(tick, 1000);
// Shows a waitlist offer even when no bus is open on the page.
setInterval(() => { if (session && !document.hidden) loadMine().catch(() => {}); }, 15_000);

// ---- Start ----
try {
  const cities = await api('GET', '/cities');
  for (const name of ['from', 'to']) $(`[name=${name}]`).append(...cities.map((city) => make('option', { textContent: city })));
  if (cities.includes('Delhi') && cities.includes('Lucknow')) { $('[name=from]').value = 'Delhi'; $('[name=to]').value = 'Lucknow'; }
  $('[name=date]').min = dayInIndia(0);
  $('[name=date]').value = dayInIndia(1);
  if (!cities.length) say('There are no buses yet. Run "npm run seed" to add demo data.');
} catch (error) {
  say(error.message, true);
}
setSession(session);
