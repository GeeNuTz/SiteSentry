// Pure engine behaviour, no network. Run with `node --test test/`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSites, dueSites } from '../lib/sites.mjs';

test('a corrupt sites.json is backed up and throws instead of being wiped', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ss-'));
  const file = join(dir, 'sites.json');
  writeFileSync(file, '{ "sites": [ { "id": "a"');
  assert.throws(() => loadSites(file), /unreadable/);
  assert.ok(readdirSync(dir).some((f) => f.includes('.corrupt-')), 'the damaged file must be kept');
  rmSync(dir, { recursive: true, force: true });
});

test('an absent file is not an error', () => {
  assert.deepEqual(loadSites('/tmp/definitely-not-there-sites.json'), { sites: [] });
});

test('a cooled-down host is never returned as due', async (t) => {
  const sites = await import('../lib/sites.mjs');
  sites.coolDown('cool.test', 30);
  const data = { sites: [
    { id: 'cool', url: 'https://cool.test/x', intervalMinutes: 1, lastChecked: 0 },
    { id: 'warm', url: 'https://warm.test/y', intervalMinutes: 1, lastChecked: 0 },
  ] };
  assert.deepEqual(dueSites(data).map((s) => s.id), ['warm']);
});
