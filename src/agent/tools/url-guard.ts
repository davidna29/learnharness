/**
 * SSRF guard for agent-side fetches (web_fetch, web_fetch_pdf).
 *
 * The agent can be steered by page content, so a fetched URL is NOT trusted
 * input: without this guard a prompt-injected page could make the researcher
 * read the app's own API (`http://127.0.0.1:3100/...`), other devices on the
 * user's LAN, or a cloud metadata endpoint (`169.254.169.254`).
 *
 * Rules: only http(s); loopback, private, link-local, CGNAT, unique-local,
 * multicast and reserved ranges are refused; mDNS `.local` and `localhost`
 * names are refused before resolution; redirects are followed MANUALLY and
 * every hop is re-validated (fetch's automatic redirect would bypass this).
 *
 * Residual risk, stated honestly: the hostname is resolved first and fetched
 * after, so a DNS rebinding attacker could answer differently the second
 * time (TOCTOU). Closing that fully requires pinning the resolved address in
 * the transport (custom undici dispatcher). Not claimed to be closed here.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export type ResolveHostname = (hostname: string) => Promise<string[]>;

const MAX_REDIRECTS = 5;

/** Parse dotted-quad IPv4 → unsigned 32-bit value. */
function ipv4Value(address: string): number | null {
	const parts = address.split(".");
	if (parts.length !== 4) return null;
	let value = 0;
	for (const part of parts) {
		if (!/^\d{1,3}$/.test(part)) return null;
		const n = Number(part);
		if (n > 255) return null;
		value = ((value << 8) | n) >>> 0;
	}
	return value;
}

const BLOCKED_V4: ReadonlyArray<readonly [string, number]> = [
	["0.0.0.0", 8],
	["10.0.0.0", 8],
	["100.64.0.0", 10],
	["127.0.0.0", 8],
	["169.254.0.0", 16],
	["172.16.0.0", 12],
	["192.0.0.0", 24],
	["192.168.0.0", 16],
	["198.18.0.0", 15],
	["224.0.0.0", 4],
	["240.0.0.0", 4],
];

function ipv4InBlock(value: number, base: string, prefix: number): boolean {
	const baseValue = ipv4Value(base);
	if (baseValue === null) return false;
	const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
	return (value & mask) >>> 0 === (baseValue & mask) >>> 0;
}

/** Expand an IPv6 literal into eight 16-bit groups (handles `::` and an
 *  embedded dotted-quad tail). Returns null when the text is not IPv6. */
function expandIpv6(address: string): number[] | null {
	let text = address;
	const zone = text.indexOf("%");
	if (zone >= 0) text = text.slice(0, zone);
	let tail: number[] = [];
	const embedded = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(text);
	if (embedded) {
		const v4 = ipv4Value(embedded[2]!);
		if (v4 === null) return null;
		tail = [v4 >>> 16, v4 & 0xffff];
		text = embedded[1]!.endsWith("::") ? embedded[1]!.slice(0, -1) : embedded[1]!.slice(0, -1);
	}
	const halves = text.split("::");
	if (halves.length > 2) return null;
	const parse = (part: string): number[] | null => {
		if (part === "") return [];
		const groups: number[] = [];
		for (const group of part.split(":")) {
			if (!/^[0-9a-fA-F]{1,4}$/.test(group)) return null;
			groups.push(parseInt(group, 16));
		}
		return groups;
	};
	const head = parse(halves[0] ?? "");
	const rest = halves.length === 2 ? parse(halves[1] ?? "") : [];
	if (head === null || rest === null) return null;
	if (halves.length === 1) {
		const all = [...head, ...tail];
		return all.length === 8 ? all : null;
	}
	const missing = 8 - head.length - rest.length - tail.length;
	if (missing < 0) return null;
	return [...head, ...Array<number>(missing).fill(0), ...rest, ...tail];
}

function blockedIpv6(groups: number[]): boolean {
	const [g0, , , , , g5] = groups as [number, number, number, number, number, number, number, number];
	// Unspecified `::` and loopback `::1`.
	if (groups.every((group) => group === 0)) return true;
	if (groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1) return true;
	// IPv4-mapped `::ffff:a.b.c.d`.
	if (groups.slice(0, 5).every((group) => group === 0) && g5 === 0xffff) {
		return blockedIpv4(`${groups[6]! >>> 8}.${groups[6]! & 0xff}.${groups[7]! >>> 8}.${groups[7]! & 0xff}`);
	}
	if ((g0 & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
	if ((g0 & 0xfe00) === 0xfc00) return true; // unique-local fc00::/7
	if ((g0 & 0xff00) === 0xff00) return true; // multicast ff00::/8
	return false;
}

function blockedIpv4(address: string): boolean {
	const value = ipv4Value(address);
	if (value === null) return true; // unparsable → refuse rather than guess
	return BLOCKED_V4.some(([base, prefix]) => ipv4InBlock(value, base, prefix));
}

/** True for loopback, private, link-local, CGNAT, multicast and reserved
 *  addresses in either family. Unparsable input is refused. */
export function isBlockedIp(address: string): boolean {
	const text = address.replace(/^\[|\]$/g, "").trim();
	const family = isIP(text);
	if (family === 4) return blockedIpv4(text);
	if (family === 6) {
		const groups = expandIpv6(text);
		return groups === null ? true : blockedIpv6(groups);
	}
	return true;
}

/** Names that never belong to a public destination: the loopback aliases and
 *  mDNS `.local` names (the user's own LAN machine names). */
export function isBlockedHostname(hostname: string): boolean {
	const name = hostname.toLowerCase().replace(/\.$/, "");
	if (name === "" || name === "localhost") return true;
	if (name.endsWith(".localhost") || name.endsWith(".local")) return true;
	return false;
}

const defaultResolve: ResolveHostname = async (hostname) => {
	const records = await lookup(hostname, { all: true, verbatim: true });
	return records.map((record) => record.address);
};

/** Validate a URL as a public http(s) destination, resolving hostnames and
 *  refusing any address in a private/reserved range. Throws on refusal. */
export async function assertPublicUrl(raw: string, resolve: ResolveHostname = defaultResolve): Promise<URL> {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new Error(`Invalid URL: ${raw}`);
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new Error(`Blocked URL scheme: ${url.protocol.replace(":", "")}`);
	}
	const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
	if (isBlockedHostname(hostname)) throw new Error(`Blocked host: ${hostname}`);
	let addresses: string[];
	if (isIP(hostname) !== 0) addresses = [hostname];
	else {
		try {
			addresses = await resolve(hostname);
		} catch {
			throw new Error(`Could not resolve host: ${hostname}`);
		}
	}
	if (addresses.length === 0) throw new Error(`Could not resolve host: ${hostname}`);
	for (const address of addresses) {
		if (isBlockedIp(address)) throw new Error(`Blocked address for ${hostname}: ${address}`);
	}
	return url;
}

/** `fetch` that refuses private destinations and re-validates every redirect
 *  hop. `init.redirect` is overridden; the caller's other options pass
 *  through (signal included). */
export async function safeFetch(
	raw: string,
	init: RequestInit = {},
	options: { resolve?: ResolveHostname; fetchImpl?: typeof fetch } = {},
): Promise<Response> {
	const fetchImpl = options.fetchImpl ?? fetch;
	let current = await assertPublicUrl(raw, options.resolve);
	for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
		const response = await fetchImpl(current, { ...init, redirect: "manual" });
		if (response.status < 300 || response.status >= 400) return response;
		const location = response.headers.get("location");
		if (!location) return response;
		current = await assertPublicUrl(new URL(location, current).toString(), options.resolve);
	}
	throw new Error("Too many redirects");
}
