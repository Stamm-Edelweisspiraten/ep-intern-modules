<script lang="ts">
	import { toast } from 'svelte-sonner';
	import ArrowDown from '@lucide/svelte/icons/arrow-down';
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import ArrowUp from '@lucide/svelte/icons/arrow-up';
	import ChartColumn from '@lucide/svelte/icons/chart-column';
	import Eye from '@lucide/svelte/icons/eye';
	import Pencil from '@lucide/svelte/icons/pencil';
	import Plus from '@lucide/svelte/icons/plus';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { ApiClientError, apiFetch } from '$lib/sdk/client';
	import type { ModulePageProps } from '$lib/sdk/types/module-ui';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import * as Card from '$lib/components/ui/card';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { Switch } from '$lib/components/ui/switch';
	import { Textarea } from '$lib/components/ui/textarea';
	import {
		ConfirmDialog,
		EmptyState,
		ErrorState,
		FormField,
		LoadingState,
		PageHeader,
		PageTitle
	} from '$lib/components/layout';
	import { BUSY_SAVE } from '$lib/components/layout/busy';
	import {
		BASE,
		MAX_DESCRIPTION,
		MAX_TASKS,
		MAX_TITLE,
		TASK_TYPES,
		TASK_TYPE_LABELS,
		parseCloze,
		pathInput,
		type ManagePath,
		type ManageTask,
		type TaskType
	} from '../schemas';
	import TaskEditor from './editor/TaskEditor.svelte';
	import { errorText, moved, plainText } from './manage';

	let { params }: ModulePageProps = $props();
	const id = $derived(params.id ?? '');

	let path = $state<ManagePath | null>(null);
	let loading = $state(true);
	let notFound = $state(false);
	let loadError = $state('');
	let liveMessage = $state('');

	let title = $state('');
	let description = $state('');
	let headError = $state('');
	let saving = $state(false);
	const dirty = $derived(
		!!path && (title !== path.title || description !== (path.description ?? ''))
	);

	let editorOpen = $state(false);
	let editing = $state<ManageTask | null>(null);
	let newType = $state<TaskType>('text');
	let deleting = $state<ManageTask | null>(null);
	let deleteOpen = $state(false);

	async function load() {
		try {
			const p = await apiFetch<ManagePath>(`${BASE}/paths/${id}`);
			path = p;
			title = p.title;
			description = p.description ?? '';
			notFound = false;
			loadError = '';
		} catch (e) {
			if (e instanceof ApiClientError && e.status === 404) notFound = true;
			else loadError = errorText(e, 'Laden fehlgeschlagen');
		} finally {
			loading = false;
		}
	}

	$effect(() => {
		void id;
		loading = true;
		void load();
	});

	async function saveHead(published: boolean) {
		if (!path) return;
		const parsed = pathInput.safeParse({ title, description, published });
		if (!parsed.success) {
			headError = parsed.error.issues[0]?.message ?? 'Eingabe prüfen';
			return;
		}
		headError = '';
		saving = true;
		try {
			await apiFetch(`${BASE}/paths/${path.id}`, {
				method: 'PUT',
				body: JSON.stringify(parsed.data)
			});
			const message =
				published === path.published
					? 'Gespeichert'
					: published
						? 'Veröffentlicht'
						: 'Zurückgezogen – der Lernpfad ist wieder ein Entwurf';
			path = {
				...path,
				title: parsed.data.title,
				description: parsed.data.description,
				published
			};
			title = path.title;
			description = path.description ?? '';
			toast.success(message);
		} catch (e) {
			toast.error(errorText(e, 'Speichern fehlgeschlagen'));
		} finally {
			saving = false;
		}
	}

	async function move(from: number, to: number) {
		if (!path) return;
		const before = path.tasks;
		path.tasks = moved(path.tasks, from, to);
		try {
			await apiFetch(`${BASE}/paths/${path.id}/tasks/order`, {
				method: 'PUT',
				body: JSON.stringify({ ids: path.tasks.map((t) => t.id) })
			});
			liveMessage = `Aufgabe auf Position ${to + 1} von ${path.tasks.length}`;
		} catch (e) {
			path.tasks = before;
			toast.error(errorText(e, 'Sortieren fehlgeschlagen'));
		}
	}

	async function confirmDelete() {
		if (!deleting || !path) return;
		const target = deleting;
		try {
			await apiFetch(`${BASE}/tasks/${target.id}`, { method: 'DELETE' });
			path.tasks = path.tasks.filter((t) => t.id !== target.id);
			path.taskCount = path.tasks.length;
			toast.success('Aufgabe gelöscht');
		} catch (e) {
			toast.error(errorText(e, 'Löschen fehlgeschlagen'));
		}
	}

	function onsaved(task: ManageTask) {
		if (!path) return;
		const i = path.tasks.findIndex((t) => t.id === task.id);
		if (i >= 0) path.tasks[i] = task;
		else path.tasks = [...path.tasks, task];
		path.taskCount = path.tasks.length;
	}

	const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

	/** Kurzinfo zur Lösung je Typ */
	function detail(d: ManageTask['data']): string {
		switch (d.type) {
			case 'info':
				return '';
			case 'text':
				return count(d.answers.length, 'erlaubte Antwort', 'erlaubte Antworten');
			case 'cloze':
				return count(parseCloze(d.text).gaps.length, 'Lücke', 'Lücken');
			case 'math':
				return `Ergebnis ${String(d.value).replace('.', ',')}${d.unit ? ` ${d.unit}` : ''}${d.tolerance ? ` ± ${String(d.tolerance).replace('.', ',')}` : ''}`;
			case 'choice':
				return `${count(d.options.length, 'Antwort', 'Antworten')}, ${d.options.filter((o) => o.correct).length} richtig`;
			case 'truefalse':
				return count(d.statements.length, 'Aussage', 'Aussagen');
			case 'match':
				return count(d.pairs.length, 'Paar', 'Paare');
			case 'order':
				return count(d.items.length, 'Element', 'Elemente');
			case 'categorize':
				return `${count(d.categories.length, 'Kategorie', 'Kategorien')}, ${count(
					d.categories.reduce((n, c) => n + c.items.length, 0),
					'Element',
					'Elemente'
				)}`;
		}
	}

	function summary(t: ManageTask): string {
		const prompt = plainText(t.data.promptHtml ?? '', 120);
		return (
			[prompt, detail(t.data)].filter(Boolean).join(' · ') ||
			(t.data.type === 'info' ? 'Ohne Inhalt' : 'Ohne Aufgabentext')
		);
	}

	/** Auswahl beim Hinzufügen: reine Inhalte getrennt von prüfbaren Aufgaben */
	const typeGroups: { label: string; types: TaskType[] }[] = [
		{ label: 'Inhalt', types: ['info'] },
		{ label: 'Aufgaben', types: TASK_TYPES.filter((t) => t !== 'info') }
	];
</script>

<PageTitle title={path?.title ?? 'Lernpfad'} />

{#if loading}
	<LoadingState label="Lernpfad wird geladen" rows={6} />
{:else if notFound}
	<EmptyState
		title="Lernpfad nicht gefunden"
		description="Der Lernpfad existiert nicht oder du hast keinen Zugriff darauf."
	>
		<Button href={`${BASE}/manage`} variant="outline"><ArrowLeft /> Zur Übersicht</Button>
	</EmptyState>
{:else if loadError || !path}
	<ErrorState message={loadError || 'Laden fehlgeschlagen'} onretry={load} />
{:else}
	<div class="space-y-6">
		<div>
			<nav aria-label="Navigation" class="mb-2">
				<a
					href={`${BASE}/manage`}
					class="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
				>
					<ArrowLeft class="size-4" aria-hidden="true" /> Alle Lernpfade
				</a>
			</nav>
			<PageHeader title={path.title} description={`${path.groupName} · ${path.unitTitle}`}>
				{#snippet actions()}
					{#if path}
						<Badge variant={path.published ? 'success' : 'outline'}>
							{path.published ? 'Veröffentlicht' : 'Entwurf'}
						</Badge>
						<Button variant="outline" href={`${BASE}/manage/paths/${path.id}/preview`}>
							<Eye /> Vorschau
						</Button>
						<Button variant="outline" href={`${BASE}/manage/paths/${path.id}/progress`}>
							<ChartColumn /> Fortschritt
						</Button>
					{/if}
				{/snippet}
			</PageHeader>
		</div>

		<Card.Root>
			<Card.Header><Card.Title class="text-section">Angaben</Card.Title></Card.Header>
			<Card.Content class="space-y-4">
				<FormField label="Titel" id="path-title" required error={headError || undefined}>
					<Input id="path-title" bind:value={title} maxlength={MAX_TITLE} />
				</FormField>
				<FormField label="Beschreibung" id="path-description">
					<Textarea
						id="path-description"
						bind:value={description}
						rows={2}
						maxlength={MAX_DESCRIPTION}
					/>
				</FormField>
				<div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
					<div class="flex items-center gap-2">
						<Switch
							id="path-published"
							checked={path.published}
							disabled={saving}
							onCheckedChange={(v) => void saveHead(v)}
						/>
						<Label for="path-published">Für die Gruppe veröffentlicht</Label>
					</div>
					<Button onclick={() => path && saveHead(path.published)} disabled={saving || !dirty}>
						{saving ? BUSY_SAVE : 'Speichern'}
					</Button>
				</div>
			</Card.Content>
		</Card.Root>

		<section class="space-y-3" aria-labelledby="tasks-heading">
			<div class="flex flex-wrap items-center justify-between gap-2">
				<h2 id="tasks-heading" class="text-section">Aufgaben</h2>
				<DropdownMenu.Root>
					<DropdownMenu.Trigger disabled={path.tasks.length >= MAX_TASKS}>
						{#snippet child({ props })}
							<Button {...props}><Plus /> Aufgabe hinzufügen</Button>
						{/snippet}
					</DropdownMenu.Trigger>
					<DropdownMenu.Content align="end" class="w-56">
						{#each typeGroups as group, g (group.label)}
							{#if g > 0}<DropdownMenu.Separator />{/if}
							<DropdownMenu.Group>
								<DropdownMenu.GroupHeading>{group.label}</DropdownMenu.GroupHeading>
								{#each group.types as type (type)}
									<DropdownMenu.Item
										onclick={() => {
											editing = null;
											newType = type;
											editorOpen = true;
										}}>{TASK_TYPE_LABELS[type]}</DropdownMenu.Item
									>
								{/each}
							</DropdownMenu.Group>
						{/each}
					</DropdownMenu.Content>
				</DropdownMenu.Root>
			</div>
			<p class="sr-only" aria-live="polite">{liveMessage}</p>

			{#if path.tasks.length === 0}
				<EmptyState
					title="Noch keine Aufgaben"
					description="Füge den ersten Inhalt oder die erste Aufgabe hinzu, z. B. Multiple Choice, Lückentext oder Reihenfolge."
				/>
			{:else}
				<ol class="space-y-2">
					{#each path.tasks as t, i (t.id)}
						<li>
							<Card.Root>
								<Card.Content class="flex flex-col gap-3 sm:flex-row sm:items-center">
									<div class="min-w-0 flex-1 space-y-1">
										<div class="flex flex-wrap items-center gap-2">
											<span class="text-sm font-medium tabular-nums">{i + 1}.</span>
											<Badge variant="secondary">{TASK_TYPE_LABELS[t.data.type]}</Badge>
										</div>
										<p class="text-sm text-muted-foreground">{summary(t)}</p>
									</div>
									<div class="flex shrink-0 gap-1">
										<Button
											variant="ghost"
											size="icon-sm"
											aria-label={`Aufgabe ${i + 1} nach oben`}
											disabled={i === 0}
											onclick={() => move(i, i - 1)}><ArrowUp /></Button
										>
										<Button
											variant="ghost"
											size="icon-sm"
											aria-label={`Aufgabe ${i + 1} nach unten`}
											disabled={i === path.tasks.length - 1}
											onclick={() => move(i, i + 1)}><ArrowDown /></Button
										>
										<Button
											variant="ghost"
											size="icon-sm"
											aria-label={`Aufgabe ${i + 1} bearbeiten`}
											onclick={() => {
												editing = t;
												newType = t.data.type;
												editorOpen = true;
											}}><Pencil /></Button
										>
										<Button
											variant="ghost"
											size="icon-sm"
											aria-label={`Aufgabe ${i + 1} löschen`}
											onclick={() => {
												deleting = t;
												deleteOpen = true;
											}}><Trash2 /></Button
										>
									</div>
								</Card.Content>
							</Card.Root>
						</li>
					{/each}
				</ol>
			{/if}
		</section>
	</div>

	<TaskEditor bind:open={editorOpen} pathId={path.id} task={editing} type={newType} {onsaved} />
{/if}

<ConfirmDialog
	bind:open={deleteOpen}
	title="Aufgabe löschen?"
	description="Die Aufgabe und alle Antworten darauf werden endgültig gelöscht."
	confirmLabel="Löschen"
	destructive
	onconfirm={confirmDelete}
/>
