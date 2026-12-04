<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { page } from '$app/state';
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import Check from '@lucide/svelte/icons/check';
	import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
	import Trophy from '@lucide/svelte/icons/trophy';
	import X from '@lucide/svelte/icons/x';
	import { apiFetch, ApiClientError } from '$lib/sdk/client';
	import type { ModulePageProps } from '$lib/sdk/types/module-ui';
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
	import ClozeTask from './player/ClozeTask.svelte';
	import MatchBoard from './player/MatchBoard.svelte';
	import MathTask from './player/MathTask.svelte';
	import Prompt from './player/Prompt.svelte';
	import TextTask from './player/TextTask.svelte';

	let { params }: ModulePageProps = $props();
	const id = $derived(params.id ?? '');
	const memberId = page.url.searchParams.get('member') ?? '';

	let path = $state<LearnPath | null>(null);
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
			case 'text':
				return { type: 'text', text: '' };
			case 'cloze':
				return { type: 'cloze', gaps: c.parts.slice(1).map(() => '') };
			case 'math':
				return { type: 'math', value: '' };
			case 'match':
				return { type: 'match', pairs: {} };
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
		if (!memberId) {
			loadError = 'Kein Mitglied gewählt. Öffne den Lernpfad über die Übersicht.';
			loading = false;
			return;
		}
		try {
			const p = await apiFetch<LearnPath>(
				`${BASE}/learn/paths/${id}?member=${encodeURIComponent(memberId)}`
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
			const open = p.tasks.findIndex((t) => !t.answer?.correct);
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
	const backHref = '/modules/learning';

	async function go(i: number) {
		finished = false;
		index = i;
		await tick();
		heading?.focus();
	}

	async function check(e: SubmitEvent) {
		e.preventDefault();
		if (!task || result || busy) return;
		busy = true;
		try {
			const r = await apiFetch<AnswerResult>(`${BASE}/learn/tasks/${task.id}/answer`, {
				method: 'POST',
				body: JSON.stringify({ memberId, answer: drafts[task.id] })
			});
			results[task.id] = r;
			live = r.correct ? 'Richtig!' : 'Leider falsch.';
		} catch (err) {
			toast.error(errorText(err, 'Prüfen fehlgeschlagen'));
		} finally {
			busy = false;
		}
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
		<ArrowLeft class="size-4" aria-hidden="true" /> Alle Lernpfade
	</a>

	{#if loading}
		<LoadingState label="Lernpfad wird geladen" rows={4} />
	{:else if loadError || !path}
		<ErrorState message={loadError} onretry={memberId ? load : undefined} />
	{:else if path.tasks.length === 0}
		<EmptyState title="Noch keine Aufgaben" description="Dieser Lernpfad ist noch leer." />
	{:else}
		<header>
			<p class="text-sm text-muted-foreground">{path.unitTitle} · {path.member.name}</p>
			<h1 class="text-title">{path.title}</h1>
		</header>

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
						<Button size="lg" variant="outline" href={backHref}>Zur Übersicht</Button>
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

						{#if task.content.type === 'text' && d.type === 'text'}
							<TextTask content={task.content} bind:value={d.text} {result} />
						{:else if task.content.type === 'cloze' && d.type === 'cloze'}
							<ClozeTask content={task.content} bind:value={d.gaps} {result} />
						{:else if task.content.type === 'math' && d.type === 'math'}
							<MathTask content={task.content} bind:value={d.value} {result} />
						{:else if task.content.type === 'match' && d.type === 'match'}
							<MatchBoard content={task.content} bind:value={d.pairs} {result} />
						{/if}

						{#if result}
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
							{#if !result}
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
						</div>
					</form>
				</Card.Content>
			</Card.Root>
		{/if}
	{/if}
</div>
