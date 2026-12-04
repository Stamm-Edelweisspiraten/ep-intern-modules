<script module lang="ts">
	import type { MatchItem } from '../../schemas';

	/** Formularstand eines Elements; Text und Bild bleiben beim Umschalten erhalten */
	export type Side = { kind: 'text' | 'image'; text: string; imageId: string | null };

	export const side = (item?: MatchItem): Side =>
		item?.kind === 'image'
			? { kind: 'image', text: '', imageId: item.imageId }
			: { kind: 'text', text: item?.text ?? '', imageId: null };

	export const toItem = (s: Side) =>
		s.kind === 'image'
			? { kind: 'image', imageId: s.imageId ?? '' }
			: { kind: 'text', text: s.text };

	export const missingImage = (items: Side[]) =>
		items.some((s) => s.kind === 'image' && !s.imageId);
</script>

<script lang="ts">
	import { toast } from 'svelte-sonner';
	import ImagePlus from '@lucide/svelte/icons/image-plus';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { BUSY_UPLOAD } from '$lib/components/layout/busy';
	import { IMAGE_CONTENT_TYPES, MAX_ANSWER, imageUrl } from '../../schemas';

	let {
		item = $bindable(),
		label,
		upload,
		legend = true
	}: {
		item: Side;
		label: string;
		/** lädt ein Bild zum Pfad hoch → Bild-ID */
		upload: (file: File) => Promise<string>;
		/** Beschriftung sichtbar (sonst nur für Screenreader) */
		legend?: boolean;
	} = $props();

	let uploading = $state(false);
	let fileInput = $state<HTMLInputElement | null>(null);

	async function onFile(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;
		uploading = true;
		try {
			item.imageId = await upload(file);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Hochladen fehlgeschlagen');
		} finally {
			uploading = false;
		}
	}
</script>

<fieldset class="min-w-0 flex-1 space-y-2">
	<legend class={legend ? 'text-xs font-medium text-muted-foreground' : 'sr-only'}>{label}</legend>
	<div class="flex gap-1" role="group" aria-label={`${label}: Art`}>
		<Button
			type="button"
			size="sm"
			variant={item.kind === 'text' ? 'secondary' : 'ghost'}
			aria-pressed={item.kind === 'text'}
			onclick={() => (item.kind = 'text')}>Text</Button
		>
		<Button
			type="button"
			size="sm"
			variant={item.kind === 'image' ? 'secondary' : 'ghost'}
			aria-pressed={item.kind === 'image'}
			onclick={() => (item.kind = 'image')}>Bild</Button
		>
	</div>
	{#if item.kind === 'text'}
		<Input bind:value={item.text} maxlength={MAX_ANSWER} aria-label={label} />
	{:else}
		<div class="flex items-center gap-2">
			{#if item.imageId}
				<img
					src={imageUrl(item.imageId, 'thumb')}
					alt={label}
					class="size-16 rounded-md border object-cover"
				/>
			{/if}
			<Button
				type="button"
				size="sm"
				variant="outline"
				disabled={uploading}
				onclick={() => fileInput?.click()}
			>
				<ImagePlus />
				{uploading ? BUSY_UPLOAD : item.imageId ? 'Ersetzen' : 'Bild hochladen'}
			</Button>
			<input
				bind:this={fileInput}
				type="file"
				class="sr-only"
				tabindex="-1"
				aria-hidden="true"
				accept={IMAGE_CONTENT_TYPES.join(',')}
				onchange={onFile}
			/>
		</div>
	{/if}
</fieldset>
