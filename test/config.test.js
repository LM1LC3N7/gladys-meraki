import { test } from 'node:test';
import assert from 'node:assert/strict';
import { macOf, normalizeConfig, parseMacs, parseNetworks, sameSession } from '../src/config.js';
import { KEY } from './helpers/fakeMeraki.js';

test('the key: required, letters, digits, _ and -, bounded; never echoed', () => {
  assert.equal(normalizeConfig({}).error, 'no-key');
  assert.equal(normalizeConfig({ api_key: `  ${KEY}  ` }).key, KEY);
  for (const bad of [
    'short',
    `${KEY.slice(0, 20)}\n${KEY.slice(20)}`,
    `${KEY} x`,
    'k'.repeat(129),
    `${KEY.slice(0, 30)}é`,
  ]) {
    const c = normalizeConfig({ api_key: bad });
    assert.ok(['bad-key'].includes(c.error), JSON.stringify(bad));
    assert.equal(c.key, '');
  }
});

test('region: one of the five, else global; organization id: id only', () => {
  assert.equal(
    normalizeConfig({ api_key: KEY, region: 'china' }).base,
    'https://api.meraki.cn/api/v1',
  );
  assert.equal(normalizeConfig({ api_key: KEY, region: 'toString' }).region, 'global');
  assert.equal(
    normalizeConfig({ api_key: KEY, organization_id: ' 549236 ' }).organizationId,
    '549236',
  );
  assert.equal(normalizeConfig({ api_key: KEY, organization_id: 549236 }).organizationId, '549236');
  assert.equal(
    normalizeConfig({ api_key: KEY, organization_id: 'My org' }).error,
    'bad-organization',
  );
  assert.equal(
    normalizeConfig({ api_key: KEY, organization_id: '../x' }).error,
    'bad-organization',
  );
});

test('networks: ids or names, 10 at most, no control character', () => {
  assert.deepEqual(parseNetworks('Home, N_1\nHome').networks, ['Home', 'N_1']);
  assert.equal(
    parseNetworks(Array.from({ length: 11 }, (_, i) => `n${i}`).join(',')).error,
    'too-many-networks',
  );
  assert.deepEqual(parseNetworks('ok, a\u0007b'), { networks: [], error: 'bad-network', at: 2 });
  assert.deepEqual(parseNetworks(undefined).networks, []);
});

test('MAC addresses: usual writings; group, zero, bad entry refused with its position', () => {
  for (const v of ['aa:bb:cc:dd:ee:f0', 'AA-BB-CC-DD-EE-F0', 'aabb.ccdd.eef0', 'aabbccddeef0']) {
    assert.equal(macOf(v), 'aabbccddeef0');
  }
  assert.equal(macOf('ff:ff:ff:ff:ff:ff'), undefined);
  assert.equal(macOf('01:00:5e:00:00:01'), undefined);
  assert.equal(macOf('00:00:00:00:00:00'), undefined);
  assert.equal(macOf('aa:bb-cc:dd:ee:f0'), undefined);
  assert.deepEqual(parseMacs('aa:bb:cc:dd:ee:f0, nope'), { macs: [], error: 'bad-mac', at: 2 });
  const many = Array.from(
    { length: 33 },
    (_, i) => `aa:bb:cc:dd:ee:${i.toString(16).padStart(2, '0')}`,
  );
  assert.equal(parseMacs(many.join(',')).error, 'too-many-macs');
  const c = normalizeConfig({ api_key: KEY, tracked_macs: 'aa:bb:cc:dd:ee:f0, x' });
  assert.equal(c.error, 'bad-mac');
  assert.equal(c.errorAt, 2);
});

test('numbers bounded; empty is the default (never 0); language', () => {
  const c = normalizeConfig({ api_key: KEY, poll_interval: '', away_delay: null });
  assert.equal(c.pollInterval, 120);
  assert.equal(c.awayDelay, 5);
  assert.equal(normalizeConfig({ api_key: KEY, poll_interval: 5 }).pollInterval, 60);
  assert.equal(normalizeConfig({ api_key: KEY, poll_interval: 1e9 }).pollInterval, 3600);
  assert.equal(normalizeConfig({ api_key: KEY, away_delay: 0 }).awayDelay, 0);
  assert.equal(normalizeConfig({ api_key: KEY, language: 'de' }).language, 'fr');
});

test('the session: key, region, organization; options do not change it', () => {
  const a = normalizeConfig({ api_key: KEY, tracked_macs: '' });
  assert.ok(sameSession(a, normalizeConfig({ api_key: KEY, tracked_macs: 'aa:bb:cc:dd:ee:f0' })));
  assert.ok(!sameSession(a, normalizeConfig({ api_key: KEY, region: 'india' })));
  assert.ok(!sameSession(a, normalizeConfig({ api_key: KEY, organization_id: '1' })));
});
