import { isIP } from 'node:net';
import { getDomain } from 'tldts';
import { english, type Params } from './i18n.js';

export type Level = 'ok' | 'caution' | 'danger';
export interface Reason {
  code: string;
  /** English; put into the asker's language from code and params when the answer is sent. */
  message: string;
  params?: Params;
}

const reason = (code: string, params?: Params): Reason => ({ code, message: english(`reason.${code}`, params), ...(params ? { params } : {}) });
export interface Verdict {
  level: Level;
  reasons: Reason[];
}

export interface Evidence {
  requestedUrl: string;
  finalUrl: string;
  /** Number of redirects followed (hops minus the starting URL). */
  redirects: number;
  hopUrls: string[];
  download: boolean;
  asksPassword: boolean;
  asksPayment: boolean;
  /** Blocklist providers that list a host in the chain. */
  flaggedBy?: string[];
  /** Scheme of the app the chain hands over to, if any. */
  appScheme?: string | null;
  /** The final page is on a widely visited site where not just anyone can publish (see sites.ts). */
  wellKnown?: boolean;
  /** Days since the final domain was registered; null or absent when unknown. */
  domainAgeDays?: number | null;
}

/** A domain younger than this is a warning sign by itself, and a danger sign with a login or payment form. */
export const NEW_DOMAIN_DAYS = 30;
/** Redirects through this many sites are worth a word, unless the link ends on a well-known site. */
export const MANY_REDIRECTS = 5;

const bareHost = (u: URL) => u.hostname.replace(/^\[|\]$/g, '');

/** Registrable domain (eTLD+1); for IP addresses and unknown suffixes, the host itself. */
export function registrableDomain(host: string): string {
  if (isIP(host)) return host;
  return getDomain(host, { allowPrivateDomains: true }) ?? host;
}

/**
 * The verdict judges where the link ends, not the way there: short links, tracking redirects and
 * login pages are normal on well-known sites. Warnings are for what scams actually look like.
 */
export function judge(e: Evidence): Verdict {
  const danger: Reason[] = [];
  const caution: Reason[] = [];
  const final = new URL(e.finalUrl);
  const finalHost = bareHost(final);

  if (e.flaggedBy?.length) {
    danger.push(reason('known_malicious', { providers: e.flaggedBy }));
  }
  if (e.download) danger.push(reason('download'));
  if (final.protocol !== 'https:') danger.push(reason('not_https'));
  if (isIP(finalHost)) danger.push(reason('ip_address'));
  if (finalHost.split('.').some((l) => l.startsWith('xn--'))) {
    danger.push(reason('lookalike_domain'));
  }
  const hasCreds = [e.requestedUrl, ...e.hopUrls].some((raw) => {
    try {
      const u = new URL(raw);
      return u.username !== '' || u.password !== '';
    } catch {
      return false;
    }
  });
  if (hasCreds) danger.push(reason('embedded_credentials'));

  const known = !!e.wellKnown && danger.length === 0;
  const asksSomething = e.asksPassword || e.asksPayment;

  if (!known && e.domainAgeDays != null && e.domainAgeDays < NEW_DOMAIN_DAYS) {
    (asksSomething ? danger : caution).push(reason('new_domain', { count: Math.max(0, e.domainAgeDays) }));
  }
  if (e.appScheme) caution.push(reason('opens_app', { scheme: e.appScheme }));
  if (!known) {
    if (e.asksPayment) caution.push(reason('asks_for_payment'));
    if (e.asksPassword) caution.push(reason('asks_for_password'));
    if (e.redirects >= MANY_REDIRECTS) caution.push(reason('many_redirects', { count: e.redirects }));
  }

  return { level: danger.length ? 'danger' : caution.length ? 'caution' : 'ok', reasons: [...danger, ...caution] };
}
