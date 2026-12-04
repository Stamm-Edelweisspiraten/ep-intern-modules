<script lang="ts">
	// Aufgabentext: `RichTextView` kennt keine Bilder → `<img data-image-id>` hier herauslösen und
	// selbst über `imageUrl` anzeigen; der Text dazwischen bleibt bei `RichTextView` (Allowlist).
	import { RichTextView } from '$lib/components/forms';
	import { imageUrl } from '../../schemas';

	let { html }: { html: string } = $props();

	type Piece = { html: string } | { imageId: string; alt: string };

	const pieces = $derived.by(() => {
		const out: Piece[] = [];
		let last = 0;
		for (const m of html.matchAll(/<img\b([^>]*)>/gi)) {
			out.push({ html: html.slice(last, m.index) });
			last = m.index + m[0].length;
			const id = /data-image-id\s*=\s*["']([0-9a-f-]{36})["']/i.exec(m[1] ?? '')?.[1];
			const alt = /\salt\s*=\s*"([^"]*)"/i.exec(m[1] ?? '')?.[1] ?? '';
			if (id) out.push({ imageId: id, alt });
		}
		out.push({ html: html.slice(last) });
		return out.filter((p) => !('html' in p) || p.html.trim());
	});
</script>

<div class="space-y-3 text-base">
	{#each pieces as p, i (i)}
		{#if 'imageId' in p}
			<img
				src={imageUrl(p.imageId)}
				alt={p.alt}
				loading="lazy"
				class="max-h-80 max-w-full rounded-md border"
			/>
		{:else}
			<RichTextView html={p.html} class="text-base" />
		{/if}
	{/each}
</div>
