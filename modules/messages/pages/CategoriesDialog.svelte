<script lang="ts">
	import Plus from '@lucide/svelte/icons/plus';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { untrack } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { Button } from '$lib/components/ui/button';
	import * as Dialog from '$lib/components/ui/dialog';
	import { Input } from '$lib/components/ui/input';
	import { apiFetch } from '$lib/sdk/client';
	import { type InboxCategory, MAX_CATEGORIES } from '../schemas';
	import { BASE, errorText } from './helpers';

	/** Kategorien bearbeiten (Name, Farbe, Reihenfolge); gilt für alle Postfächer */
	let {
		open = $bindable(false),
		categories,
		onsaved
	}: { open?: boolean; categories: InboxCategory[]; onsaved: () => void } = $props();

	const PALETTE = [
		'#3b82f6',
		'#eab308',
		'#22c55e',
		'#ef4444',
		'#a855f7',
		'#f97316',
		'#14b8a6',
		'#64748b'
	];
	let rows = $state<{ id?: string; name: string; color: string }[]>([]);
	let busy = $state(false);
	let error = $state('');

	let wasOpen = false;
	$effect(() => {
		const isOpen = open;
		if (isOpen && !wasOpen) {
			untrack(() => {
				rows = categories.map((c) => ({ ...c }));
				error = '';
			});
		}
		wasOpen = isOpen;
	});

	function add() {
		rows = [...rows, { name: '', color: PALETTE[rows.length % PALETTE.length]! }];
	}

	async function save(e: SubmitEvent) {
		e.preventDefault();
		const list = rows.map((r) => ({ ...r, name: r.name.trim() })).filter((r) => r.name);
		busy = true;
		error = '';
		try {
			await apiFetch(`${BASE}/categories`, {
				method: 'PUT',
				body: JSON.stringify({ categories: list })
			});
			toast.success('Kategorien gespeichert');
			open = false;
			onsaved();
		} catch (err) {
			error = errorText(err, 'Speichern fehlgeschlagen');
		} finally {
			busy = false;
		}
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>Kategorien</Dialog.Title>
			<Dialog.Description>
				Gelten für alle Postfächer. Entfernte Kategorien verschwinden auch von den Nachrichten.
			</Dialog.Description>
		</Dialog.Header>
		<form class="space-y-3" onsubmit={save} novalidate>
			<ul class="space-y-2">
				{#each rows as row, i (i)}
					<li class="flex items-center gap-2">
						<input
							type="color"
							class="size-9 shrink-0 cursor-pointer rounded-md border bg-transparent p-1"
							aria-label={`Farbe von ${row.name || 'neuer Kategorie'}`}
							bind:value={row.color}
						/>
						<Input
							bind:value={row.name}
							maxlength={40}
							placeholder="Name"
							aria-label="Name der Kategorie"
						/>
						<Button
							type="button"
							variant="ghost"
							size="icon"
							aria-label={`${row.name || 'Kategorie'} entfernen`}
							onclick={() => (rows = rows.filter((_, j) => j !== i))}
						>
							<Trash2 class="size-4" />
						</Button>
					</li>
				{/each}
			</ul>
			{#if rows.length < MAX_CATEGORIES}
				<Button type="button" variant="outline" size="sm" onclick={add}>
					<Plus class="size-4" /> Kategorie hinzufügen
				</Button>
			{/if}
			{#if error}
				<p role="alert" class="text-sm text-destructive">{error}</p>
			{/if}
			<Dialog.Footer>
				<Button type="button" variant="outline" onclick={() => (open = false)} disabled={busy}>
					Abbrechen
				</Button>
				<Button type="submit" disabled={busy}>{busy ? 'Speichert …' : 'Speichern'}</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
