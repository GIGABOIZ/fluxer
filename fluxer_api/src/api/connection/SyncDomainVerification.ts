// SPDX-License-Identifier: AGPL-3.0-or-later

import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';

export const SYNC_DOMAIN_TXT_PREFIX = '_sync.';
export const SYNC_DOMAIN_TXT_VALUE_PREFIX = 'sync-verification=';
export const SYNC_DOMAIN_WELL_KNOWN_PATH = '/.well-known/sync-verification';

const MAX_WELL_KNOWN_BYTES = 4096;
const WELL_KNOWN_TIMEOUT_MS = 4500;
const DOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const DOMAIN_TLD_RE = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/;

export interface DomainVerificationResult {
	verified: boolean;
	method: 'dns_txt' | 'well_known' | null;
	reason:
		| 'verified_dns_txt'
		| 'verified_well_known'
		| 'invalid_domain'
		| 'invalid_token'
		| 'dns_txt_mismatch'
		| 'not_found'
		| 'ssrf_blocked'
		| 'network_error';
	detail: string;
}

export interface DomainVerificationDeps {
	resolveTxt?: (hostname: string) => Promise<Array<Array<string>>>;
	lookupAll?: (hostname: string) => Promise<Array<{address: string; family: number}>>;
	fetchFn?: typeof fetch;
}

export function normalizeDomainName(raw: string): string | null {
	let candidate = raw.trim().toLowerCase();
	if (!candidate) return null;
	candidate = candidate.replace(/^https?:\/\//, '');
	candidate = candidate.split('/')[0] ?? '';
	candidate = candidate.split('?')[0] ?? '';
	candidate = candidate.split('#')[0] ?? '';
	candidate = candidate.replace(/\.$/, '');
	if (!candidate || candidate.length > 253) return null;
	if (candidate.includes(':') || candidate.includes('@') || candidate.includes(' ')) return null;
	if (net.isIP(candidate) !== 0) return null;
	if (
		candidate === 'localhost' ||
		candidate.endsWith('.localhost') ||
		candidate.endsWith('.local') ||
		candidate.endsWith('.internal') ||
		candidate.endsWith('.invalid')
	) {
		return null;
	}
	const labels = candidate.split('.');
	if (labels.length < 2) return null;
	for (const label of labels) {
		if (!DOMAIN_LABEL_RE.test(label)) return null;
	}
	const tld = labels[labels.length - 1] ?? '';
	if (!DOMAIN_TLD_RE.test(tld)) return null;
	return candidate;
}

function isPrivateOrReservedIpv4(ip: string): boolean {
	const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
	if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
	const [a, b] = parts as [number, number, number, number];
	if (a === 0 || a === 10 || a === 127) return true;
	if (a === 169 && b === 254) return true;
	if (a === 172 && b >= 16 && b <= 31) return true;
	if (a === 192 && b === 168) return true;
	if (a === 100 && b >= 64 && b <= 127) return true;
	if (a === 192 && b === 0 && parts[2] === 2) return true;
	if (a === 198 && (b === 18 || b === 19)) return true;
	if (a === 198 && b === 51 && parts[2] === 100) return true;
	if (a === 203 && b === 0 && parts[2] === 113) return true;
	if (a >= 224) return true;
	return false;
}

export function isPrivateOrReservedIp(ip: string): boolean {
	const clean = ip.trim().toLowerCase();
	const family = net.isIP(clean);
	if (family === 4) return isPrivateOrReservedIpv4(clean);
	if (family !== 6) return true;
	if (clean === '::' || clean === '::1') return true;
	if (clean.startsWith('::ffff:')) {
		const mapped = clean.slice('::ffff:'.length);
		if (net.isIP(mapped) === 4) return isPrivateOrReservedIpv4(mapped);
	}
	if (/^f[cd]/i.test(clean)) return true; // fc00::/7 unique local
	if (/^fe[89ab]/i.test(clean)) return true; // fe80::/10 link-local
	if (clean.startsWith('ff')) return true; // multicast
	if (clean.startsWith('2001:db8:')) return true; // documentation
	return false;
}

export function timingSafeTokenEqual(expected: string, actual: string): boolean {
	const a = Buffer.from(expected, 'utf8');
	const b = Buffer.from(actual, 'utf8');
	if (a.length !== b.length || a.length === 0) return false;
	return crypto.timingSafeEqual(a, b);
}

async function readResponseTextBounded(response: Response, maxBytes: number): Promise<string | null> {
	if (!response.body) {
		const txt = await response.text();
		return txt.length <= maxBytes ? txt : null;
	}
	const reader = response.body.getReader();
	const chunks: Array<Uint8Array> = [];
	let total = 0;
	try {
		for (;;) {
			const {done, value} = await reader.read();
			if (done) break;
			if (!value) continue;
			total += value.byteLength;
			if (total > maxBytes) {
				await reader.cancel().catch(() => {});
				return null;
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	return Buffer.concat(chunks).toString('utf8');
}

export async function verifySyncDomainOwnership(params: {
	domain: string;
	token: string;
	deps?: DomainVerificationDeps;
}): Promise<DomainVerificationResult> {
	const normalized = normalizeDomainName(params.domain);
	if (!normalized) {
		return {
			verified: false,
			method: null,
			reason: 'invalid_domain',
			detail: 'Enter a valid public domain name (for example, example.com).',
		};
	}
	const expectedToken = params.token.trim();
	if (!expectedToken || expectedToken.length < 16 || expectedToken.length > 256 || /\s/.test(expectedToken)) {
		return {
			verified: false,
			method: null,
			reason: 'invalid_token',
			detail: 'Verification token is invalid or expired. Generate a new challenge and try again.',
		};
	}

	const resolveTxt = params.deps?.resolveTxt ?? ((host: string) => dns.resolveTxt(host));
	const lookupAll =
		params.deps?.lookupAll ?? ((host: string) => dns.lookup(host, {all: true, verbatim: true}));
	const fetchFn = params.deps?.fetchFn ?? fetch;

	const txtHost = `${SYNC_DOMAIN_TXT_PREFIX}${normalized}`;
	const expectedTxtValue = `${SYNC_DOMAIN_TXT_VALUE_PREFIX}${expectedToken}`;
	let sawTxtRecords = false;

	try {
		const records = await resolveTxt(txtHost);
		if (records.length > 0) {
			sawTxtRecords = true;
			for (const parts of records) {
				const value = parts.join('').trim();
				if (timingSafeTokenEqual(expectedTxtValue, value)) {
					return {
						verified: true,
						method: 'dns_txt',
						reason: 'verified_dns_txt',
						detail: `Verified via DNS TXT record at ${txtHost}.`,
					};
				}
			}
		}
	} catch {
		// Record missing or DNS timeout; fall through to HTTPS .well-known check
	}

	// SSRF-safe .well-known HTTPS check
	let addresses: Array<{address: string; family: number}> = [];
	try {
		addresses = await lookupAll(normalized);
	} catch {
		return {
			verified: false,
			method: null,
			reason: sawTxtRecords ? 'dns_txt_mismatch' : 'not_found',
			detail: sawTxtRecords
				? `Found TXT record(s) at ${txtHost}, but none matched "${expectedTxtValue}".`
				: `No matching DNS TXT record found at ${txtHost} and domain could not be resolved for .well-known verification.`,
		};
	}

	if (addresses.length === 0 || addresses.some((entry) => isPrivateOrReservedIp(entry.address))) {
		return {
			verified: false,
			method: null,
			reason: 'ssrf_blocked',
			detail: sawTxtRecords
				? `TXT record at ${txtHost} did not match, and .well-known fetch was skipped because the domain resolves to a non-public address.`
				: 'Domain resolves to a private or reserved IP address and cannot be fetched for .well-known verification.',
		};
	}

	const wellKnownUrl = `https://${normalized}${SYNC_DOMAIN_WELL_KNOWN_PATH}`;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), WELL_KNOWN_TIMEOUT_MS);
	try {
		const res = await fetchFn(wellKnownUrl, {
			method: 'GET',
			redirect: 'manual',
			signal: controller.signal,
			headers: {
				'User-Agent': 'SYNC-Domain-Verifier/1.0 (+https://app.synchat.cv)',
				Accept: 'text/plain, */*;q=0.1',
			},
		});
		if (res.status >= 200 && res.status < 300) {
			const rawBody = await readResponseTextBounded(res, MAX_WELL_KNOWN_BYTES);
			if (rawBody !== null) {
				const trimmed = rawBody.trim();
				if (timingSafeTokenEqual(expectedToken, trimmed) || timingSafeTokenEqual(expectedTxtValue, trimmed)) {
					return {
						verified: true,
						method: 'well_known',
						reason: 'verified_well_known',
						detail: `Verified via ${wellKnownUrl}.`,
					};
				}
			}
			return {
				verified: false,
				method: null,
				reason: 'dns_txt_mismatch',
				detail: `The token served at ${wellKnownUrl} did not match your verification token${sawTxtRecords ? ` (nor did ${txtHost})` : ''}.`,
			};
		}
		return {
			verified: false,
			method: null,
			reason: sawTxtRecords ? 'dns_txt_mismatch' : 'not_found',
			detail: sawTxtRecords
				? `TXT record(s) at ${txtHost} did not match, and ${wellKnownUrl} returned HTTP ${res.status}.`
				: `No matching TXT record at ${txtHost}, and ${wellKnownUrl} returned HTTP ${res.status}.`,
		};
	} catch {
		return {
			verified: false,
			method: null,
			reason: sawTxtRecords ? 'dns_txt_mismatch' : 'network_error',
			detail: sawTxtRecords
				? `TXT record(s) at ${txtHost} did not match, and ${wellKnownUrl} could not be reached.`
				: `Could not find a matching TXT record at ${txtHost} or reach ${wellKnownUrl}.`,
		};
	} finally {
		clearTimeout(timer);
	}
}
