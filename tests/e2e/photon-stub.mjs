#!/usr/bin/env node
// A stand-in for the public Photon geocoder, for end-to-end runs. It answers address searches
// with answers recorded from the real server (photon-answers.json), so the tests don't depend on
// how fast photon.komoot.io is answering (it slows down under a test run's burst of lookups, and
// the site gives up after a few seconds). The app uses it when PHOTON_TEST_URL points here
// (server/photon-test-url.ts); playwright.config.ts starts both.
//
//   node tests/e2e/photon-stub.mjs            serve on PHOTON_STUB_PORT (default 3480)
//   node tests/e2e/photon-stub.mjs --record   fetch fresh answers for every recorded query
//
// A query matches the recorded query it is the start of, so the searches sent while a test is
// still typing get the same places; anything else finds nothing, as an unknown address would.
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';

const answersFile = new URL('./photon-answers.json', import.meta.url);
const port = Number(process.env.PHOTON_STUB_PORT ?? 3480);

/** The queries the tests type, recorded as the site sends them (lib/geo.ts photonSearchUrl). */
const QUERIES = [
  '1 Faneuil Hall Square Boston',
  'Faneuil Hall Boston',
  'Harvard Square Cambridge',
  'Quincy Center Quincy',
  '1300 Hancock Street Quincy',
  'Peterborough Street',
];
// The seeded kitchen, 88 Harbor Street (prisma seed), and lib/geo.ts's 40 km box around it.
const STORE = { lat: 42.3505, lng: -71.045 };
const SEARCH_RADIUS_KM = 40;

const normalise = (text) => text.toLowerCase().replace(/\s+/g, ' ').trim();
const empty = { type: 'FeatureCollection', features: [] };

if (process.argv.includes('--record')) {
  await record();
} else {
  serve();
}

function serve() {
  const answers = new Map(
    Object.entries(JSON.parse(readFileSync(answersFile, 'utf8'))).map(([query, answer]) => [
      normalise(query),
      answer,
    ]),
  );
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (request.method !== 'GET' || url.pathname !== '/api/') {
      response.writeHead(404).end();
      return;
    }
    const query = normalise(url.searchParams.get('q') ?? '');
    let answer = empty;
    if (query.length >= 3) {
      for (const [recorded, recordedAnswer] of answers) {
        if (recorded.startsWith(query)) {
          answer = recordedAnswer;
          break;
        }
      }
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(answer));
  });
  server.listen(port, '127.0.0.1', () => {
    process.stdout.write(
      `Photon stand-in on http://127.0.0.1:${port}/api/ (${answers.size} queries)\n`,
    );
  });
}

async function record() {
  const dLat = SEARCH_RADIUS_KM / 111.32;
  const dLng = SEARCH_RADIUS_KM / (111.32 * Math.cos((STORE.lat * Math.PI) / 180));
  const bbox = [STORE.lng - dLng, STORE.lat - dLat, STORE.lng + dLng, STORE.lat + dLat]
    .map((n) => n.toFixed(4))
    .join(',');
  const recorded = {};
  for (const query of QUERIES) {
    const url = new URL('https://photon.komoot.io/api/');
    url.searchParams.set('q', query);
    url.searchParams.set('lang', 'en');
    url.searchParams.set('limit', '15');
    url.searchParams.set('lat', STORE.lat.toFixed(5));
    url.searchParams.set('lon', STORE.lng.toFixed(5));
    url.searchParams.set('bbox', bbox);
    url.searchParams.append('layer', 'house');
    url.searchParams.append('layer', 'street');
    const response = await fetch(url, {
      headers: { accept: 'application/json', 'user-agent': 'foodz-address-search/1.0' },
    });
    if (!response.ok) throw new Error(`Photon answered ${response.status} for "${query}"`);
    recorded[query] = await response.json();
    process.stdout.write(`${query}: ${recorded[query].features.length} places\n`);
    // Photon's fair use is about one request a second.
    await new Promise((resolve) => setTimeout(resolve, 1100));
  }
  writeFileSync(answersFile, `${JSON.stringify(recorded, null, 2)}\n`);
}
