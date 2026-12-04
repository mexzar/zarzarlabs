#!/usr/bin/env node
// Seal or open the trip data for the itinerary app. No dependencies.
//
//   node italy/tools/seal.mjs open                 -> writes ./trip.json (plain, git-ignored)
//   node italy/tools/seal.mjs seal                 -> reads ./trip.json, writes italy/trip.enc.json
//   node italy/tools/seal.mjs seal my.json out.json
//
// The passphrase is read from TRIP_PASSPHRASE, or asked for at the prompt.
// It is never written to disk. Re-sealing keeps the same salt, so phones that
// are already unlocked stay unlocked; pass --new-passphrase to change it
// (every phone then has to unlock again).

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { pbkdf2Sync, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import readline from 'node:readline';

const here = dirname(fileURLToPath(import.meta.url));
const SEALED = resolve(here, '..', 'trip.enc.json');
const ITER = 600000;

const args = process.argv.slice(2);
const flags = new Set(args.filter(a => a.startsWith('--')));
const [cmd, a1, a2] = args.filter(a => !a.startsWith('--'));

function askHidden(question) {
  return new Promise(res => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const write = rl._writeToOutput.bind(rl);
    rl._writeToOutput = s => { if (s.includes(question)) write(s); };
    rl.question(question, v => { rl.close(); process.stdout.write('\n'); res(v); });
  });
}

async function passphrase() {
  const p = process.env.TRIP_PASSPHRASE ?? await askHidden('Passphrase: ');
  // Accents are ignored (same rule as the app), so í and i are the same key.
  const clean = p.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  if (!clean) throw new Error('Empty passphrase.');
  return clean;
}

const key = (pass, salt, iter) => pbkdf2Sync(pass, salt, iter, 32, 'sha256');

export function validate(t) {
  const errs = [];
  if (!t || typeof t !== 'object') return ['The file is not a JSON object.'];
  if (!Array.isArray(t.days) || !t.days.length) errs.push('"days" must be a non-empty list.');
  const stays = t.stays || {}, bookings = t.bookings || {};
  const seen = new Set();
  (t.days || []).forEach((d, n) => {
    const at = `days[${n}] (${d.date || 'no date'})`;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date || '')) errs.push(`${at}: "date" must look like 2027-03-13.`);
    if (seen.has(d.date)) errs.push(`${at}: this date appears twice.`);
    seen.add(d.date);
    if (d.stay && !stays[d.stay]) errs.push(`${at}: stay "${d.stay}" is not in "stays".`);
    if (!Array.isArray(d.items)) errs.push(`${at}: "items" must be a list.`);
    (d.items || []).forEach((i, m) => {
      if (!i.title) errs.push(`${at} item ${m + 1}: missing "title".`);
      if (i.booking && !bookings[i.booking]) errs.push(`${at} "${i.title}": booking "${i.booking}" is not in "bookings".`);
      if (i.stayRef && !stays[i.stayRef]) errs.push(`${at} "${i.title}": stayRef "${i.stayRef}" is not in "stays".`);
    });
  });
  const ok = new Set(['booked', 'requested', 'tobook', 'undecided', 'walkup']);
  for (const [id, b] of Object.entries(bookings)) {
    if (!ok.has(b.status)) errs.push(`bookings.${id}: status must be one of ${[...ok].join(', ')}.`);
  }
  return errs;
}

async function seal() {
  const src = resolve(a1 || 'trip.json');
  const out = resolve(a2 || SEALED);
  const text = readFileSync(src, 'utf8');
  const errs = validate(JSON.parse(text));
  if (errs.length) { console.error('Not sealed. Fix these first:\n- ' + errs.join('\n- ')); process.exit(1); }
  const pass = await passphrase();
  let salt = randomBytes(16);
  if (existsSync(out) && !flags.has('--new-passphrase')) {
    const prev = JSON.parse(readFileSync(out, 'utf8'));
    try { decrypt(prev, pass); } catch {
      console.error('That passphrase does not open the current sealed file. Use --new-passphrase if you mean to change it.');
      process.exit(1);
    }
    salt = Buffer.from(prev.salt, 'base64');
  }
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(pass, salt, ITER), iv);
  const data = Buffer.concat([c.update(JSON.stringify(JSON.parse(text)), 'utf8'), c.final(), c.getAuthTag()]);
  writeFileSync(out, JSON.stringify({
    v: 1, kdf: 'PBKDF2-SHA256', iter: ITER,
    salt: salt.toString('base64'), iv: iv.toString('base64'), data: data.toString('base64'),
  }) + '\n');
  console.log(`Sealed ${src} -> ${out}`);
}

function decrypt(box, pass) {
  const raw = Buffer.from(box.data, 'base64');
  const d = createDecipheriv('aes-256-gcm', key(pass, Buffer.from(box.salt, 'base64'), box.iter), Buffer.from(box.iv, 'base64'));
  d.setAuthTag(raw.subarray(raw.length - 16));
  return Buffer.concat([d.update(raw.subarray(0, raw.length - 16)), d.final()]).toString('utf8');
}

async function open() {
  const src = resolve(a1 || SEALED);
  const out = resolve(a2 || 'trip.json');
  let text;
  try { text = decrypt(JSON.parse(readFileSync(src, 'utf8')), await passphrase()); }
  catch { console.error('Wrong passphrase, or the file is damaged.'); process.exit(1); }
  writeFileSync(out, JSON.stringify(JSON.parse(text), null, 2) + '\n');
  console.log(`Opened ${src} -> ${out}\nThis file is plain text. Do not commit it.`);
}

if (cmd === 'seal') await seal();
else if (cmd === 'open') await open();
else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log('Usage:\n  node italy/tools/seal.mjs open [sealed.json] [trip.json]\n  node italy/tools/seal.mjs seal [trip.json] [sealed.json] [--new-passphrase]');
}
