import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertPublicUrl, isBlockedHostname, isBlockedIp, safeFetch } from "../src/agent/tools/url-guard.ts";

const publicResolver = async () => ["93.184.216.34"];

describe("isBlockedIp — the ranges a prompt-injected page must not reach", () => {
	it("refuses loopback, private, link-local, CGNAT and reserved IPv4", () => {
		for (const address of [
			"127.0.0.1", "127.255.255.254", "10.0.0.5", "172.16.0.1", "172.31.255.255",
			"192.168.1.13", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1",
			"198.18.0.1", "240.0.0.1",
		]) assert.equal(isBlockedIp(address), true, address);
	});

	it("allows ordinary public IPv4", () => {
		for (const address of ["8.8.8.8", "93.184.216.34", "1.1.1.1", "172.32.0.1", "11.0.0.1"]) {
			assert.equal(isBlockedIp(address), false, address);
		}
	});

	it("refuses loopback, link-local, unique-local and multicast IPv6, including IPv4-mapped", () => {
		for (const address of [
			"::", "::1", "fe80::1", "febf::1", "fc00::1", "fd12:3456::1", "ff02::1",
			"::ffff:127.0.0.1", "::ffff:192.168.1.1", "[::1]",
		]) assert.equal(isBlockedIp(address), true, address);
	});

	it("allows a public IPv6 address and refuses unparsable input", () => {
		assert.equal(isBlockedIp("2606:4700:4700::1111"), false);
		assert.equal(isBlockedIp("2001:db8::1"), false);
		assert.equal(isBlockedIp("not-an-ip"), true);
	});
});

describe("isBlockedHostname", () => {
	it("refuses localhost aliases and mDNS names", () => {
		for (const name of ["localhost", "LOCALHOST.", "app.localhost", "macbook-air-david.local", "router.local."]) {
			assert.equal(isBlockedHostname(name), true, name);
		}
	});

	it("allows public names", () => {
		for (const name of ["example.com", "w3schools.com", "sub.example.co.uk"]) {
			assert.equal(isBlockedHostname(name), false, name);
		}
	});
});

describe("assertPublicUrl", () => {
	it("only accepts http(s)", async () => {
		await assert.rejects(() => assertPublicUrl("file:///etc/passwd"), /scheme/);
		await assert.rejects(() => assertPublicUrl("ftp://example.com/x"), /scheme/);
		await assert.rejects(() => assertPublicUrl("not a url"), /Invalid URL/);
	});

	it("refuses a private destination even when the hostname looks public", async () => {
		await assert.rejects(
			() => assertPublicUrl("https://rebind.example/x", async () => ["127.0.0.1"]),
			/Blocked address/,
		);
		await assert.rejects(
			() => assertPublicUrl("https://metadata.example/x", async () => ["169.254.169.254"]),
			/Blocked address/,
		);
	});

	it("refuses localhost and .local before resolving, and literal private IPs", async () => {
		let resolved = false;
		const resolver = async () => { resolved = true; return ["93.184.216.34"]; };
		await assert.rejects(() => assertPublicUrl("http://localhost:3100/api/chats", resolver), /Blocked host/);
		await assert.rejects(() => assertPublicUrl("http://mac.local/x", resolver), /Blocked host/);
		assert.equal(resolved, false, "no DNS lookup for refused names");
		await assert.rejects(() => assertPublicUrl("http://192.168.1.13:8443/login", resolver), /Blocked address/);
		await assert.rejects(() => assertPublicUrl("http://[::1]:3100/", resolver), /Blocked address/);
	});

	it("allows a public destination", async () => {
		const url = await assertPublicUrl("https://www.w3schools.com/c/c_arrays.php", publicResolver);
		assert.equal(url.hostname, "www.w3schools.com");
	});

	it("refuses when the hostname does not resolve", async () => {
		await assert.rejects(
			() => assertPublicUrl("https://gone.example/x", async () => { throw new Error("ENOTFOUND"); }),
			/Could not resolve/,
		);
	});
});

describe("safeFetch — redirects are re-validated per hop", () => {
	const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });

	it("follows a redirect that stays public", async () => {
		const calls: string[] = [];
		const fetchImpl: typeof fetch = async (input) => {
			calls.push(String(input));
			return calls.length === 1 ? redirect("https://example.com/final") : new Response("ok", { status: 200 });
		};
		const response = await safeFetch("https://example.com/start", {}, { resolve: publicResolver, fetchImpl });
		assert.equal(response.status, 200);
		assert.deepEqual(calls, ["https://example.com/start", "https://example.com/final"]);
	});

	it("refuses a redirect into a private address", async () => {
		const fetchImpl: typeof fetch = async () => redirect("http://169.254.169.254/latest/meta-data/");
		await assert.rejects(
			() => safeFetch("https://example.com/start", {}, { resolve: publicResolver, fetchImpl }),
			/Blocked address/,
		);
	});

	it("refuses a redirect into localhost by name, including a relative hop", async () => {
		const fetchImpl: typeof fetch = async () => redirect("/api/chats");
		// Relative hop resolves against the public origin — still public.
		const ok = await safeFetch("https://example.com/start", {}, {
			resolve: publicResolver,
			fetchImpl: async (input) => String(input).includes("example.com/api/chats")
				? new Response("ok", { status: 200 })
				: fetchImpl(input),
		});
		assert.equal(ok.status, 200);
		const toLocalhost: typeof fetch = async () => redirect("http://localhost:3100/api/chats");
		await assert.rejects(
			() => safeFetch("https://example.com/start", {}, { resolve: publicResolver, fetchImpl: toLocalhost }),
			/Blocked host/,
		);
	});

	it("stops after the redirect budget", async () => {
		let hop = 0;
		const fetchImpl: typeof fetch = async () => redirect(`https://example.com/hop-${++hop}`);
		await assert.rejects(
			() => safeFetch("https://example.com/start", {}, { resolve: publicResolver, fetchImpl }),
			/Too many redirects/,
		);
	});
});
