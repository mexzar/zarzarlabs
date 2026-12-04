# Itinerary

A phone-first trip companion: one screen per day, one tap to directions, booking codes that copy on tap, and a tick for each stop. It keeps a copy on the phone, so it opens without a signal.

No build step. Plain HTML, CSS and JavaScript, deployed with the rest of the site to `/italy/`.

## The data is sealed

This repo and the site are public, so the itinerary is stored encrypted in `trip.enc.json` (AES-256-GCM, key derived from the family passphrase with PBKDF2-SHA256, 600,000 rounds). Each phone enters the passphrase once. Capitals matter; accents do not.

The plain file, `trip.json`, holds every booking code. It is git-ignored. Never commit it, and never put the passphrase in the repo.

## Changing the itinerary

On a computer, from the repo root:

```
node italy/tools/seal.mjs open     # asks for the passphrase, writes ./trip.json
# edit trip.json
node italy/tools/seal.mjs seal     # checks it, writes italy/trip.enc.json
git add italy/trip.enc.json && git commit -m "Update itinerary" && git push
```

Without a computer set up: open the app, go to Essentials, then Edit trip data. Change the text, press Check, download the sealed file and upload it over `italy/trip.enc.json` on GitHub.

Phones pick up the new file the next time the app is opened with a connection. To change the passphrase, seal with `--new-passphrase`; every phone then unlocks again.

## The shape of trip.json

- `meta`: name, `updated` date, time zone, who is travelling.
- `stays`: one entry per place you sleep (address, map search text, check-in, confirmation code, host phone, notes).
- `bookings`: one entry per reservation. `status` is `booked`, `requested`, `tobook`, `undecided` or `walkup`. Put the code in `code`; say where the tickets are in `tickets`.
- `days`: one entry per date, each with `items`. An item has `time`, `title`, `kind` (`pray`, `see`, `go`, `eat`, `rest`, `do`), `desc`, and optionally `who`, `map` (what to search for in the maps app), `mode` (`walk`, `drive`, `transit`), `booking` (an id from `bookings`), `stayRef` (an id from `stays`) and `optional`. `leg` is the small travel line shown above a stop, how you get there from the one before: `mode`, `dist`, `time`, and optionally `from`.
- `essentials`: sections of rows with `label`, `text`, and optional `phone`, `map`, `link`.

`season` on a day sets the header colour: `lent`, `red`, `white` or `easter`.
