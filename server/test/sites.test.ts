import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openToAnyone, rdapAges } from '../src/sites.ts';

test('places where anyone can publish are recognised', () => {
  for (const u of [
    'https://docs.google.com/forms/d/e/1FAIp/viewform',
    'https://forms.gle/abc',
    'https://sites.google.com/view/x',
    'https://www.dropbox.com/scl/fi/abc/file.pdf',
    'https://contoso.sharepoint.com/:b:/g/x',
    'https://someone.wordpress.com/',
    'https://bucket.s3.amazonaws.com/index.html',
    'https://example-com.translate.goog/',
  ]) assert.ok(openToAnyone(u), u);
  for (const u of ['https://www.google.com/maps/place/x', 'https://accounts.google.com/signin', 'https://www.dropbox.com/login', 'https://www.instagram.com/x/'])
    assert.ok(!openToAnyone(u), u);
});

const bootstrap = { services: [[['com'], ['https://rdap.example/']]] };
const fakeFetch = (registered: string | null, calls: string[]) =>
  (async (url: string | URL) => {
    const u = String(url);
    calls.push(u);
    if (u.includes('iana')) return new Response(JSON.stringify(bootstrap));
    if (!registered) return new Response('{}', { status: 404 });
    return new Response(JSON.stringify({ events: [{ eventAction: 'registration', eventDate: registered }] }));
  }) as typeof fetch;

test('domain age from RDAP, asked once per domain', async () => {
  const calls: string[] = [];
  const age = rdapAges(fakeFetch(new Date(Date.now() - 6.5 * 86400_000).toISOString(), calls));
  assert.equal(await age('login.fresh-site.com'), 6);
  assert.equal(await age('www.fresh-site.com'), 6);
  assert.deepEqual(calls, ['https://data.iana.org/rdap/dns.json', 'https://rdap.example/domain/fresh-site.com']);
});

test('no registry, no answer', async () => {
  const calls: string[] = [];
  const age = rdapAges(fakeFetch(null, calls));
  assert.equal(await age('example.be'), null); // no RDAP server for .be
  assert.equal(await age('example.com'), null); // registry does not know it
  assert.equal(calls.filter((c) => c.includes('rdap.example')).length, 1);
});
