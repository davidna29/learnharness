/** Graph-surface Markdown rendering (0.6.1 ruling, 2026-11-12): the node
 *  card and expanded Chains statements render Markdown/LaTeX/code through
 *  the shared prose system scaled to their measure. Identity labels
 *  (proposition-name chips, source/folder names) stay plain text. */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { GraphMarkdown } from "../components/graph-markdown.tsx";

describe("GraphMarkdown — statements render like prose", () => {
	it("renders emphasis and inline code, scoped to the compact graph prose", () => {
		const html = renderToStaticMarkup(<GraphMarkdown text={"Nilai **tetap** dari `int x`."} />);
		assert.ok(html.includes("lh-graph-prose"), "the compact scale is applied");
		assert.match(html, /<strong[^>]*>tetap<\/strong>/, "emphasis renders");
		assert.match(html, /<code[^>]*data-streamdown="inline-code"/, "inline code keeps the code surface");
	});

	it("renders display math for a statement", () => {
		const html = renderToStaticMarkup(<GraphMarkdown text={"$$\\frac{7}{2} = 3$$"} />);
		assert.ok(/katex/.test(html), "KaTeX renders the formula");
	});

	it("renders nothing for a blank statement", () => {
		assert.equal(renderToStaticMarkup(<GraphMarkdown text={"   \n  "} />), "");
	});
});

describe("graph prose CSS — scoped behavior, chat ruling untouched", () => {
	const css = readFileSync("app/globals.css", "utf8");
	it("wraps tables inside graph surfaces only", () => {
		const scoped = css.match(/\.lh-graph-prose \[data-streamdown="table"\]\s*\{([^}]+)\}/)?.[1];
		assert.ok(scoped, "graph-scoped table rule exists");
		assert.match(scoped, /max-width:\s*100%/);
		const cells = css.match(/\.lh-graph-prose \[data-streamdown="table"\] :where\(th, td\)\s*\{([^}]+)\}/)?.[1];
		assert.ok(cells, "graph-scoped cell rule exists");
		assert.match(cells, /white-space:\s*normal/);
		assert.match(cells, /overflow-wrap:\s*anywhere/);
	});
	it("keeps the session table hugging its contents (owner 2026-10-07)", () => {
		const base = css.match(/(?:^|\n)\[data-streamdown="table"\]\s*\{([^}]+)\}/)?.[1];
		assert.ok(base, "the base table rule exists");
		assert.match(base, /width:\s*max-content/, "the chat ruling is not reversed");
	});
	it("scales inline code to the surrounding statement text", () => {
		const inline = css.match(/\.lh-graph-prose \[data-streamdown="inline-code"\]\s*\{([^}]+)\}/)?.[1];
		assert.ok(inline);
		assert.match(inline, /font-size:\s*inherit/);
		assert.match(inline, /color:\s*inherit/);
	});
});
