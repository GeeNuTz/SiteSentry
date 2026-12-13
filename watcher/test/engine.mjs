// The engine must stand alone: no bot store, no Telegram, no globals.
import assert from 'node:assert';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as Sites from '../lib/sites.mjs';

const file = join(mkdtempSync(join(tmpdir(), 'sentry-')), 'sites.json');
const data = { sites: [] };
Sites.addSite(data, { url: 'https://example.com/shop', name: 'Example', intervalMinutes: 300, facet: 'Top Shelf' });
assert.equal(data.sites.length, 1);
assert.equal(data.sites[0].facet, 'Top Shelf', 'facet is stored on the site');

Sites.saveSites(file, data);
const back = Sites.loadSites(file);
assert.equal(back.sites[0].name, 'Example', 'round-trips through disk');

const due = Sites.dueSites(back, Date.now() + 301 * 60000);
assert.equal(due.length, 1, 'due after its interval');

// a failed check must retry sooner than the full interval
back.sites[0].retryAt = Date.now() - 1;
assert.equal(Sites.dueSites(back).length, 1, 'retryAt makes it due immediately');

assert.equal(typeof Sites.discoverCollections, 'function');
assert.equal(typeof Sites.changeMessage, 'function');
console.log('engine: 7 assertions passed');
