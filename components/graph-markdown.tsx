"use client";

import { MessageResponse } from "@/components/ai-elements/message";

/** Compact Markdown/LaTeX/code rendering for graph surfaces (node detail
 *  card, expanded Chains statements — the same ruling upstream shipped in
 *  0.6.1). Proposition-name chips and source/folder labels stay PLAIN text:
 *  they are identity labels, not prose. `lh-graph-prose` scales the shared
 *  prose system down and makes inline code inherit the surrounding size and
 *  colour, so a statement reads as one block instead of a pasted document. */
export function GraphMarkdown({ text }: { text: string }) {
	if (!text.trim()) return null;
	return (
		<MessageResponse mode="static" className="lh-graph-prose">
			{text}
		</MessageResponse>
	);
}
