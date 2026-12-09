'use strict';

/**
 * Shore groups — the unit a bottle is aimed at.
 *
 * A bottle is never aimed at a person. It is aimed at a SHORE: a country, and
 * a city when we know one. Everyone on that shore is a candidate reader, which
 * is what lets the bottle rotate silently between people without the voyage
 * ever appearing to move.
 *
 * Keys are normalized (lower-case, accents stripped, punctuation-free) so
 * "Gdańsk", "gdansk" and "GDAŃSK" are one shore.
 */

/** Lower-cased, accent-stripped, punctuation-free comparison key. */
function norm(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9 ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A user's shore group. City when known, else country-only. */
function shoreOf(u) {
  if (!u) return '';
  const country = norm(u.country);
  const city = norm(u.city);
  if (!country && !city) return '';
  return city ? country + '/' + city : country;
}

/** The shore key for a destination (used when a voyage is created). */
function shoreKey(country, city) {
  const c = norm(country);
  const k = norm(city);
  if (!c && !k) return '';
  return k ? c + '/' + k : c;
}

/** Does this user belong to the shore a message is aimed at? */
function sameShore(msg, u) {
  const target = (msg && msg.drift && msg.drift.shore) || '';
  if (!target) return false;
  return shoreOf(u) === target;
}

/** The country of the shore a message is aimed at. */
function countryOf(msg) {
  return norm(msg && msg.drift && msg.drift.toCountry);
}

/** Country-only match — the fallback when a city-shore has no members left. */
function sameCountry(msg, u) {
  const c = countryOf(msg);
  if (!c) return false;
  return norm(u && u.country) === c;
}

module.exports = { norm, shoreOf, shoreKey, sameShore, sameCountry, countryOf };
