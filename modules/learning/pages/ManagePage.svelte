<script lang="ts">
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import ArrowDown from '@lucide/svelte/icons/arrow-down';
	import ArrowUp from '@lucide/svelte/icons/arrow-up';
	import ChartColumn from '@lucide/svelte/icons/chart-column';
	import Eye from '@lucide/svelte/icons/eye';
	import Folder from '@lucide/svelte/icons/folder';
	import Pencil from '@lucide/svelte/icons/pencil';
	import Plus from '@lucide/svelte/icons/plus';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { apiFetch } from '$lib/sdk/client';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import * as Card from '$lib/components/ui/card';
	import * as Dialog from '$lib/components/ui/dialog';
	import { Input } from '$lib/components/ui/input';
	import { SelectField } from '$lib/components/ui/select-field';
	import { Textarea } from '$lib/components/ui/textarea';
	import {
		ConfirmDialog,
		EmptyState,
		ErrorState,
		FormField,
		LoadingState,
		PageHeader
	} from '$lib/components/layout';
	import { BUSY_SAVE } from '$lib/components/layout/busy';
	import {
		BASE,
		MAX_DESCRIPTION,
		MAX_TITLE,
		pathInput,
		unitInput,
		type GroupRef,
		type PathSummary,
		type Unit
	} from '../schemas';
	import LearningTabs from './LearningTabs.svelte';
	import { errorText, moved } from './manage';

	const GROUP_KEY = 'learning.manage.group';

	let groups = $state<GroupRef[]>([]);
	let groupId = $state<string | null>(null);
	let units = $state<Unit[]>([]);
	let loading = $state(true);
	let loadError = $state('');
	let liveMessage = $state('');

	// Dialog für Einheit anlegen/bearbeiten und Lernpfad anlegen
	type Form = { kind: 'unit'; unit: Unit | null } | { kind: 'path'; unit: Unit };
	let form = $state<Form | null>(null);
	let formOpen = $state(false);
	let title = $state('');
	let description = $state('');
	let formError = $state('');
	let busy = $state(false);

	// Löschen
	let deleting = $state<{ kind: 'unit'; item: Unit } | { kind: 'path'; item: PathSummary } | null>(
		null
	);
	let deleteOpen = $state(false);

	async function loadGroups() {
		try {
			groups = await apiFetch<GroupRef[]>(`${BASE}/manage/groups`);
			let stored: string | null = null;
			try {
				stored = localStorage.getItem(GROUP_KEY);
			} catch {
				/* Speicher nicht verfügbar */
			}
			groupId = groups.find((g) => g.id === stored)?.id ?? groups[0]?.id ?? null;
			loadError = '';
			if (groupId) await loadUnits();
		} catch (e) {
			loadError = errorText(e, 'Laden fehlgeschlagen');
		} finally {
			loading = false;
		}
	}

	async function loadUnits() {
		if (!groupId) return;
		try {
			units = await apiFetch<Unit[]>(`${BASE}/manage/groups/${groupId}/units`);
			loadError = '';
		} catch (e) {
			loadError = errorText(e, 'Einheiten konnten nicht geladen werden');
		}
	}

	onMount(() => void loadGroups());

	async function selectGroup(id: string | null) {
		if (!id || id === groupId) return;
		groupId = id;
		try {
			localStorage.setItem(GROUP_KEY, id);
		} catch {
			/* Speicher nicht verfügbar */
		}
		loading = true;
		await loadUnits();
		loading = false;
	}

	function openForm(f: Form) {
		form = f;
		title = f.kind === 'unit' ? (f.unit?.title ?? '') : '';
		description = f.kind === 'unit' ? (f.unit?.description ?? '') : '';
		formError = '';
		formOpen = true;
	}

	async function submit(e: SubmitEvent) {
		e.preventDefault();
		if (!form || !groupId) return;
		const parsed = (form.kind === 'unit' ? unitInput : pathInput).safeParse({ title, description });
		if (!parsed.success) {
			formError = parsed.error.issues[0]?.message ?? 'Eingabe prüfen';
			return;
		}
		busy = true;
		try {
			const body = JSON.stringify(parsed.data);
			if (form.kind === 'path') {
				await apiFetch(`${BASE}/units/${form.unit.id}/paths`, { method: 'POST', body });
				toast.success('Lernpfad angelegt');
			} else if (form.unit) {
				await apiFetch(`${BASE}/units/${form.unit.id}`, { method: 'PUT', body });
				toast.success('Einheit gespeichert');
			} else {
				await apiFetch(`${BASE}/manage/groups/${groupId}/units`, { method: 'POST', body });
				toast.success('Einheit angelegt');
			}
			formOpen = false;
			await loadUnits();
		} catch (err) {
			formError = errorText(err, 'Speichern fehlgeschlagen');
			toast.error(formError);
		} finally {
			busy = false;
		}
	}

	async function moveUnit(from: number, to: number) {
		const before = units;
		units = moved(units, from, to);
		try {
			await apiFetch(`${BASE}/manage/groups/${groupId}/units/order`, {
				method: 'PUT',
				body: JSON.stringify({ ids: units.map((u) => u.id) })
			});
			liveMessage = `Einheit auf Position ${to + 1} von ${units.length}`;
		} catch (e) {
			units = before;
			toast.error(errorText(e, 'Sortieren fehlgeschlagen'));
		}
	}

	async function movePath(unit: Unit, from: number, to: number) {
		const before = units;
		const paths = moved(unit.paths, from, to);
		units = units.map((u) => (u.id === unit.id ? { ...u, paths } : u));
		try {
			await apiFetch(`${BASE}/units/${unit.id}/paths/order`, {
				method: 'PUT',
				body: JSON.stringify({ ids: paths.map((p) => p.id) })
			});
			liveMessage = `Lernpfad auf Position ${to + 1} von ${paths.length}`;
		} catch (e) {
			units = before;
			toast.error(errorText(e, 'Sortieren fehlgeschlagen'));
		}
	}

	async function confirmDelete() {
		if (!deleting) return;
		const { kind, item } = deleting;
		try {
			await apiFetch(`${BASE}/${kind === 'unit' ? 'units' : 'paths'}/${item.id}`, {
				method: 'DELETE'
			});
			toast.success(kind === 'unit' ? 'Einheit gelöscht' : 'Lernpfad gelöscht');
			await loadUnits();
		} catch (e) {
			toast.error(errorText(e, 'Löschen fehlgeschlagen'));
		}
	}
</script>

<div class="space-y-6">
	<PageHeader
		title="Lernpfade"
		description="Einheiten und Lernpfade für die Gruppen, die du leitest."
	>
		{#snippet actions()}
			{#if groupId}
				<Button onclick={() => openForm({ kind: 'unit', unit: null })}>
					<Plus /> Einheit anlegen
				</Button>
			{/if}
		{/snippet}
	</PageHeader>
	<LearningTabs active="manage" />

	<p class="sr-only" aria-live="polite">{liveMessage}</p>

	{#if groups.length > 1}
		<div class="max-w-xs">
			<FormField label="Gruppe" id="learning-group">
				<SelectField
					id="learning-group"
					label="Gruppe"
					value={groupId}
					onchange={(v) => void selectGroup(v)}
					options={groups.map((g) => ({ value: g.id, label: g.name }))}
				/>
			</FormField>
		</div>
	{/if}

	{#if loading}
		<LoadingState label="Einheiten werden geladen" rows={4} />
	{:else if loadError}
		<ErrorState message={loadError} onretry={loadGroups} />
	{:else if groups.length === 0}
		<EmptyState
			title="Du leitest keine Gruppe"
			description="Lernpfade legen Gruppenleitungen für ihre Gruppen an."
		/>
	{:else if units.length === 0}
		<EmptyState
			title="Noch keine Einheiten"
			description="Eine Einheit ist ein Ordner für mehrere Lernpfade, z. B. „Knoten“ oder „Erste Hilfe“."
		>
			<Button onclick={() => openForm({ kind: 'unit', unit: null })}>
				<Plus /> Einheit anlegen
			</Button>
		</EmptyState>
	{:else}
		<ol class="space-y-4">
			{#each units as unit, i (unit.id)}
				<li>
					<Card.Root>
						<Card.Header class="flex flex-col gap-3 sm:flex-row sm:items-start">
							<div class="flex min-w-0 flex-1 gap-3">
								<Folder class="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
								<div class="min-w-0 space-y-1">
									<Card.Title class="text-section">{unit.title}</Card.Title>
									{#if unit.description}
										<p class="text-sm text-muted-foreground">{unit.description}</p>
									{/if}
								</div>
							</div>
							<div class="flex shrink-0 gap-1">
								<Button
									variant="ghost"
									size="icon-sm"
									aria-label={`Einheit „${unit.title}“ nach oben`}
									disabled={i === 0}
									onclick={() => moveUnit(i, i - 1)}><ArrowUp /></Button
								>
								<Button
									variant="ghost"
									size="icon-sm"
									aria-label={`Einheit „${unit.title}“ nach unten`}
									disabled={i === units.length - 1}
									onclick={() => moveUnit(i, i + 1)}><ArrowDown /></Button
								>
								<Button
									variant="ghost"
									size="icon-sm"
									aria-label={`Einheit „${unit.title}“ bearbeiten`}
									onclick={() => openForm({ kind: 'unit', unit })}><Pencil /></Button
								>
								<Button
									variant="ghost"
									size="icon-sm"
									aria-label={`Einheit „${unit.title}“ löschen`}
									onclick={() => {
										deleting = { kind: 'unit', item: unit };
										deleteOpen = true;
									}}><Trash2 /></Button
								>
							</div>
						</Card.Header>
						<Card.Content class="space-y-3">
							{#if unit.paths.length === 0}
								<p class="text-sm text-muted-foreground">Noch keine Lernpfade in dieser Einheit.</p>
							{:else}
								<ol class="divide-y rounded-md border">
									{#each unit.paths as p, j (p.id)}
										<li class="flex flex-col gap-2 p-3 sm:flex-row sm:items-center">
											<div class="min-w-0 flex-1 space-y-1">
												<div class="flex flex-wrap items-center gap-2">
													<a
														href={`${BASE}/manage/paths/${p.id}`}
														class="font-medium text-link hover:underline">{p.title}</a
													>
													<Badge variant={p.published ? 'success' : 'outline'}>
														{p.published ? 'Veröffentlicht' : 'Entwurf'}
													</Badge>
												</div>
												<p class="text-xs text-muted-foreground">
													{p.taskCount === 1 ? '1 Aufgabe' : `${p.taskCount} Aufgaben`}
													{#if p.description}· {p.description}{/if}
												</p>
											</div>
											<div class="flex shrink-0 gap-1">
												<Button
													variant="ghost"
													size="icon-sm"
													href={`${BASE}/manage/paths/${p.id}/progress`}
													aria-label={`Fortschritt von „${p.title}“`}><ChartColumn /></Button
												>
												<Button
													variant="ghost"
													size="icon-sm"
													href={`${BASE}/manage/paths/${p.id}/preview`}
													aria-label={`Vorschau von „${p.title}“`}><Eye /></Button
												>
												<Button
													variant="ghost"
													size="icon-sm"
													aria-label={`Lernpfad „${p.title}“ nach oben`}
													disabled={j === 0}
													onclick={() => movePath(unit, j, j - 1)}><ArrowUp /></Button
												>
												<Button
													variant="ghost"
													size="icon-sm"
													aria-label={`Lernpfad „${p.title}“ nach unten`}
													disabled={j === unit.paths.length - 1}
													onclick={() => movePath(unit, j, j + 1)}><ArrowDown /></Button
												>
												<Button
													variant="ghost"
													size="icon-sm"
													href={`${BASE}/manage/paths/${p.id}`}
													aria-label={`Lernpfad „${p.title}“ bearbeiten`}><Pencil /></Button
												>
												<Button
													variant="ghost"
													size="icon-sm"
													aria-label={`Lernpfad „${p.title}“ löschen`}
													onclick={() => {
														deleting = { kind: 'path', item: p };
														deleteOpen = true;
													}}><Trash2 /></Button
												>
											</div>
										</li>
									{/each}
								</ol>
							{/if}
							<Button variant="outline" size="sm" onclick={() => openForm({ kind: 'path', unit })}>
								<Plus /> Lernpfad anlegen
							</Button>
						</Card.Content>
					</Card.Root>
				</li>
			{/each}
		</ol>
	{/if}
</div>

<Dialog.Root bind:open={formOpen}>
	<Dialog.Content class="sm:max-w-lg">
		<Dialog.Header>
			<Dialog.Title>
				{form?.kind === 'path'
					? 'Lernpfad anlegen'
					: form?.unit
						? 'Einheit bearbeiten'
						: 'Einheit anlegen'}
			</Dialog.Title>
			<Dialog.Description>
				{form?.kind === 'path'
					? `In der Einheit „${form.unit.title}“. Neue Lernpfade sind Entwürfe, bis du sie veröffentlichst.`
					: 'Eine Einheit fasst mehrere Lernpfade zusammen.'}
			</Dialog.Description>
		</Dialog.Header>
		<form class="space-y-4" onsubmit={submit} novalidate>
			<FormField label="Titel" id="learning-form-title" required>
				<Input id="learning-form-title" bind:value={title} maxlength={MAX_TITLE} />
			</FormField>
			<FormField label="Beschreibung" id="learning-form-description">
				<Textarea
					id="learning-form-description"
					bind:value={description}
					rows={3}
					maxlength={MAX_DESCRIPTION}
				/>
			</FormField>
			{#if formError}
				<p class="text-xs text-destructive" role="alert">{formError}</p>
			{/if}
			<Dialog.Footer>
				<Button type="button" variant="outline" onclick={() => (formOpen = false)}>Abbrechen</Button
				>
				<Button type="submit" disabled={busy}>{busy ? BUSY_SAVE : 'Speichern'}</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>

<ConfirmDialog
	bind:open={deleteOpen}
	title={deleting?.kind === 'unit' ? 'Einheit löschen?' : 'Lernpfad löschen?'}
	description={deleting?.kind === 'unit'
		? 'Die Einheit wird mit allen Lernpfaden, Aufgaben, Bildern und Ergebnissen endgültig gelöscht.'
		: 'Der Lernpfad wird mit allen Aufgaben, Bildern und Ergebnissen endgültig gelöscht.'}
	confirmLabel="Löschen"
	destructive
	onconfirm={confirmDelete}
/>
