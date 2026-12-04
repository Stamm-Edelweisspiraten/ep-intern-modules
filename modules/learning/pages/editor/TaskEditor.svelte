<script lang="ts">
	import { untrack } from 'svelte';
	import { toast } from 'svelte-sonner';
	import ImagePlus from '@lucide/svelte/icons/image-plus';
	import Plus from '@lucide/svelte/icons/plus';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { apiFetch } from '$lib/sdk/client';
	import { Button } from '$lib/components/ui/button';
	import * as Dialog from '$lib/components/ui/dialog';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { RichTextEditor } from '$lib/components/ui/rich-text-editor';
	import { Textarea } from '$lib/components/ui/textarea';
	import { FormField } from '$lib/components/layout';
	import { BUSY_SAVE, BUSY_UPLOAD } from '$lib/components/layout/busy';
	import {
		BASE,
		IMAGE_CONTENT_TYPES,
		MAX_ANSWER,
		MAX_ANSWERS,
		MAX_CLOZE_TEXT,
		MAX_IMAGE_BYTES,
		MAX_PAIRS,
		MIN_PAIRS,
		TASK_TYPE_LABELS,
		imageUrl,
		parseCloze,
		parseNumber,
		taskInput,
		type ManageTask,
		type MatchItem,
		type TaskType
	} from '../../schemas';
	import { errorText } from '../manage';

	let {
		open = $bindable(false),
		pathId,
		task = null,
		type,
		onsaved
	}: {
		open?: boolean;
		pathId: string;
		/** `null` = neue Aufgabe vom Typ `type` */
		task?: ManageTask | null;
		type: TaskType;
		onsaved: (task: ManageTask) => void;
	} = $props();

	/** Eine Seite einer Zuordnung; Text und Bild bleiben beim Umschalten erhalten */
	type Side = { kind: 'text' | 'image'; text: string; imageId: string | null };
	type Pair = { left: Side; right: Side };

	let kind = $state<TaskType>('text');
	let promptHtml = $state('');
	let answers = $state<string[]>(['']);
	let clozeText = $state('');
	let value = $state('');
	let tolerance = $state('');
	let unit = $state('');
	let pairs = $state<Pair[]>([]);
	let error = $state('');
	let busy = $state(false);
	let uploading = $state<Side | null>(null);
	let fileInput = $state<HTMLInputElement | null>(null);

	const side = (item?: MatchItem): Side =>
		item?.kind === 'image'
			? { kind: 'image', text: '', imageId: item.imageId }
			: { kind: 'text', text: item?.text ?? '', imageId: null };
	const emptyPair = (): Pair => ({ left: side(), right: side() });

	$effect(() => {
		if (!open) return;
		untrack(() => {
			const d = task?.data;
			kind = d?.type ?? type;
			promptHtml = d?.promptHtml ?? '';
			answers = d?.type === 'text' ? [...d.answers] : [''];
			clozeText = d?.type === 'cloze' ? d.text : '';
			value = d?.type === 'math' ? String(d.value).replace('.', ',') : '';
			tolerance = d?.type === 'math' && d.tolerance ? String(d.tolerance).replace('.', ',') : '';
			unit = d?.type === 'math' ? (d.unit ?? '') : '';
			pairs =
				d?.type === 'match'
					? d.pairs.map((p) => ({ left: side(p.left), right: side(p.right) }))
					: [emptyPair(), emptyPair()];
			error = '';
		});
	});

	const cloze = $derived(parseCloze(clozeText));

	async function upload(file: File): Promise<string> {
		if (!(IMAGE_CONTENT_TYPES as readonly string[]).includes(file.type))
			throw new Error('Dateityp nicht unterstützt (JPEG, PNG, WebP, AVIF oder GIF)');
		if (file.size > MAX_IMAGE_BYTES)
			throw new Error(`Bild zu groß (höchstens ${MAX_IMAGE_BYTES / 1024 / 1024} MB)`);
		const body = new FormData();
		body.append('file', file, file.name);
		try {
			const img = await apiFetch<{ id: string; src: string }>(`${BASE}/paths/${pathId}/images`, {
				method: 'POST',
				body
			});
			return img.id;
		} catch (e) {
			throw new Error(errorText(e, 'Bild konnte nicht hochgeladen werden'), { cause: e });
		}
	}

	async function uploadForEditor(file: File) {
		const id = await upload(file);
		return { id, src: imageUrl(id), alt: '' };
	}

	function pickImage(s: Side) {
		uploading = s;
		fileInput?.click();
	}

	async function onFile(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		const target = uploading;
		if (!file || !target) {
			uploading = null;
			return;
		}
		try {
			target.imageId = await upload(file);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Hochladen fehlgeschlagen');
		} finally {
			uploading = null;
		}
	}

	const toItem = (s: Side) =>
		s.kind === 'image'
			? { kind: 'image', imageId: s.imageId ?? '' }
			: { kind: 'text', text: s.text };

	/** Formular → Eingabe für `taskInput`; Klartext-Fehler für Felder, die Zod nur englisch/technisch meldet */
	function build(): { input?: unknown; problem?: string } {
		switch (kind) {
			case 'text':
				return { input: { type: kind, promptHtml, answers } };
			case 'cloze':
				return { input: { type: kind, promptHtml, text: clozeText } };
			case 'math': {
				const v = parseNumber(value);
				if (v === null) return { problem: 'Das Ergebnis ist keine Zahl' };
				const tol = tolerance.trim() ? parseNumber(tolerance) : 0;
				if (tol === null || tol < 0) return { problem: 'Die Toleranz ist keine Zahl ≥ 0' };
				return { input: { type: kind, promptHtml, value: v, tolerance: tol, unit } };
			}
			case 'match':
				if (pairs.some((p) => [p.left, p.right].some((s) => s.kind === 'image' && !s.imageId)))
					return { problem: 'Bei einem Paar fehlt noch ein Bild' };
				return {
					input: {
						type: kind,
						promptHtml,
						pairs: pairs.map((p) => ({ left: toItem(p.left), right: toItem(p.right) }))
					}
				};
		}
	}

	async function submit(e: SubmitEvent) {
		e.preventDefault();
		const { input, problem } = build();
		const parsed = input === undefined ? null : taskInput.safeParse(input);
		if (problem || !parsed?.success) {
			error = problem ?? parsed?.error?.issues[0]?.message ?? 'Eingabe prüfen';
			return;
		}
		error = '';
		busy = true;
		try {
			const saved = await apiFetch<ManageTask>(
				task ? `${BASE}/tasks/${task.id}` : `${BASE}/paths/${pathId}/tasks`,
				{ method: task ? 'PUT' : 'POST', body: JSON.stringify(parsed.data) }
			);
			toast.success(task ? 'Aufgabe gespeichert' : 'Aufgabe hinzugefügt');
			open = false;
			onsaved(saved);
		} catch (err) {
			error = errorText(err, 'Speichern fehlgeschlagen');
			toast.error(error);
		} finally {
			busy = false;
		}
	}
</script>

{#snippet sideEditor(s: Side, label: string, id: string)}
	<fieldset class="min-w-0 flex-1 space-y-2">
		<legend class="text-xs font-medium text-muted-foreground">{label}</legend>
		<div class="flex gap-1" role="group" aria-label={`${label}: Art`}>
			<Button
				type="button"
				size="sm"
				variant={s.kind === 'text' ? 'secondary' : 'ghost'}
				aria-pressed={s.kind === 'text'}
				onclick={() => (s.kind = 'text')}>Text</Button
			>
			<Button
				type="button"
				size="sm"
				variant={s.kind === 'image' ? 'secondary' : 'ghost'}
				aria-pressed={s.kind === 'image'}
				onclick={() => (s.kind = 'image')}>Bild</Button
			>
		</div>
		{#if s.kind === 'text'}
			<Input {id} bind:value={s.text} maxlength={MAX_ANSWER} aria-label={label} />
		{:else}
			<div class="flex items-center gap-2">
				{#if s.imageId}
					<img
						src={imageUrl(s.imageId, 'thumb')}
						alt={label}
						class="size-16 rounded-md border object-cover"
					/>
				{/if}
				<Button
					type="button"
					size="sm"
					variant="outline"
					disabled={!!uploading}
					onclick={() => pickImage(s)}
				>
					<ImagePlus />
					{uploading === s ? BUSY_UPLOAD : s.imageId ? 'Ersetzen' : 'Bild hochladen'}
				</Button>
			</div>
		{/if}
	</fieldset>
{/snippet}

<Dialog.Root bind:open>
	<Dialog.Content class="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
		<Dialog.Header>
			<Dialog.Title>
				{TASK_TYPE_LABELS[kind]}
				{task ? 'bearbeiten' : 'hinzufügen'}
			</Dialog.Title>
			<Dialog.Description>
				Die Antworten werden automatisch geprüft.
				{#if task}Beim Speichern werden bisherige Antworten der Lernenden auf diese Aufgabe
					gelöscht.{/if}
			</Dialog.Description>
		</Dialog.Header>
		<form class="space-y-5" onsubmit={submit} novalidate>
			<div class="space-y-1.5">
				<Label for="task-prompt">Aufgabentext</Label>
				<RichTextEditor
					id="task-prompt"
					label="Aufgabentext"
					bind:value={promptHtml}
					minHeight="8rem"
					uploadImage={uploadForEditor}
					imageSrc={(imageId) => imageUrl(imageId)}
				/>
				<p class="text-xs text-muted-foreground">Bilder per Knopf, Einfügen oder Ziehen.</p>
			</div>

			{#if kind === 'text'}
				<fieldset class="space-y-2">
					<legend class="text-sm font-medium">Richtige Antworten *</legend>
					<p class="text-xs text-muted-foreground">
						Groß-/Kleinschreibung und Leerzeichen am Rand zählen nicht. Weitere Antworten sind
						Alternativen.
					</p>
					{#each answers, i (i)}
						<div class="flex gap-2">
							<Input
								bind:value={answers[i]}
								maxlength={MAX_ANSWER}
								aria-label={`Antwort ${i + 1}`}
							/>
							<Button
								type="button"
								variant="ghost"
								size="icon"
								aria-label={`Antwort ${i + 1} entfernen`}
								disabled={answers.length === 1}
								onclick={() => answers.splice(i, 1)}><Trash2 /></Button
							>
						</div>
					{/each}
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={answers.length >= MAX_ANSWERS}
						onclick={() => answers.push('')}><Plus /> Alternative hinzufügen</Button
					>
				</fieldset>
			{:else if kind === 'cloze'}
				<FormField
					label="Lückentext"
					id="task-cloze"
					required
					hint="Lücken in doppelte eckige Klammern: „Der Knoten heißt [[Palstek]].“ Alternativen mit |: „[[Knoten|Stek]]“."
				>
					<Textarea id="task-cloze" bind:value={clozeText} rows={5} maxlength={MAX_CLOZE_TEXT} />
				</FormField>
				<div class="space-y-1.5">
					<p class="text-sm font-medium">Vorschau</p>
					{#if cloze.gaps.length === 0}
						<p class="text-xs text-destructive">Noch keine Lücke – setze eine Antwort in [[…]].</p>
					{:else}
						<p class="rounded-md border bg-muted/40 p-3 text-sm leading-8 whitespace-pre-wrap">
							{#each cloze.parts as part, i (i)}{part}{#if cloze.gaps[i]}<span
										class="mx-0.5 inline-block min-w-16 rounded border border-dashed border-link px-2 leading-6 text-link"
										>{cloze.gaps[i].join(' / ')}</span
									>{/if}{/each}
						</p>
						<p class="text-xs text-muted-foreground">
							{cloze.gaps.length === 1 ? '1 Lücke' : `${cloze.gaps.length} Lücken`}
						</p>
					{/if}
				</div>
			{:else if kind === 'math'}
				<div class="grid gap-4 sm:grid-cols-3">
					<FormField label="Ergebnis" id="task-value" required hint="Komma oder Punkt">
						<Input id="task-value" bind:value inputmode="decimal" autocomplete="off" />
					</FormField>
					<FormField label="Toleranz" id="task-tolerance" hint="± erlaubte Abweichung, leer = 0">
						<Input
							id="task-tolerance"
							bind:value={tolerance}
							inputmode="decimal"
							autocomplete="off"
						/>
					</FormField>
					<FormField label="Einheit" id="task-unit" hint="optional, z. B. km">
						<Input id="task-unit" bind:value={unit} maxlength={20} />
					</FormField>
				</div>
			{:else}
				<fieldset class="space-y-3">
					<legend class="text-sm font-medium">Paare *</legend>
					<p class="text-xs text-muted-foreground">
						{MIN_PAIRS} bis {MAX_PAIRS} Paare. Die rechte Seite wird für die Lernenden gemischt.
					</p>
					<ol class="space-y-3">
						{#each pairs as pair, i (pair)}
							<li class="flex flex-col gap-3 rounded-md border p-3 sm:flex-row sm:items-start">
								{@render sideEditor(pair.left, `Paar ${i + 1} links`, `pair-${i}-left`)}
								{@render sideEditor(pair.right, `Paar ${i + 1} rechts`, `pair-${i}-right`)}
								<Button
									type="button"
									variant="ghost"
									size="icon"
									class="self-end sm:self-start"
									aria-label={`Paar ${i + 1} entfernen`}
									disabled={pairs.length <= MIN_PAIRS}
									onclick={() => pairs.splice(i, 1)}><Trash2 /></Button
								>
							</li>
						{/each}
					</ol>
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={pairs.length >= MAX_PAIRS}
						onclick={() => pairs.push(emptyPair())}><Plus /> Paar hinzufügen</Button
					>
					<input
						bind:this={fileInput}
						type="file"
						class="sr-only"
						tabindex="-1"
						aria-hidden="true"
						accept={IMAGE_CONTENT_TYPES.join(',')}
						onchange={onFile}
					/>
				</fieldset>
			{/if}

			{#if error}
				<p class="text-sm text-destructive" role="alert">{error}</p>
			{/if}
			<Dialog.Footer>
				<Button type="button" variant="outline" onclick={() => (open = false)}>Abbrechen</Button>
				<Button type="submit" disabled={busy || !!uploading}
					>{busy ? BUSY_SAVE : 'Speichern'}</Button
				>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
