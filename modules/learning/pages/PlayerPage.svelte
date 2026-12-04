<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { page } from '$app/state';
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import Check from '@lucide/svelte/icons/check';
	import Eye from '@lucide/svelte/icons/eye';
	import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
	import Trophy from '@lucide/svelte/icons/trophy';
	import X from '@lucide/svelte/icons/x';
	import { apiFetch, ApiClientError } from '$lib/sdk/client';
	import type { ModulePageProps } from '$lib/sdk/types/module-ui';
	import * as Alert from '$lib/components/ui/alert';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import * as Card from '$lib/components/ui/card';
	import { EmptyState, ErrorState, LoadingState, PageTitle } from '$lib/components/layout';
	import { cn } from '$lib/utils';
	import {
		BASE,
		type AnswerInput,
		type AnswerResult,
		type LearnerContent,
		type LearnPath,
		type LearnTask
	} from '../schemas';
	import CategoryBoard from './player/CategoryBoard.svelte';
	import ChoiceTask from './player/ChoiceTask.svelte';
	import ClozeTask from './player/ClozeTask.svelte';
	import MatchBoard from './player/MatchBoard.svelte';
	import MathTask from './player/MathTask.svelte';
	import OrderTask from './player/OrderTask.svelte';
	import Prompt from './player/Prompt.svelte';
	import TextTask from './player/TextTask.svelte';
	import TrueFalseTask from './player/TrueFalseTask.svelte';

	/** `preview`: Vorschau für die Leitung (auch Entwürfe, nichts gespeichert, „Lösung zeigen“) */
	let { params, preview = false }: ModulePageProps & { preview?: boolean } = $props();
	const id = $derived(params.id ?? '');
	const memberId = page.url.searchParams.get('member') ?? '';

	/** `LearnPath` oder `PreviewPath` */
	type PlayerPath = Omit<LearnPath, 'tasks'> & {
		published?: boolean;
		tasks: (LearnTask & { solution?: AnswerInput })[];
	};

	let path = $state<PlayerPath | null>(null);
	/** Versuche in der Vorschau (Server zählt nicht) */
	const previewTries: Record<string, number> = {};
	let loading = $state(true);
	let loadError = $state('');
	let drafts = $state<Record<string, AnswerInput>>({});
	let results = $state<Record<string, AnswerResult | null>>({});
	let index = $state(0);
	let finished = $state(false);
	let busy = $state(false);
	let live = $state('');
	let heading = $state<HTMLElement | null>(null);

	const errorText = (e: unknown, fallback: string) =>
		e instanceof ApiClientError ? e.message || fallback : fallback;

	function emptyAnswer(c: LearnerContent): AnswerInput {
		switch (c.type) {
			case 'info':
				return { type: 'info' };
			case 'text':
				return { type: 'text', text: '' };
			case 'cloze':
				return { type: 'cloze', gaps: c.parts.slice(1).map(() => '') };
			case 'math':
				return { type: 'math', value: '' };
			case 'match':
				return { type: 'match', pairs: {} };
			case 'choice':
				return { type: 'choice', selected: [] };
			case 'truefalse':
				return { type: 'truefalse', values: {} };
			case 'order':
				return { type: 'order', order: c.items.map((s) => s.id) };
			case 'categorize':
				return { type: 'categorize', assign: {} };
		}
	}

	/** Letzte Antwort übernehmen (Lückenzahl an den aktuellen Text angleichen) */
	function restore(t: LearnTask): AnswerInput {
		const a = t.answer?.value;
		if (!a || a.type !== t.content.type) return emptyAnswer(t.content);
		if (a.type === 'cloze' && t.content.type === 'cloze')
			return { type: 'cloze', gaps: t.content.parts.slice(1).map((_, i) => a.gaps[i] ?? '') };
		return a;
	}

	async function load() {
		if (!preview && !memberId) {
			loadError = 'Kein Mitglied gewählt. Öffne den Lernpfad über die Übersicht.';
			loading = false;
			return;
		}
		try {
			const p = await apiFetch<PlayerPath>(
				preview
					? `${BASE}/paths/${id}/preview`
					: `${BASE}/learn/paths/${id}?member=${encodeURIComponent(memberId)}`
			);
			drafts = Object.fromEntries(p.tasks.map((t) => [t.id, restore(t)]));
			results = Object.fromEntries(
				p.tasks.map((t) => [
					t.id,
					t.answer
						? { correct: t.answer.correct, details: t.answer.details, tries: t.answer.tries }
						: null
				])
			);
			const open = preview ? 0 : p.tasks.findIndex((t) => !t.answer?.correct);
			index = open >= 0 ? open : 0;
			finished = p.tasks.length > 0 && open < 0;
			path = p;
			loadError = '';
		} catch (e) {
			loadError = errorText(e, 'Lernpfad konnte nicht geladen werden');
		} finally {
			loading = false;
		}
	}

	onMount(() => void load());

	const task = $derived(path?.tasks[index]);
	const result = $derived(task ? (results[task.id] ?? null) : null);
	const score = $derived(path ? path.tasks.filter((t) => results[t.id]?.correct).length : 0);
	const backHref = $derived(preview ? `/modules/learning/manage/paths/${id}` : '/modules/learning');

	async function go(i: number) {
		finished = false;
		index = i;
		await tick();
		heading?.focus();
	}

	/** Antwort prüfen lassen; `true` wenn ein Ergebnis kam */
	async function submit(taskId: string): Promise<boolean> {
		busy = true;
		try {
			const answer = drafts[taskId];
			const r = preview
				? await apiFetch<AnswerResult>(`${BASE}/preview/tasks/${taskId}/answer`, {
						method: 'POST',
						body: JSON.stringify({ answer })
					})
				: await apiFetch<AnswerResult>(`${BASE}/learn/tasks/${taskId}/answer`, {
						method: 'POST',
						body: JSON.stringify({ memberId, answer })
					});
			if (preview) r.tries = previewTries[taskId] = (previewTries[taskId] ?? 0) + 1;
			results[taskId] = r;
			return true;
		} catch (err) {
			toast.error(errorText(err, 'Prüfen fehlgeschlagen'));
			return false;
		} finally {
			busy = false;
		}
	}

	async function check(e: SubmitEvent) {
		e.preventDefault();
		if (!task || result || busy || task.content.type === 'info') return;
		if (await submit(task.id)) live = results[task.id]?.correct ? 'Richtig!' : 'Leider falsch.';
	}

	/** Info-Seite: als gelesen melden (zählt als erledigt), dann weiter */
	async function readInfo() {
		if (!task || busy) return;
		if (!result?.correct && !(await submit(task.id))) return;
		next();
	}

	async function showSolution() {
		if (!task?.solution || busy) return;
		drafts[task.id] = $state.snapshot(task.solution);
		results[task.id] = null;
		if (await submit(task.id)) live = 'Lösung eingesetzt';
	}

	function next() {
		if (!path) return;
		if (index < path.tasks.length - 1) void go(index + 1);
		else finished = true;
	}
</script>

<PageTitle title={path?.title ?? 'Lernpfad'} />

<div class="mx-auto max-w-3xl space-y-6">
	<a href={backHref} class="inline-flex items-center gap-1 text-sm text-link hover:underline">
		<ArrowLeft class="size-4" aria-hidden="true" />
		{preview ? 'Zurück zur Bearbeitung' : 'Alle Lernpfade'}
	</a>

	{#if preview}
		<Alert.Root variant="info">
			<Eye aria-hidden="true" />
			<Alert.Description class="flex flex-wrap items-center gap-2">
				Vorschau – so sehen Mitglieder diesen Lernpfad. Antworten werden nicht gespeichert.
				{#if path && !path.published}<Badge variant="warning">Entwurf</Badge>{/if}
			</Alert.Description>
		</Alert.Root>
	{/if}

	{#if loading}
		<LoadingState label="Lernpfad wird geladen" rows={4} />
	{:else if loadError || !path}
		<ErrorState message={loadError} onretry={preview || memberId ? load : undefined} />
	{:else if path.tasks.length === 0}
		<EmptyState title="Noch keine Aufgaben" description="Dieser Lernpfad ist noch leer." />
	{:else}
		<header>
			<p class="text-sm text-muted-foreground">
				{preview ? path.unitTitle : `${path.unitTitle} · ${path.member.name}`}
			</p>
			<h1 class="text-title">{path.title}</h1>
		</header>

		<div
			class="h-1.5 overflow-hidden rounded-full bg-muted"
			role="progressbar"
			aria-label="Fortschritt"
			aria-valuemin={0}
			aria-valuemax={path.tasks.length}
			aria-valuenow={score}
			aria-valuetext={`${score} von ${path.tasks.length} erledigt`}
		>
			<div
				class="h-full rounded-full bg-muted-foreground/40 transition-[width]"
				style:width={`${(score / path.tasks.length) * 100}%`}
			></div>
		</div>

		<nav aria-label="Aufgaben">
			<ol class="flex flex-wrap gap-2">
				{#each path.tasks as t, i (t.id)}
					{@const r = results[t.id]}
					<li>
						<button
							type="button"
							class={cn(
								'focus-ring flex size-10 items-center justify-center rounded-full border text-sm font-medium tabular-nums transition-colors',
								r?.correct
									? 'border-success-border bg-success-muted text-success'
									: r
										? 'border-destructive-border bg-destructive-muted text-destructive'
										: 'bg-background hover:bg-muted',
								i === index && !finished && 'ring-2 ring-ring ring-offset-2 ring-offset-background'
							)}
							aria-current={i === index && !finished ? 'step' : undefined}
							aria-label={`Aufgabe ${i + 1}${r?.correct ? ', richtig' : r ? ', falsch' : ''}`}
							onclick={() => go(i)}
						>
							{#if r?.correct}<Check class="size-4" aria-hidden="true" />{:else}{i + 1}{/if}
						</button>
					</li>
				{/each}
			</ol>
		</nav>

		<p class="sr-only" aria-live="polite">{live}</p>

		{#if finished}
			<Card.Root>
				<Card.Content class="flex flex-col items-center gap-4 py-8 text-center">
					<Trophy class="size-12 text-warning" aria-hidden="true" />
					<h2 class="text-section">
						{score === path.tasks.length ? 'Super, alles geschafft!' : 'Geschafft!'}
					</h2>
					<p class="text-base">
						<span class="tabular-nums">{score} von {path.tasks.length}</span> Aufgaben richtig
					</p>
					<div class="flex flex-wrap justify-center gap-2">
						{#if score < path.tasks.length}
							<Button
								size="lg"
								onclick={() => go(path!.tasks.findIndex((t) => !results[t.id]?.correct))}
							>
								<RotateCcw /> Offene Aufgaben üben
							</Button>
						{/if}
						<Button size="lg" variant="outline" href={backHref}>
							{preview ? 'Zurück zur Bearbeitung' : 'Zur Übersicht'}
						</Button>
					</div>
				</Card.Content>
			</Card.Root>
		{:else if task}
			{@const d = drafts[task.id]!}
			<Card.Root>
				<Card.Content>
					<form class="space-y-5" onsubmit={check}>
						<h2 class="text-section" tabindex="-1" bind:this={heading}>
							Aufgabe {index + 1} von {path.tasks.length}
						</h2>
						{#if task.promptHtml}<Prompt html={task.promptHtml} />{/if}

						{#if task.content.type === 'info'}
							<!-- nur Text/Bilder: „Weiter“ meldet „gelesen“ -->
						{:else if task.content.type === 'text' && d.type === 'text'}
							<TextTask content={task.content} bind:value={d.text} {result} />
						{:else if task.content.type === 'cloze' && d.type === 'cloze'}
							<ClozeTask content={task.content} bind:value={d.gaps} {result} />
						{:else if task.content.type === 'math' && d.type === 'math'}
							<MathTask content={task.content} bind:value={d.value} {result} />
						{:else if task.content.type === 'match' && d.type === 'match'}
							<MatchBoard content={task.content} bind:value={d.pairs} {result} />
						{:else if task.content.type === 'choice' && d.type === 'choice'}
							<ChoiceTask content={task.content} bind:value={d.selected} {result} />
						{:else if task.content.type === 'truefalse' && d.type === 'truefalse'}
							<TrueFalseTask content={task.content} bind:value={d.values} {result} />
						{:else if task.content.type === 'order' && d.type === 'order'}
							<OrderTask content={task.content} bind:value={d.order} {result} />
						{:else if task.content.type === 'categorize' && d.type === 'categorize'}
							<CategoryBoard content={task.content} bind:value={d.assign} {result} />
						{/if}

						{#if result && task.content.type !== 'info'}
							<div
								class={cn(
									'flex items-center gap-2 rounded-md border p-3 text-base font-medium',
									result.correct
										? 'border-success-border bg-success-muted text-success'
										: 'border-destructive-border bg-destructive-muted text-destructive'
								)}
							>
								{#if result.correct}<Check class="size-5" aria-hidden="true" /> Richtig!
								{:else}<X class="size-5" aria-hidden="true" /> Leider falsch.{/if}
								{#if result.tries > 1}
									<span class="ms-auto text-sm font-normal text-muted-foreground tabular-nums">
										{result.tries}. Versuch
									</span>
								{/if}
							</div>
						{/if}

						<div class="flex flex-wrap gap-2">
							{#if task.content.type === 'info'}
								<Button size="lg" disabled={busy} onclick={readInfo}>
									{index < path.tasks.length - 1 ? 'Weiter' : 'Fertig'}
									<ArrowRight />
								</Button>
							{:else if !result}
								<Button type="submit" size="lg" disabled={busy}>
									<Check /> Prüfen
								</Button>
							{:else}
								<Button
									size="lg"
									variant={result.correct ? 'outline' : 'default'}
									onclick={() => (results[task.id] = null)}
								>
									<RotateCcw /> Nochmal
								</Button>
								<Button size="lg" variant={result.correct ? 'default' : 'outline'} onclick={next}>
									{index < path.tasks.length - 1 ? 'Weiter' : 'Fertig'}
									<ArrowRight />
								</Button>
							{/if}
							{#if preview && task.solution && task.content.type !== 'info'}
								<Button size="lg" variant="ghost" disabled={busy} onclick={showSolution}>
									<Eye /> Lösung zeigen
								</Button>
							{/if}
						</div>
					</form>
				</Card.Content>
			</Card.Root>
		{/if}
	{/if}
</div>
