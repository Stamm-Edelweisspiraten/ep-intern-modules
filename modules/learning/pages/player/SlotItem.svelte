<script lang="ts" module>
	import type { MatchItem } from '../../schemas';

	/** Vorlesbarer Name eines Elements (Bilder nach Position) */
	export const slotLabel = (item: MatchItem, n: number) =>
		item.kind === 'text' ? item.text : `Bild ${n + 1}`;
</script>

<script lang="ts">
	import { imageUrl, type MatchSlot } from '../../schemas';

	let { slot, n }: { slot: MatchSlot; n: number } = $props();
</script>

{#if slot.item.kind === 'text'}
	<span class="text-base break-words">{slot.item.text}</span>
{:else}
	<img
		src={imageUrl(slot.item.imageId, 'thumb')}
		alt={`Bild ${n + 1}`}
		loading="lazy"
		draggable="false"
		class="max-h-24 max-w-full rounded object-contain"
	/>
{/if}
