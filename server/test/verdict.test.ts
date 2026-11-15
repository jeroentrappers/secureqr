import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judge, registrableDomain, type Evidence } from '../src/verdict.ts';

const base: Evidence = {
  requestedUrl: 'https://www.example.com/a',
  finalUrl: 'https://shop.example.com/b',
  redirects: 1,
  hopUrls: ['https://www.example.com/a', 'https://shop.example.com/b'],
  download: false,
  asksPassword: false,
  asksPayment: false,
};
const codes = (e: Partial<Evidence>) => judge({ ...base, ...e }).reasons.map((r) => r.code);

test('same registrable domain over https is ok', () => {
  assert.deepEqual(judge(base), { level: 'ok', reasons: [] });
});

test('caution signals on a little-known site', () => {
  assert.deepEqual(codes({ redirects: 5 }), ['many_redirects']);
  assert.deepEqual(codes({ redirects: 4 }), []);
  assert.deepEqual(codes({ asksPassword: true, asksPayment: true }), ['asks_for_payment', 'asks_for_password']);
  assert.equal(judge({ ...base, redirects: 5 }).level, 'caution');
});

test('a short link that ends somewhere else is not a warning by itself', () => {
  assert.deepEqual(judge({ ...base, requestedUrl: 'https://bit.ly/x', finalUrl: 'https://other.org/' }), { level: 'ok', reasons: [] });
});

test('login, payment and redirects on a well-known site are normal', () => {
  const maps = {
    requestedUrl: 'https://g.page/r/abc/review',
    finalUrl: 'https://accounts.google.com/v3/signin',
    redirects: 6,
    asksPassword: true,
    asksPayment: true,
    wellKnown: true,
  };
  assert.deepEqual(judge({ ...base, ...maps }), { level: 'ok', reasons: [] });
  // Danger signs still count, and then the site is not given the benefit of the doubt.
  const v = judge({ ...base, ...maps, flaggedBy: ['Quad9'] });
  assert.equal(v.level, 'danger');
  assert.deepEqual(v.reasons.map((r) => r.code), ['known_malicious', 'asks_for_payment', 'asks_for_password', 'many_redirects']);
});

test('a young domain is a warning, and a danger sign with a form', () => {
  assert.deepEqual(judge({ ...base, domainAgeDays: 6 }).level, 'caution');
  assert.equal(judge({ ...base, domainAgeDays: 6 }).reasons[0]!.message, 'The site was registered 6 days ago');
  assert.equal(judge({ ...base, domainAgeDays: 0 }).reasons[0]!.message, 'The site was registered today');
  const v = judge({ ...base, domainAgeDays: 2, asksPassword: true });
  assert.equal(v.level, 'danger');
  assert.deepEqual(v.reasons.map((r) => r.code), ['new_domain', 'asks_for_password']);
  assert.deepEqual(codes({ domainAgeDays: 30 }), []);
  assert.deepEqual(codes({ domainAgeDays: null }), []);
  assert.deepEqual(codes({ domainAgeDays: 3, wellKnown: true }), []);
});

test('danger signals come first', () => {
  const v = judge({ ...base, finalUrl: 'http://192.0.2.7/x', download: true, flaggedBy: ['Quad9', 'Cloudflare'] });
  assert.equal(v.level, 'danger');
  assert.deepEqual(v.reasons.map((r) => r.code), ['known_malicious', 'download', 'not_https', 'ip_address']);
  assert.equal(v.reasons[0]!.message, 'Listed as malicious by Quad9 and Cloudflare');
});

test('three blocklists read naturally', () => {
  assert.equal(judge({ ...base, flaggedBy: ['Quad9', 'DNS4EU', 'Phishing.Database'] }).reasons[0]!.message, 'Listed as malicious by Quad9, DNS4EU, and Phishing.Database');
});

test('punycode and embedded credentials', () => {
  assert.deepEqual(codes({ requestedUrl: 'https://xn--pypal-4ve.com/', finalUrl: 'https://xn--pypal-4ve.com/' }), ['lookalike_domain']);
  assert.deepEqual(codes({ requestedUrl: 'https://paypal.com@example.com/a' }), ['embedded_credentials']);
});

test('registrable domain', () => {
  assert.equal(registrableDomain('a.b.example.co.uk'), 'example.co.uk');
  assert.equal(registrableDomain('192.0.2.1'), '192.0.2.1');
  assert.equal(registrableDomain('localhost'), 'localhost');
});
