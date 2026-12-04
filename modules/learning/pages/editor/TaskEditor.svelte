<script lang="ts">
	import { untrack } from 'svelte';
	import { toast } from 'svelte-sonner';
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
	import { BUSY_SAVE } from '$lib/components/layout/busy';
	import {
		BASE,
		IMAGE_CONTENT_TYPES,
		MAX_ANSWER,
		MAX_ANSWERS,
		MAX_CLOZE_TEXT,
		MAX_IMAGE_BYTES,
		TASK_TYPE_LABELS,
		imageUrl,
		parseCloze,
		parseNumber,
		taskInput,
		type ManageTask,
		type TaskType
	} from '../../schemas';
	import { errorText } from '../manage';
	import CategorizeEditor from './CategorizeEditor.svelte';
	import ChoiceEditor from './ChoiceEditor.svelte';
	import { missingImage, side, toItem, type Side } from './ItemInput.svelte';
	import MatchEditor from './MatchEditor.svelte';
	import OrderEditor from './OrderEditor.svelte';
	import TrueFalseEditor from './TrueFalseEditor.svelte';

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

	let kind = $state<TaskType>('text');
	let promptHtml = $state('');
	let answers = $state<string[]>(['']);
	let clozeText = $state('');
	let value = $state('');
	let tolerance = $state('');
	let unit = $state('');
	let pairs = $state<{ left: Side; right: Side }[]>([]);
	let multiple = $state(false);
	let options = $state<{ item: Side; correct: boolean }[]>([]);
	let statements = $state<{ text: string; true: boolean }[]>([]);
	let items = $state<Side[]>([]);
	let categories = $state<{ name: string; items: Side[] }[]>([]);
	let error = $state('');
	let busy = $state(false);
	/** laufende Bild-Uploads (Speichern erst danach) */
	let uploads = $state(0);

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
					: [0, 1].map(() => ({ left: side(), right: side() }));
			multiple = d?.type === 'choice' && d.multiple;
			options =
				d?.type === 'choice'
					? d.options.map((o) => ({ item: side(o.item), correct: o.correct }))
					: [0, 1].map(() => ({ item: side(), correct: false }));
			statements =
				d?.type === 'truefalse'
					? d.statements.map((st) => ({ ...st }))
					: [{ text: '', true: true }];
			items = d?.type === 'order' ? d.items.map(side) : [side(), side()];
			categories =
				d?.type === 'categorize'
					? d.categories.map((c) => ({ name: c.name, items: c.items.map(side) }))
					: [0, 1].map(() => ({ name: '', items: [side()] }));
			error = '';
		});
	});

	const cloze = $derived(parseCloze(clozeText));
	const promptLabel = $derived(kind === 'info' ? 'Inhalt' : 'Aufgabentext');

	async function upload(file: File): Promise<string> {
		if (!(IMAGE_CONTENT_TYPES as readonly string[]).includes(file.type))
			throw new Error('Dateityp nicht unterstützt (JPEG, PNG, WebP, AVIF oder GIF)');
		if (file.size > MAX_IMAGE_BYTES)
			throw new Error(`Bild zu groß (höchstens ${MAX_IMAGE_BYTES / 1024 / 1024} MB)`);
		const body = new FormData();
		body.append('file', file, file.name);
		uploads++;
		try {
			const img = await apiFetch<{ id: string; src: string }>(`${BASE}/paths/${pathId}/images`, {
				method: 'POST',
				body
			});
			return img.id;
		} catch (e) {
			throw new Error(errorText(e, 'Bild konnte nicht hochgeladen werden'), { cause: e });
		} finally {
			uploads--;
		}
	}

	async function uploadForEditor(file: File) {
		const id = await upload(file);
		return { id, src: imageUrl(id), alt: '' };
	}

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
				if (missingImage(pairs.flatMap((p) => [p.left, p.right])))
					return { problem: 'Bei einem Paar fehlt noch ein Bild' };
				return {
					input: {
						type: kind,
						promptHtml,
						pairs: pairs.map((p) => ({ left: toItem(p.left), right: toItem(p.right) }))
					}
				};
			case 'choice':
				if (missingImage(options.map((o) => o.item)))
					return { problem: 'Bei einer Antwort fehlt noch ein Bild' };
				return {
					input: {
						type: kind,
						promptHtml,
						multiple,
						options: options.map((o) => ({ item: toItem(o.item), correct: o.correct }))
					}
				};
			case 'truefalse':
				return { input: { type: kind, promptHtml, statements } };
			case 'order':
				if (missingImage(items)) return { problem: 'Bei einem Element fehlt noch ein Bild' };
				return { input: { type: kind, promptHtml, items: items.map(toItem) } };
			case 'categorize':
				if (missingImage(categories.flatMap((c) => c.items)))
					return { problem: 'Bei einem Element fehlt noch ein Bild' };
				return {
					input: {
						type: kind,
						promptHtml,
						categories: categories.map((c) => ({ name: c.name, items: c.items.map(toItem) }))
					}
				};
			case 'info':
				return { input: { type: kind, promptHtml } };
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

<Dialog.Root bind:open>
	<Dialog.Content class="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
		<Dialog.Header>
			<Dialog.Title>
				{TASK_TYPE_LABELS[kind]}
				{task ? 'bearbeiten' : 'hinzufügen'}
			</Dialog.Title>
			<Dialog.Description>
				{kind === 'info'
					? 'Text und Bilder ohne Frage – gilt nach „Weiter“ als erledigt.'
					: 'Die Antworten werden automatisch geprüft.'}
				{#if task}Beim Speichern werden bisherige Antworten der Lernenden auf diese Aufgabe
					gelöscht.{/if}
			</Dialog.Description>
		</Dialog.Header>
		<form class="space-y-5" onsubmit={submit} novalidate>
			<div class="space-y-1.5">
				<Label for="task-prompt">{promptLabel}</Label>
				<RichTextEditor
					id="task-prompt"
					label={promptLabel}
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
				<p class="text-xs text-muted-foreground">
					Mit Toleranz wird daraus eine Schätzfrage: Alles im Bereich Ergebnis ± Toleranz zählt als
					richtig.
				</p>
			{:else if kind === 'match'}
				<MatchEditor bind:pairs {upload} />
			{:else if kind === 'choice'}
				<ChoiceEditor bind:multiple bind:options {upload} />
			{:else if kind === 'truefalse'}
				<TrueFalseEditor bind:statements />
			{:else if kind === 'order'}
				<OrderEditor bind:items {upload} />
			{:else if kind === 'categorize'}
				<CategorizeEditor bind:categories {upload} />
			{/if}

			{#if error}
				<p class="text-sm text-destructive" role="alert">{error}</p>
			{/if}
			<Dialog.Footer>
				<Button type="button" variant="outline" onclick={() => (open = false)}>Abbrechen</Button>
				<Button type="submit" disabled={busy || uploads > 0}
					>{busy ? BUSY_SAVE : 'Speichern'}</Button
				>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
