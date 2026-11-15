import { getDomain } from 'tldts';
import { registrableDomain } from './verdict.js';

/**
 * What the server knows about a site apart from the page itself:
 *
 *  - Is it one of the most visited sites? (Tranco list, top 10 000 registrable domains.) A login page or a
 *    chain of redirects that ends on google.com or instagram.com is normal, so those are not warned about.
 *  - Is it a place where anyone can publish a page (Google Forms, Dropbox links, *.wordpress.com …)? Those
 *    never count as well known, however popular the company behind them.
 *  - How old is the domain? (RDAP, the registries' public lookup.) Phishing domains are usually days old.
 */
export interface SiteInfo {
  /** The final page is on a widely visited site that is not open to anyone's pages. */
  wellKnown(url: string): boolean;
  /** Days since the domain of this host was registered; null when the registry does not say. */
  ageDays(host: string): Promise<number | null>;
}

export const noSiteInfo: SiteInfo = { wellKnown: () => false, ageDays: async () => null };

/**
 * Sites where pages are made by their users, so a popular name says nothing about the page.
 * Entries are a host (matches it and its subdomains), optionally with a path prefix.
 * Hosting platforms on the Public Suffix List (github.io, vercel.app, …) need no entry: each
 * user site there already counts as its own domain.
 */
const OPEN_TO_ANYONE = [
  // Google
  'docs.google.com', 'forms.gle', 'sites.google.com', 'drive.google.com', 'script.google.com', 'sheets.google.com',
  'googleusercontent.com', 'googleapis.com', 'appspot.com', 'firebaseapp.com', 'web.app', 'translate.goog', 'blogspot.com',
  // Microsoft
  'forms.office.com', 'forms.microsoft.com', 'forms.cloud.microsoft', 'sway.office.com', 'sway.cloud.microsoft',
  'onedrive.live.com', '1drv.ms', 'sharepoint.com', 'azurewebsites.net', 'azureedge.net', 'blob.core.windows.net', 'windows.net',
  // File sharing and storage
  'dropbox.com/s/', 'dropbox.com/scl/', 'dropbox.com/sh/', 'dropboxusercontent.com', 'box.com/s/', 'app.box.com/s/',
  'wetransfer.com', 'we.tl', 'mega.nz', 'mediafire.com', 'amazonaws.com', 'cloudfront.net', 'r2.dev', 'b-cdn.net',
  'ipfs.io', 'dweb.link', 'cloudflare-ipfs.com', 'raw.githubusercontent.com', 'githubusercontent.com', 'gitlab.io',
  // Site builders, forms and pastes
  'wordpress.com', 'wixsite.com', 'wix.com', 'weebly.com', 'webflow.io', 'carrd.co', 'notion.site', 'canva.site', 'my.canva.site',
  'square.site', 'godaddysites.com', 'mystrikingly.com', 'jimdosite.com', 'framer.website', 'framer.app', 'gitbook.io',
  'typeform.com', 'jotform.com', 'surveymonkey.com', 'formstack.com', 'wufoo.com', 'tally.so', 'paperform.co', 'glitch.me',
  'replit.dev', 'repl.co', 'pastebin.com', 'telegra.ph', 'medium.com', 'substack.com', '000webhostapp.com', 'weeblysite.com',
  // Tunnels and dynamic DNS
  'ngrok.io', 'ngrok-free.app', 'ngrok.app', 'trycloudflare.com', 'workers.dev', 'pages.dev', 'duckdns.org', 'ddns.net',
  'no-ip.com', 'hopto.org', 'zapto.org', 'serveo.net', 'loca.lt',
].map((entry) => {
  const slash = entry.indexOf('/');
  return slash < 0 ? { host: entry, path: '' } : { host: entry.slice(0, slash), path: entry.slice(slash) };
});

export function openToAnyone(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  return OPEN_TO_ANYONE.some((e) => (host === e.host || host.endsWith(`.${e.host}`)) && u.pathname.startsWith(e.path));
}

const TOP_N = 10_000;
const TRANCO_ID_URL = 'https://tranco-list.eu/top-1m-id';
const trancoListUrl = (id: string) => `https://tranco-list.eu/download/${encodeURIComponent(id)}/${TOP_N}`;
const LIST_REFRESH_MS = 24 * 60 * 60 * 1000;
const LIST_RETRY_MS = 10 * 60 * 1000;

/** The Tranco top sites, downloaded at start and once a day, held in memory. */
export function popularSites(log: (msg: string) => void = () => {}): { has(domain: string): boolean; stop(): void } {
  let domains: Set<string> | null = null;
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  const schedule = (ms: number) => {
    if (stopped) return;
    timer = setTimeout(() => void load(), ms);
    timer.unref();
  };
  const load = async () => {
    try {
      const idRes = await fetch(TRANCO_ID_URL, { signal: AbortSignal.timeout(30_000) });
      if (!idRes.ok) throw new Error(`list id: HTTP ${idRes.status}`);
      const id = (await idRes.text()).trim();
      if (!/^[A-Z0-9]{3,12}$/i.test(id)) throw new Error('list id: unexpected answer');
      const res = await fetch(trancoListUrl(id), { signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(`list: HTTP ${res.status}`);
      const next = new Set<string>();
      for (const line of (await res.text()).split('\n')) {
        const domain = line.split(',')[1]?.trim().toLowerCase();
        if (domain) next.add(domain);
      }
      // A truncated download must not replace a good list.
      if (next.size < TOP_N / 2) throw new Error(`only ${next.size} entries`);
      domains = next;
      log(`Tranco: loaded ${next.size} sites (list ${id})`);
      schedule(LIST_REFRESH_MS);
    } catch (e) {
      log(`Tranco: refresh failed (${(e as Error).message})`);
      schedule(domains ? LIST_REFRESH_MS : LIST_RETRY_MS);
    }
  };
  void load();
  return {
    has: (domain) => domains?.has(domain.toLowerCase()) ?? false,
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

const RDAP_BOOTSTRAP = 'https://data.iana.org/rdap/dns.json';
const BOOTSTRAP_MS = 24 * 60 * 60 * 1000;
const RDAP_TIMEOUT_MS = 2500;
const KNOWN_DATE_MS = 7 * 24 * 60 * 60 * 1000;
const NO_DATE_MS = 6 * 60 * 60 * 1000;
const FAILED_MS = 10 * 60 * 1000;
const AGE_CACHE_MAX = 20_000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Registration dates from RDAP. Top-level domains without RDAP (such as .be) answer null. */
export function rdapAges(fetcher: typeof fetch = fetch): (host: string) => Promise<number | null> {
  let bootstrap: { servers: Map<string, string>; expires: number } | null = null;
  let loading: Promise<Map<string, string>> | null = null;
  const cache = new Map<string, { registered: number | null; expires: number }>();

  const servers = async (): Promise<Map<string, string>> => {
    if (bootstrap && bootstrap.expires > Date.now()) return bootstrap.servers;
    loading ??= (async () => {
      try {
        const res = await fetcher(RDAP_BOOTSTRAP, { signal: AbortSignal.timeout(10_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as { services?: [string[], string[]][] };
        const map = new Map<string, string>();
        for (const [tlds, urls] of body.services ?? []) {
          const url = urls.find((u) => u.startsWith('https://')) ?? urls[0];
          if (url) for (const tld of tlds) map.set(tld.toLowerCase(), url.endsWith('/') ? url : `${url}/`);
        }
        bootstrap = { servers: map, expires: Date.now() + BOOTSTRAP_MS };
        return map;
      } finally {
        loading = null;
      }
    })();
    return loading;
  };

  return async (host) => {
    // The domain as the registry knows it: the ICANN part only (x.github.io → github.io).
    const domain = getDomain(host, { allowPrivateDomains: false });
    if (!domain) return null;
    const now = Date.now();
    const hit = cache.get(domain);
    if (hit && hit.expires > now) return hit.registered === null ? null : Math.floor((now - hit.registered) / DAY_MS);
    let registered: number | null = null;
    let keepFor = NO_DATE_MS;
    try {
      const base = (await servers()).get(domain.slice(domain.lastIndexOf('.') + 1));
      if (base) {
        const res = await fetcher(`${base}domain/${encodeURIComponent(domain)}`, {
          headers: { accept: 'application/rdap+json, application/json' },
          signal: AbortSignal.timeout(RDAP_TIMEOUT_MS),
        });
        if (res.ok) {
          const body = (await res.json()) as { events?: { eventAction?: string; eventDate?: string }[] };
          const date = body.events?.find((ev) => ev.eventAction === 'registration')?.eventDate;
          const t = date ? Date.parse(date) : NaN;
          if (Number.isFinite(t) && t <= now) {
            registered = t;
            keepFor = KNOWN_DATE_MS;
          }
        } else if (res.status >= 500 || res.status === 429) {
          keepFor = FAILED_MS;
        }
      }
    } catch {
      keepFor = FAILED_MS;
    }
    if (cache.size >= AGE_CACHE_MAX) cache.clear();
    cache.set(domain, { registered, expires: now + keepFor });
    return registered === null ? null : Math.floor((now - registered) / DAY_MS);
  };
}

/** The production set: Tranco for popularity, RDAP for age. */
export function siteInfo(log?: (msg: string) => void): SiteInfo {
  const popular = popularSites(log);
  const age = rdapAges();
  return {
    wellKnown: (url) => {
      try {
        const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
        return popular.has(registrableDomain(host)) && !openToAnyone(url);
      } catch {
        return false;
      }
    },
    ageDays: (host) => age(host).catch(() => null),
  };
}
