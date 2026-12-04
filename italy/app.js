(() => {
  'use strict';

  // ---------- small helpers ----------
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const enc = encodeURIComponent;
  const store = {
    get(k, d) { try { const v = localStorage.getItem('italy.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('italy.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
    del(k) { try { localStorage.removeItem('italy.' + k); } catch { /* private mode */ } },
  };
  const b64 = {
    enc(buf) { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); },
    dec(s) { return Uint8Array.from(atob(s), c => c.charCodeAt(0)); },
  };
  let toastTimer;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg; t.classList.add('on');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 2200);
  }

  // ---------- sealed data ----------
  const DATA_URL = 'trip.enc.json';
  let box = null;     // the sealed file as fetched
  let aesKey = null;  // CryptoKey once unlocked
  let trip = null;    // the opened itinerary

  async function fetchBox() {
    const r = await fetch(DATA_URL, { cache: 'no-store' });
    if (!r.ok) throw new Error('fetch ' + r.status);
    return r.json();
  }
  // Accents are ignored, so a keyboard that turns i into í (or does not) opens it either way.
  const foldPass = p => p.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  async function keyFromPass(pass, b) {
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(foldPass(pass)), 'PBKDF2', false, ['deriveBits']);
    return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: b64.dec(b.salt), iterations: b.iter }, base, 256);
  }
  const importAes = raw => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  async function openBox(b, key) {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64.dec(b.iv) }, key, b64.dec(b.data));
    return JSON.parse(new TextDecoder().decode(plain));
  }
  async function sealText(text) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, new TextEncoder().encode(text));
    return JSON.stringify({ v: 1, kdf: box.kdf, iter: box.iter, salt: box.salt, iv: b64.enc(iv), data: b64.enc(data) }) + '\n';
  }

  // ---------- lock screen ----------
  function showLock(msg) {
    $('#app').hidden = true; $('#lock').hidden = false;
    if (msg) $('#lock-err').textContent = msg;
    setTimeout(() => $('#pass').focus(), 50);
  }
  $('#pass-show').addEventListener('click', e => {
    const p = $('#pass'), on = p.type === 'password';
    p.type = on ? 'text' : 'password';
    e.currentTarget.textContent = on ? 'Hide' : 'Show';
    e.currentTarget.setAttribute('aria-pressed', String(on));
  });
  $('#lock-form').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('#unlock'), err = $('#lock-err');
    err.textContent = ''; btn.disabled = true; btn.textContent = 'Opening';
    try {
      if (!box) box = await fetchBox();
      const raw = await keyFromPass($('#pass').value, box);
      const key = await importAes(raw);
      trip = await openBox(box, key);
      aesKey = key;
      store.set('key', { salt: box.salt, raw: b64.enc(raw) });
      $('#pass').value = '';
      start();
    } catch (ex) {
      err.textContent = box
        ? 'That passphrase did not open it. Check capitals and symbols, then try again.'
        : 'The itinerary could not be loaded. Check the connection and try again.';
    } finally { btn.disabled = false; btn.textContent = 'Open itinerary'; }
  });

  async function boot() {
    if (!window.crypto || !crypto.subtle) {
      showLock('This page has to be opened over https to unlock.'); return;
    }
    try { box = await fetchBox(); } catch { box = null; }
    const saved = store.get('key');
    if (box && saved && saved.salt === box.salt) {
      try {
        const key = await importAes(b64.dec(saved.raw));
        trip = await openBox(box, key); aesKey = key;
        start(); return;
      } catch { store.del('key'); }
    }
    showLock(box ? '' : 'The itinerary could not be loaded. Check the connection and try again.');
  }

  async function checkForUpdate(quiet) {
    try {
      if (navigator.onLine === false) throw new Error('offline');
      const fresh = await fetchBox();
      if (fresh.iv === box.iv && fresh.salt === box.salt) { if (!quiet) toast('Already up to date'); return; }
      if (fresh.salt !== box.salt) { box = fresh; store.del('key'); showLock('The passphrase has changed. Enter the new one.'); return; }
      trip = await openBox(fresh, aesKey); box = fresh;
      prep(); route(); toast('Itinerary updated');
    } catch { if (!quiet) toast('No connection. Showing the saved copy.'); }
  }

  // ---------- dates ----------
  const tz = () => (trip.meta && trip.meta.timezone) || 'Europe/Rome';
  const romeToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: tz(), year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const romeMinutes = () => {
    const p = new Intl.DateTimeFormat('en-GB', { timeZone: tz(), hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date());
    return (+p.find(x => x.type === 'hour').value % 24) * 60 + +p.find(x => x.type === 'minute').value;
  };
  const asDate = iso => new Date(iso + 'T12:00:00Z');
  const fmt = (iso, o) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...o }).format(asDate(iso));
  const dayDiff = (a, b) => Math.round((asDate(b) - asDate(a)) / 864e5);
  const minutesOf = t => { const m = /^(\d{1,2}):(\d{2})$/.exec(t || ''); return m ? +m[1] * 60 + +m[2] : null; };

  // ---------- state ----------
  const state = { day: null, filter: 'all' };
  let done = {};
  const SEASONS = { lent: 'Lent', red: 'Red', white: 'White', easter: 'Easter' };
  const STATUS = {
    booked: 'Booked', requested: 'Requested', tobook: 'To book', undecided: 'Deciding', walkup: 'No booking needed',
  };
  const GLYPH = {
    pray: '<path d="M12 4v16M7 9h10"/>',
    see: '<path d="M5 20V11a7 7 0 0 1 14 0v9M3.5 20h17M9.5 20v-6a2.5 2.5 0 0 1 5 0v6"/>',
    go: '<path d="M4 12h15M13.5 6.5 19 12l-5.5 5.5"/>',
    eat: '<path d="M8 4v16M5.5 4v4.5a2.5 2.5 0 0 0 5 0V4M16.5 20V4c-2 1.5-3 4-3 7h3"/>',
    rest: '<path d="M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z"/>',
    do: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  };
  const svg = (inner, cls = '') => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${inner}</svg>`;
  const ICON = {
    dir: '<path d="M12 21s-6.5-6.1-6.5-11a6.5 6.5 0 0 1 13 0c0 4.9-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
    call: '<path d="M6.5 4h3l1.5 4-2 1.5a11 11 0 0 0 5.5 5.5l1.5-2 4 1.5v3a2 2 0 0 1-2 2A15 15 0 0 1 4.5 6a2 2 0 0 1 2-2z"/>',
    copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M5.5 15.5h-.5a1.5 1.5 0 0 1-1.5-1.5V5A1.5 1.5 0 0 1 5 3.5h9A1.5 1.5 0 0 1 15.5 5v.5"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  };

  function prep() {
    // give every item a stable id for the "done" ticks, and index bookings by day
    trip.days.forEach(d => {
      const seen = {};
      d.items.forEach(i => {
        let slug = (i.title || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        seen[slug] = (seen[slug] || 0) + 1;
        if (seen[slug] > 1) slug += '-' + seen[slug];
        i._id = d.date + '|' + slug;
      });
    });
    trip._dayOfBooking = {};
    trip.days.forEach(d => d.items.forEach(i => { if (i.booking && !trip._dayOfBooking[i.booking]) trip._dayOfBooking[i.booking] = d.date; }));
    const dates = trip.days.map(d => d.date);
    const today = romeToday();
    if (!state.day || !dates.includes(state.day)) {
      state.day = dates.includes(today) ? today : (today < dates[0] ? dates[0] : dates[dates.length - 1]);
    }
  }

  // ---------- links ----------
  function mapsUrl(q, mode) {
    const m = mode || 'walk';
    if (store.get('maps', 'google') === 'apple') {
      return `https://maps.apple.com/?daddr=${enc(q)}&dirflg=${{ walk: 'w', drive: 'd', transit: 'r' }[m]}`;
    }
    return `https://www.google.com/maps/dir/?api=1&destination=${enc(q)}&travelmode=${{ walk: 'walking', drive: 'driving', transit: 'transit' }[m]}`;
  }
  const dirBtn = (q, mode, label = 'Directions') =>
    `<a class="btn btn-dir" href="${esc(mapsUrl(q, mode))}" target="_blank" rel="noopener">${svg(ICON.dir)}<span>${esc(label)}</span></a>`;
  const prettyPhone = p => {
    const m = /^\+39(\d+)$/.exec(p);
    return m ? '+39 ' + m[1].replace(/^(\d{3})(\d{3})(\d+)$/, '$1 $2 $3') : p;
  };
  const callBtn = (p, label) =>
    `<a class="btn" href="tel:${esc(p)}">${svg(ICON.call)}<span>${esc(label || 'Call')}</span></a>`;
  const linkBtn = (url, label) =>
    `<a class="btn" href="${esc(url)}" target="_blank" rel="noopener">${svg(ICON.link)}<span>${esc(label || 'Open site')}</span></a>`;
  const codeBtn = (code, label) =>
    `<button type="button" class="code" data-copy="${esc(code)}" aria-label="Copy ${esc(label || 'code')} ${esc(code)}">` +
    `<small>${esc(label || 'Code')}</small><b>${esc(code)}</b>${svg(ICON.copy)}</button>`;

  // ---------- pieces ----------
  function resHtml(id, open) {
    const b = trip.bookings[id]; if (!b) return '';
    const more = b.more || [];
    const lead = b.status !== 'booked' && more.length ? more[0] : '';
    const rest = lead ? more.slice(1) : more;
    const detail =
      `<p class="res-when">${esc(b.when || '')}</p>` +
      (rest.length ? `<ul>${rest.map(m => `<li>${esc(m)}</li>`).join('')}</ul>` : '') +
      ((b.link || b.phone) ? `<div class="actions">${b.link ? linkBtn(b.link, b.linkLabel || 'Booking site') : ''}${b.phone ? callBtn(b.phone, 'Call ' + prettyPhone(b.phone)) : ''}</div>` : '');
    return `<div class="res st-${esc(b.status)}">
      <div class="res-top"><span class="st">${esc(STATUS[b.status] || b.status)}</span>${b.code ? codeBtn(b.code, b.codeLabel) : ''}</div>
      ${lead ? `<p class="res-lead">${esc(lead)}</p>` : ''}
      ${b.tickets ? `<p class="res-tix">${esc(b.tickets)}</p>` : ''}
      ${open ? `<div class="res-detail">${detail}</div>` : `<details><summary>Booking details</summary><div class="res-detail">${detail}</div></details>`}
    </div>`;
  }

  function itemHtml(i, d, isNext, sameAs) {
    const isDone = !!done[i._id];
    const q = i.map || (i.stayRef && trip.stays[i.stayRef].map);
    // how you get here from the stop before: mode, distance, time
    const g = i.leg;
    const leg = g ? [g.mode + (g.from ? ' from ' + g.from : ''), g.dist, g.time].filter(Boolean).join(', ') : '';
    return `<li class="item kind-${esc(i.kind || 'do')}${i.optional ? ' optional' : ''}${isDone ? ' done' : ''}${isNext ? ' next' : ''}" data-id="${esc(i._id)}">
      ${leg ? `<p class="leg">${esc(leg)}</p>` : ''}
      <div class="rail"><time>${esc(i.time || '')}</time>${svg(GLYPH[i.kind] || GLYPH.do, 'glyph')}</div>
      <div class="card">
        <div class="head">
          <h3>${esc(i.title)}</h3>
          <button type="button" class="tick" aria-pressed="${isDone}" aria-label="Mark ${esc(i.title)} done">${svg(GLYPH.do)}</button>
        </div>
        ${isNext ? '<p class="flag flag-next">Up next</p>' : ''}
        ${i.optional ? '<p class="flag">Optional</p>' : ''}
        ${i.who ? `<p class="who">${esc(i.who)}</p>` : ''}
        ${i.desc ? `<p class="desc">${esc(i.desc)}</p>` : ''}
        ${i.booking ? (sameAs
          ? `<p class="res res-same st-${esc(trip.bookings[i.booking].status)}"><span class="st">${esc(STATUS[trip.bookings[i.booking].status])}</span><span>Same booking as ${esc(sameAs)}, above.</span></p>`
          : resHtml(i.booking, false)) : ''}
        ${(q || i.phone) ? `<div class="actions">${q ? dirBtn(q, i.mode) : ''}${i.phone ? callBtn(i.phone) : ''}</div>` : ''}
      </div>
    </li>`;
  }

  function stayHtml(key, full, arriving) {
    const s = trip.stays[key]; if (!s) return '';
    return `<section class="stay${full ? ' stay-full' : ''}" id="stay-${esc(key)}">
      ${full ? `<h3>${esc(s.city)}</h3>` : '<p class="stay-label">Tonight</p>'}
      <p class="stay-name">${esc(s.name)}</p>
      <p class="stay-addr">${esc(s.address)}</p>
      ${full ? `<p class="stay-nights">${esc(s.nights)}</p>` : ''}
      ${(full || arriving) ? `<dl><dt>Check-in</dt><dd>${esc(s.checkin)}</dd>${full ? `<dt>Checkout</dt><dd>${esc(s.checkout)}</dd><dt>Host</dt><dd>${esc(s.host)}</dd>` : ''}</dl>` : ''}
      <div class="res-top">${codeBtn(s.code, 'Confirmation')}</div>
      <div class="actions">${dirBtn(s.map, 'walk')}${s.phone ? callBtn(s.phone, full ? 'Call ' + prettyPhone(s.phone) : 'Call host') : ''}${full && s.link ? linkBtn(s.link, s.linkLabel) : ''}${full ? '' : `<a class="btn" href="#bookings/stay-${esc(key)}">Stay details</a>`}</div>
      ${full && s.notes ? `<ul class="notes">${s.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
    </section>`;
  }

  // ---------- views ----------
  function viewDays() {
    const days = trip.days, idx = Math.max(0, days.findIndex(d => d.date === state.day));
    const d = days[idx], today = romeToday();
    const first = days[0].date, last = days[days.length - 1].date;
    const live = today >= first && today <= last;
    const total = d.items.filter(i => !i.optional).length;
    const ticked = d.items.filter(i => !i.optional && done[i._id]).length;

    let nextId = null;
    if (d.date === today) {
      const now = romeMinutes();
      const n = d.items.find(i => !i.optional && !done[i._id] && minutesOf(i.time) != null && minutesOf(i.time) >= now - 20);
      nextId = n ? n._id : null;
    }
    let note = '';
    if (today < first) {
      const n = dayDiff(today, first);
      note = `<p class="when-note">${n === 1 ? 'We leave tomorrow.' : `${n} days until we leave.`}</p>`;
    } else if (live && d.date !== today) {
      note = `<p class="when-note"><a href="#day/${today}">Go to today, ${esc(fmt(today, { weekday: 'long', day: 'numeric', month: 'long' }))}</a></p>`;
    }
    const prevStay = idx > 0 ? days[idx - 1].stay : null;

    return `
    <header class="band season-${esc(d.season || 'lent')}">
      <p class="band-meta"><span>Day ${idx + 1} of ${days.length}</span>${d.feast ? `<span class="feast">${esc(d.feast)}</span>` : ''}</p>
      <p class="band-date">${esc(fmt(d.date, { weekday: 'long', day: 'numeric', month: 'long' }))}</p>
      <h1>${esc(d.title)}</h1>
      <p class="band-city">${esc(d.city)}</p>
    </header>
    <nav class="strip" aria-label="Days">
      ${days.map(x => `<a href="#day/${x.date}" class="chip season-${esc(x.season || 'lent')}${x.date === d.date ? ' sel' : ''}${x.date === today ? ' today' : ''}"${x.date === d.date ? ' aria-current="date"' : ''} aria-label="${esc(fmt(x.date, { weekday: 'long', day: 'numeric', month: 'long' }))}">
        <span>${esc(fmt(x.date, { weekday: 'short' }))}</span><b>${esc(fmt(x.date, { day: 'numeric' }))}</b></a>`).join('')}
    </nav>
    ${note}
    ${(d.alerts && d.alerts.length) ? `<section class="alerts" aria-label="Know before you go"><ul>${d.alerts.map(a => `<li>${esc(a)}</li>`).join('')}</ul></section>` : ''}
    <p class="progress" id="progress">${total ? `${ticked} of ${total} done` : ''}</p>
    <ol class="timeline">${(() => {
      // a booking that covers several stops in one day is shown in full once, then referred to
      const first = {};
      return d.items.map(i => {
        const same = i.booking && first[i.booking];
        if (i.booking && !same) first[i.booking] = i.title;
        return itemHtml(i, d, i._id === nextId, same);
      }).join('');
    })()}</ol>
    ${d.stay ? stayHtml(d.stay, false, d.stay !== prevStay) : ''}
    <nav class="pager" aria-label="Other days">
      ${idx > 0 ? `<a href="#day/${days[idx - 1].date}" class="pg-prev"><small>Previous</small>${esc(fmt(days[idx - 1].date, { weekday: 'short', day: 'numeric' }))}</a>` : '<span></span>'}
      ${idx < days.length - 1 ? `<a href="#day/${days[idx + 1].date}" class="pg-next"><small>Next</small>${esc(fmt(days[idx + 1].date, { weekday: 'short', day: 'numeric' }))}</a>` : '<span></span>'}
    </nav>`;
  }

  function viewBookings() {
    const groups = ['Flights', 'Van', 'Trains', 'Tickets and tours', 'Transfers', 'Tables'];
    const all = Object.entries(trip.bookings);
    const isOpen = b => b.status !== 'booked' && b.status !== 'walkup';
    const nBooked = all.filter(([, b]) => b.status === 'booked').length + Object.keys(trip.stays).length;
    const nOpen = all.filter(([, b]) => isOpen(b)).length;
    const show = b => state.filter === 'all' || (state.filter === 'booked' ? b.status === 'booked' : isOpen(b));
    const card = ([id, b]) => {
      const day = trip._dayOfBooking[id];
      return `<article class="bk" id="bk-${esc(id)}"><h3>${esc(b.title)}</h3>${resHtml(id, true)}
        ${day ? `<p class="bk-day"><a href="#day/${day}">See it in the day plan, ${esc(fmt(day, { weekday: 'short', day: 'numeric', month: 'short' }))}</a></p>` : ''}</article>`;
    };
    const f = (k, label) => `<a href="#bookings/${k}" class="pill${state.filter === k ? ' sel' : ''}"${state.filter === k ? ' aria-current="true"' : ''}>${label}</a>`;
    return `
    <header class="top"><h1>Bookings</h1><p>${nBooked} booked, ${nOpen} still to do</p></header>
    <nav class="pills" aria-label="Filter">${f('all', 'All')}${f('booked', 'Booked')}${f('open', 'Still to do')}</nav>
    ${state.filter !== 'open' ? `<section class="grp"><h2>Stays</h2>${Object.keys(trip.stays).map(k => stayHtml(k, true)).join('')}</section>` : ''}
    ${groups.map(g => {
      const list = all.filter(([, b]) => b.group === g && show(b));
      return list.length ? `<section class="grp"><h2>${esc(g)}</h2>${list.map(card).join('')}</section>` : '';
    }).join('')}`;
  }

  function viewEssentials() {
    const maps = store.get('maps', 'google');
    return `
    <header class="top"><h1>Essentials</h1><p>${esc(trip.meta.name || '')}</p></header>
    ${(trip.essentials || []).map(s => `<section class="grp"><h2>${esc(s.title)}</h2><div class="rows">
      ${s.rows.map(r => `<div class="row"><h3>${esc(r.label)}</h3>${r.text ? `<p>${esc(r.text)}</p>` : ''}
        ${(r.phone || r.map || r.link) ? `<div class="actions">${r.phone ? callBtn(r.phone, 'Call ' + prettyPhone(r.phone)) : ''}${r.map ? dirBtn(r.map, r.mode) : ''}${r.link ? linkBtn(r.link) : ''}</div>` : ''}</div>`).join('')}
    </div></section>`).join('')}
    <section class="grp"><h2>This app</h2><div class="rows">
      <div class="row"><h3>Directions open in</h3>
        <div class="seg" role="radiogroup" aria-label="Maps app">
          <button type="button" role="radio" aria-checked="${maps === 'google'}" data-maps="google">Google Maps</button>
          <button type="button" role="radio" aria-checked="${maps === 'apple'}" data-maps="apple">Apple Maps</button>
        </div></div>
      <div class="row"><h3>Itinerary last changed ${esc(fmt(trip.meta.updated, { day: 'numeric', month: 'long', year: 'numeric' }))}</h3>
        <p>The app saves a copy on this phone, so it works without a signal once it has been opened.</p>
        <div class="actions"><button type="button" class="btn" id="btn-update">Check for updates</button></div></div>
      <div class="row"><h3>Travelling</h3><p>${esc(trip.meta.travelers || '')}</p></div>
      <div class="row"><h3>Change the itinerary</h3><p>Edit the trip file and seal it again. Best done on a computer.</p>
        <div class="actions"><a class="btn" href="#edit">Edit trip data</a><button type="button" class="btn" id="btn-lock">Lock this phone</button></div></div>
    </div></section>`;
  }

  function viewEdit() {
    return `
    <header class="top"><h1>Edit trip data</h1><p><a href="#essentials">Back to Essentials</a></p></header>
    <section class="grp edit">
      <ol class="steps">
        <li>Change the text below, or download <code>trip.json</code>, edit it in any editor and load it back.</li>
        <li>Press Check, then download the sealed file.</li>
        <li>Upload <code>trip.enc.json</code> to the <code>italy</code> folder of the zarzarlabs repo on GitHub, replacing the old one. The site updates in about two minutes.</li>
      </ol>
      <p class="warn">The plain file holds every booking code. Keep it out of the repo.</p>
      <div class="actions">
        <button type="button" class="btn" id="ed-plain">Download trip.json</button>
        <label class="btn" for="ed-file">Load a trip.json</label><input id="ed-file" type="file" accept=".json,application/json" class="sr">
      </div>
      <label class="sr" for="ed-text">Trip data as JSON</label>
      <textarea id="ed-text" spellcheck="false" autocapitalize="none" autocorrect="off">${esc(JSON.stringify(cleanTrip(), null, 2))}</textarea>
      <div id="ed-out" class="ed-out" role="status"></div>
      <div class="actions">
        <button type="button" class="btn" id="ed-check">Check</button>
        <button type="button" class="btn btn-dir" id="ed-seal">Download sealed file</button>
      </div>
    </section>`;
  }

  function cleanTrip() {
    return JSON.parse(JSON.stringify(trip, (k, v) => (k.startsWith('_') ? undefined : v)));
  }
  function validate(t) {
    const errs = [];
    if (!t || typeof t !== 'object') return ['The file is not a JSON object.'];
    if (!Array.isArray(t.days) || !t.days.length) errs.push('"days" must be a non-empty list.');
    const stays = t.stays || {}, bookings = t.bookings || {}, seen = new Set();
    (t.days || []).forEach((d, n) => {
      const at = `Day ${n + 1} (${d.date || 'no date'})`;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date || '')) errs.push(`${at}: "date" must look like 2027-03-13.`);
      if (seen.has(d.date)) errs.push(`${at}: this date appears twice.`);
      seen.add(d.date);
      if (d.stay && !stays[d.stay]) errs.push(`${at}: stay "${d.stay}" is not in "stays".`);
      if (!Array.isArray(d.items)) errs.push(`${at}: "items" must be a list.`);
      (d.items || []).forEach((i, m) => {
        if (!i.title) errs.push(`${at}, item ${m + 1}: missing "title".`);
        if (i.booking && !bookings[i.booking]) errs.push(`${at}, "${i.title || 'item ' + (m + 1)}": booking "${i.booking}" is not in "bookings".`);
        if (i.stayRef && !stays[i.stayRef]) errs.push(`${at}, "${i.title}": stayRef "${i.stayRef}" is not in "stays".`);
      });
    });
    for (const [id, b] of Object.entries(bookings)) if (!STATUS[b.status]) errs.push(`Booking "${id}": status must be one of ${Object.keys(STATUS).join(', ')}.`);
    return errs;
  }
  function download(name, text) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    a.download = name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  function readEditor() {
    const out = $('#ed-out');
    let t;
    try { t = JSON.parse($('#ed-text').value); }
    catch (e) { out.className = 'ed-out bad'; out.textContent = 'This is not valid JSON: ' + e.message; return null; }
    const errs = validate(t);
    if (errs.length) { out.className = 'ed-out bad'; out.innerHTML = '<p>Fix these first:</p><ul>' + errs.slice(0, 12).map(e => `<li>${esc(e)}</li>`).join('') + '</ul>'; return null; }
    out.className = 'ed-out good';
    out.textContent = `Looks right: ${t.days.length} days, ${t.days.reduce((n, d) => n + d.items.length, 0)} stops, ${Object.keys(t.bookings || {}).length} bookings.`;
    return t;
  }

  // ---------- routing ----------
  function route() {
    const [name, arg] = (location.hash || '#days').slice(1).split('/');
    let tab = 'days', html, after;
    if (name === 'day' && trip.days.some(d => d.date === arg)) { state.day = arg; html = viewDays(); }
    else if (name === 'bookings') {
      tab = 'bookings';
      if (['all', 'booked', 'open'].includes(arg)) state.filter = arg;
      else if (arg) { state.filter = 'all'; after = () => { const el = document.getElementById(arg); if (el) el.scrollIntoView(); }; }
      html = viewBookings();
    }
    else if (name === 'essentials') { tab = 'essentials'; html = viewEssentials(); }
    else if (name === 'edit') { tab = 'essentials'; html = viewEdit(); }
    else html = viewDays();

    const keepScroll = route.last === tab + (tab === 'days' ? state.day : '') && !after;
    route.last = tab + (tab === 'days' ? state.day : '');
    const y = window.scrollY;
    $('#view').innerHTML = html;
    $$('.tabs a').forEach(a => a.toggleAttribute('aria-current', a.dataset.tab === tab));
    $('.tabs a[data-tab="days"]').setAttribute('href', '#day/' + state.day);
    window.scrollTo(0, keepScroll ? y : 0);
    const sel = $('.chip.sel');
    if (sel) { const s = sel.parentElement; s.scrollLeft = sel.offsetLeft - (s.clientWidth - sel.offsetWidth) / 2; }
    if (after) after();
  }

  function start() {
    done = store.get('done', {});
    prep();
    $('#lock').hidden = true; $('#app').hidden = false;
    route();
  }

  // ---------- events ----------
  window.addEventListener('hashchange', () => { if (trip) route(); });

  document.addEventListener('click', async e => {
    const copy = e.target.closest('[data-copy]');
    if (copy) {
      const v = copy.dataset.copy;
      try { await navigator.clipboard.writeText(v); toast('Copied ' + v); }
      catch { toast(v); }
      return;
    }
    const tick = e.target.closest('.tick');
    if (tick) {
      const li = tick.closest('.item'), id = li.dataset.id;
      if (done[id]) delete done[id]; else done[id] = 1;
      store.set('done', done);
      li.classList.toggle('done', !!done[id]);
      tick.setAttribute('aria-pressed', String(!!done[id]));
      const d = trip.days.find(x => x.date === state.day);
      const total = d.items.filter(i => !i.optional).length;
      $('#progress').textContent = total ? `${d.items.filter(i => !i.optional && done[i._id]).length} of ${total} done` : '';
      return;
    }
    const maps = e.target.closest('[data-maps]');
    if (maps) { store.set('maps', maps.dataset.maps); route(); return; }
    if (e.target.closest('#btn-update')) { checkForUpdate(false); return; }
    if (e.target.closest('#btn-lock')) { store.del('key'); aesKey = null; trip = null; location.hash = '#days'; showLock(''); return; }
    if (e.target.closest('#ed-plain')) { download('trip.json', JSON.stringify(cleanTrip(), null, 2) + '\n'); return; }
    if (e.target.closest('#ed-check')) { readEditor(); return; }
    if (e.target.closest('#ed-seal')) {
      const t = readEditor(); if (!t) return;
      t.meta = t.meta || {}; t.meta.updated = romeToday();
      download('trip.enc.json', await sealText(JSON.stringify(t)));
      toast('Sealed file downloaded');
    }
  });
  document.addEventListener('change', async e => {
    if (e.target.id === 'ed-file' && e.target.files[0]) {
      $('#ed-text').value = await e.target.files[0].text();
      readEditor();
    }
  });

  // swipe left or right on a day to move between days
  let sx = 0, sy = 0, st = 0, sok = false;
  document.addEventListener('touchstart', e => {
    sok = e.touches.length === 1 && !e.target.closest('.strip, textarea, .pills');
    sx = e.touches[0].clientX; sy = e.touches[0].clientY; st = Date.now();
  }, { passive: true });
  document.addEventListener('touchend', e => {
    if (!sok || !trip || !$('.timeline')) return;
    const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
    if (Math.abs(dx) < 80 || Math.abs(dy) > 45 || Date.now() - st > 600) return;
    const i = trip.days.findIndex(d => d.date === state.day) + (dx < 0 ? 1 : -1);
    if (trip.days[i]) location.hash = '#day/' + trip.days[i].date;
  }, { passive: true });

  // when the phone comes back to the app: refresh "up next" and look for a newer itinerary
  let lastCheck = Date.now();
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !trip) return;
    if ($('.timeline')) route();
    if (Date.now() - lastCheck > 10 * 60 * 1000) { lastCheck = Date.now(); checkForUpdate(true); }
  });

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  boot();
})();
