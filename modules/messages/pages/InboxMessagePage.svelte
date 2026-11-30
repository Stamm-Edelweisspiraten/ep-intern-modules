<script lang="ts">
	import AlarmClock from '@lucide/svelte/icons/alarm-clock';
	import Archive from '@lucide/svelte/icons/archive';
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import Check from '@lucide/svelte/icons/check';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import Download from '@lucide/svelte/icons/download';
	import Ellipsis from '@lucide/svelte/icons/ellipsis';
	import Eye from '@lucide/svelte/icons/eye';
	import FolderInput from '@lucide/svelte/icons/folder-input';
	import Forward from '@lucide/svelte/icons/forward';
	import Globe from '@lucide/svelte/icons/globe';
	import Mail from '@lucide/svelte/icons/mail';
	import Paperclip from '@lucide/svelte/icons/paperclip';
	import Reply from '@lucide/svelte/icons/reply';
	import ReplyAll from '@lucide/svelte/icons/reply-all';
	import Send from '@lucide/svelte/icons/send';
	import ShieldAlert from '@lucide/svelte/icons/shield-alert';
	import ShieldCheck from '@lucide/svelte/icons/shield-check';
	import Star from '@lucide/svelte/icons/star';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import Undo2 from '@lucide/svelte/icons/undo-2';
	import X from '@lucide/svelte/icons/x';
	import { untrack } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { goto } from '$app/navigation';
	import {
		ConfirmDialog,
		ErrorState,
		FormField,
		LoadingState,
		PageTitle
	} from '$lib/components/layout';
	import { Alert, AlertDescription } from '$lib/components/ui/alert';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
	import { SelectField } from '$lib/components/ui/select-field';
	import { apiFetch } from '$lib/sdk/client';
	import { refreshNavBadges } from '$lib/sdk/client/nav-badges.svelte';
	import type { ModulePageProps } from '$lib/sdk/types/module-ui';
	import { cn } from '$lib/utils';
	import type {
		InboxAddress,
		InboxCategory,
		InboxDetail,
		MailboxesResponse,
		MailboxInfo,
		SenderInfo,
		SpamMarkResult
	} from '../schemas';
	import {
		BASE,
		errorText,
		formatDateTime,
		formatLongDate,
		formatShortDate,
		formatSize,
		initialsOf,
		snoozeOptions
	} from './helpers';
	import MoveToFolderDialog from './MoveToFolderDialog.svelte';

	let {
		params,
		id: idProp,
		embedded = false,
		onleave,
		onchanged,
		oncompose,
		onopen,
		categories
	}: Partial<ModulePageProps> & {
		/** Kategorien (aus dem Posteingang; sonst selbst geladen) */
		categories?: InboxCategory[];
		/** Nachricht (sonst aus der Route) */
		id?: string;
		/** Im Lesebereich des Posteingangs: ohne Rücklink/Seitentitel, Aktionen über Rückrufe */
		embedded?: boolean;
		/** statt zurück zur Liste zu navigieren (nach Löschen, Ungelesen, Spam, Zuordnen) */
		onleave?: () => void;
		/** Liste neu laden (gelesen, verschoben, wiederhergestellt …) */
		onchanged?: () => void;
		/** Antworten/Weiterleiten im Lesebereich (`reply=<id>[&mode=reply-all]` bzw. `forward=<id>`) */
		oncompose?: (query: string) => void;
		/** andere Mail des Verlaufs im Lesebereich öffnen */
		onopen?: (id: string) => void;
	} = $props();
	const id = $derived(idProp ?? params?.id ?? '');

	let mail = $state<InboxDetail | null>(null);
	let loading = $state(true);
	let loadError = $state('');
	let busy = $state(false);
	let confirmDelete = $state(false);
	let detailsOpen = $state(false);
	/** Kontaktspalte */
	let sender = $state<SenderInfo | null>(null);
	/** Kategorien (ohne Angabe einmal geladen) */
	let loadedCats = $state<InboxCategory[]>([]);
	const cats = $derived(categories ?? loadedCats);
	$effect(() => {
		if (categories) return;
		untrack(async () => {
			try {
				loadedCats = (await apiFetch<MailboxesResponse>(`${BASE}/mailboxes`)).categories;
			} catch {
				loadedCats = [];
			}
		});
	});

	/** Sammelaktion für diese eine Mail */
	async function bulkOne(action: string, done: string) {
		busy = true;
		try {
			await apiFetch(`${BASE}/inbox/bulk`, {
				method: 'POST',
				body: JSON.stringify({ ids: [id], action })
			});
			toast.success(done);
			return true;
		} catch (e) {
			toast.error(errorText(e, 'Das hat nicht geklappt.'));
			return false;
		} finally {
			busy = false;
		}
	}
	async function toggleArchive() {
		if (!mail) return;
		if (mail.archived) {
			if (await bulkOne('unarchive', 'Zurück im Posteingang')) await load();
		} else if (await bulkOne('archive', 'Archiviert')) await leave();
	}
	async function toggleStar() {
		if (!mail) return;
		if (
			await bulkOne(
				mail.starred ? 'unstar' : 'star',
				mail.starred ? 'Markierung entfernt' : 'Markiert'
			)
		) {
			await load();
		}
	}
	async function snooze(until: string | null) {
		busy = true;
		try {
			await apiFetch(`${BASE}/inbox/snooze`, {
				method: 'POST',
				body: JSON.stringify({ ids: [id], until })
			});
			toast.success(until ? `Wiedervorlage ${formatDateTime(until)}` : 'Wiedervorlage aufgehoben');
			if (until) await leave();
			else await load();
		} catch (e) {
			toast.error(errorText(e, 'Das hat nicht geklappt.'));
		} finally {
			busy = false;
		}
	}
	async function setCategory(categoryId: string | null) {
		busy = true;
		try {
			await apiFetch(`${BASE}/inbox/category`, {
				method: 'POST',
				body: JSON.stringify({ ids: [id], categoryId })
			});
			await load();
		} catch (e) {
			toast.error(errorText(e, 'Das hat nicht geklappt.'));
		} finally {
			busy = false;
		}
	}

	let inFlight = false;
	async function load() {
		if (inFlight) return;
		inFlight = true;
		try {
			mail = await apiFetch<InboxDetail>(`${BASE}/inbox/${id}`);
			loadError = '';
			// Öffnen markiert als gelesen → Zähler der Seitenleiste nachziehen
			void refreshNavBadges();
			if (embedded) {
				const forId = id;
				void apiFetch<SenderInfo>(`${BASE}/inbox/${forId}/sender`)
					.then((info) => {
						if (forId === id) sender = info;
					})
					.catch(() => (sender = null));
			}
			onchanged?.();
		} catch (e) {
			loadError = errorText(e, 'Die Nachricht konnte nicht geladen werden.');
		} finally {
			inFlight = false;
			loading = false;
		}
	}
	$effect(() => {
		void id;
		untrack(() => {
			loading = true;
			void load();
		});
	});

	const backHref = $derived(
		mail
			? `${BASE}?mailbox=${encodeURIComponent(mail.mailboxKey)}${
					mail.deleted
						? '&folder=trash'
						: mail.spam
							? '&folder=spam'
							: mail.folderId
								? `&folder=${mail.folderId}`
								: ''
				}`
			: BASE
	);
	const backLabel = $derived(
		mail?.deleted
			? 'Zum Papierkorb'
			: mail?.folderPath.length
				? `Zu „${mail.folderPath[mail.folderPath.length - 1]!.name}“`
				: 'Zum Posteingang'
	);

	// --- In einen Ordner verschieben ------------------------------------------------------------
	let moveOpen = $state(false);
	let moveBox = $state<MailboxInfo | null>(null);
	async function openMove() {
		if (!mail) return;
		try {
			const res = await apiFetch<MailboxesResponse>(`${BASE}/mailboxes`);
			moveBox = res.mailboxes.find((b) => b.key === mail?.mailboxKey) ?? null;
			if (moveBox) moveOpen = true;
		} catch (e) {
			toast.error(errorText(e, 'Die Ordner konnten nicht geladen werden.'));
		}
	}
	async function moveTo(folderId: string | null) {
		if (!mail) return;
		busy = true;
		try {
			await apiFetch(`${BASE}/inbox/move`, {
				method: 'POST',
				body: JSON.stringify({ ids: [mail.id], folderId })
			});
			const name = folderId
				? (moveBox?.folders.find((f) => f.id === folderId)?.name ?? 'Ordner')
				: 'Posteingang';
			toast.success(`Nach „${name}“ verschoben`);
			await load();
		} catch (e) {
			toast.error(errorText(e, 'Verschieben nicht möglich.'));
		} finally {
			busy = false;
		}
	}
	/** Zurück zur Liste (bzw. Lesebereich schließen) */
	async function leave(href = backHref) {
		if (onleave) onleave();
		else await goto(href);
	}
	const label = (a: InboxAddress) => (a.name ? `${a.name} <${a.address}>` : a.address);
	const recipientCount = $derived(mail ? mail.to.length + mail.cc.length : 0);
	const fileUrl = (attachmentId: string, inline = false) =>
		`/api/v1/modules/messages/inbox/${id}/attachments/${attachmentId}${inline ? '?inline=1' : ''}`;
	const viewable = (type: string) =>
		/^image\/(png|jpe?g|gif|webp)$/.test(type) ||
		type === 'application/pdf' ||
		type === 'text/plain';

	async function action(path: string, method: 'POST' | 'DELETE', done: string) {
		busy = true;
		try {
			await apiFetch(`${BASE}/inbox/${id}${path}`, { method });
			toast.success(done);
			void refreshNavBadges();
			return true;
		} catch (e) {
			toast.error(errorText(e, 'Das hat nicht geklappt.'));
			return false;
		} finally {
			busy = false;
		}
	}
	async function markUnread() {
		if (await action('/unread', 'POST', 'Als ungelesen markiert')) await leave();
	}
	async function remove() {
		if (await action('', 'DELETE', 'In den Papierkorb verschoben')) await leave();
	}
	async function restore() {
		if (await action('/restore', 'POST', 'Wiederhergestellt')) await load();
	}

	// --- Spam / Kein Spam (Absender kommt auf die Sperr- bzw. Vertrauensliste) -----------------
	async function setSpam(spam: boolean) {
		if (!mail) return;
		busy = true;
		try {
			const res = await apiFetch<SpamMarkResult>(`${BASE}/inbox/spam`, {
				method: 'POST',
				body: JSON.stringify({ ids: [mail.id], spam, remember: true })
			});
			const more = res.changed > 1 ? ` (mit ${res.changed - 1} weiteren dieses Absenders)` : '';
			toast.success(
				spam
					? `In den Spam verschoben${more}${res.remembered ? ' – Absender gesperrt' : ''}`
					: `Kein Spam${more}${res.remembered ? ' – Absender gilt als vertrauenswürdig' : ''}`
			);
			void refreshNavBadges();
			if (spam) await leave(backHref.replace('&folder=spam', ''));
			else await load();
		} catch (e) {
			toast.error(errorText(e, 'Das hat nicht geklappt.'));
		} finally {
			busy = false;
		}
	}
	const SPAM_SOURCE_TEXT: Record<NonNullable<InboxDetail['spamSource']>, string> = {
		server: 'Der Mailserver hat diese Nachricht als Spam markiert.',
		rules: 'Die Spam-Erkennung hat diese Nachricht als Spam eingestuft.',
		blocklist: 'Der Absender steht auf der Sperrliste.',
		user: 'Diese Nachricht wurde als Spam markiert.'
	};

	// --- Zuordnen (nur „Nicht zugeordnet“, Verwaltung) ------------------------------------------
	let targets = $state<{ value: string; label: string }[]>([]);
	let target = $state<string | null>(null);
	$effect(() => {
		if (mail?.mailboxKey !== 'unassigned') return;
		untrack(async () => {
			try {
				const list = await apiFetch<{ key: string; name: string; address: string }[]>(
					`${BASE}/mailboxes/all`
				);
				targets = list.map((t) => ({ value: t.key, label: `${t.name} (${t.address})` }));
			} catch {
				targets = [];
			}
		});
	});
	async function assign() {
		if (!target) return;
		busy = true;
		try {
			const res = await apiFetch<{ visible: boolean }>(`${BASE}/inbox/${id}/assign`, {
				method: 'POST',
				body: JSON.stringify({ mailbox: target })
			});
			toast.success('Zugeordnet – die Empfänger*innen werden benachrichtigt');
			if (res.visible) await load();
			else await leave(`${BASE}?mailbox=unassigned`);
		} catch (e) {
			toast.error(errorText(e, 'Zuordnen nicht möglich.'));
		} finally {
			busy = false;
		}
	}
</script>

{#if !embedded}
	<PageTitle title={mail?.subject || 'Nachricht'} />
{/if}

<!-- Aktion in der Leiste: Text-Knopf, schmal nur als Symbol -->
{#snippet barButton(Icon: typeof Reply, text: string, run: () => void, destructive = false)}
	<Button
		variant="ghost"
		size="sm"
		class={cn(
			'text-muted-foreground hover:text-foreground',
			destructive && 'hover:text-destructive'
		)}
		onclick={run}
		disabled={busy}
		title={text}
	>
		<Icon class="size-4" />
		<span class="hidden sm:inline">{text}</span>
	</Button>
{/snippet}

<div class={cn('flex min-h-0 flex-col', embedded ? 'h-full' : 'space-y-4')}>
	{#if !embedded}
		<a
			href={backHref}
			class="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
		>
			<ArrowLeft class="size-4" />
			{backLabel}
		</a>
	{/if}

	{#if loading}
		<div class="p-6"><LoadingState label="Lädt …" rows={5} /></div>
	{:else if loadError || !mail}
		<div class="p-6">
			<ErrorState message={loadError || 'Nachricht nicht gefunden.'} onretry={load} />
		</div>
	{:else}
		{@const first = (mail.from.name ?? mail.from.address).split(/[\s@]/)[0]}
		{@const canAnswer = mail.canReply && !mail.deleted && !mail.spam}
		{@const mailId = mail.id}
		<!-- Aktionsleiste -->
		<div
			class={cn(
				'flex min-h-12 shrink-0 flex-wrap items-center gap-0.5 border-b bg-background/95 px-3 py-1.5 backdrop-blur',
				embedded ? 'sticky top-0 z-10' : 'rounded-lg border'
			)}
			role="toolbar"
			aria-label="Aktionen für die Nachricht"
		>
			{#if mail.deleted}
				{@render barButton(Undo2, 'Wiederherstellen', restore)}
			{:else}
				{#if !mail.spam}
					{@render barButton(
						Archive,
						mail.archived ? 'Aus dem Archiv' : 'Archivieren',
						toggleArchive
					)}
				{/if}
				{@render barButton(Trash2, 'Löschen', () => (confirmDelete = true), true)}
				{#if mail.spam}
					{@render barButton(ShieldCheck, 'Kein Spam', () => setSpam(false))}
				{:else}
					{@render barButton(ShieldAlert, 'Als Spam markieren', () => setSpam(true))}
				{/if}
				{#if !mail.spam && !mail.archived}
					<DropdownMenu.Root>
						<DropdownMenu.Trigger>
							{#snippet child({ props })}
								<Button
									{...props}
									variant="ghost"
									size="sm"
									class={cn(
										'text-muted-foreground hover:text-foreground',
										mail?.snoozedUntil && 'text-foreground'
									)}
									disabled={busy}
									title="Wiedervorlage"
								>
									<AlarmClock class="size-4" />
									<span class="hidden sm:inline">Wiedervorlage</span>
								</Button>
							{/snippet}
						</DropdownMenu.Trigger>
						<DropdownMenu.Content align="start" class="w-64">
							{#each snoozeOptions() as o (o.label)}
								<DropdownMenu.Item onSelect={() => snooze(o.until.toISOString())}>
									{o.label}
								</DropdownMenu.Item>
							{/each}
							{#if mail.snoozedUntil}
								<DropdownMenu.Separator />
								<DropdownMenu.Item onSelect={() => snooze(null)}>
									Wiedervorlage aufheben
								</DropdownMenu.Item>
							{/if}
						</DropdownMenu.Content>
					</DropdownMenu.Root>
				{/if}
				<Button
					variant="ghost"
					size="sm"
					class={cn(
						'text-muted-foreground hover:text-foreground',
						mail.starred && 'text-amber-500 hover:text-amber-500'
					)}
					onclick={toggleStar}
					disabled={busy}
					aria-pressed={mail.starred}
					title={mail.starred ? 'Markierung entfernen' : 'Markieren'}
				>
					<Star class={cn('size-4', mail.starred && 'fill-current')} />
					<span class="hidden sm:inline">Markieren</span>
				</Button>
			{/if}
			<span class="ml-auto flex items-center gap-1">
				{#if canAnswer}
					{#if oncompose}
						<Button size="sm" variant="outline" onclick={() => oncompose(`reply=${mailId}`)}>
							<Reply class="size-4" /> Antworten
						</Button>
					{:else}
						<Button size="sm" variant="outline" href={`${BASE}/new?reply=${mailId}`}>
							<Reply class="size-4" /> Antworten
						</Button>
					{/if}
				{/if}
				{#if !mail.deleted}
					<DropdownMenu.Root>
						<DropdownMenu.Trigger>
							{#snippet child({ props })}
								<Button {...props} variant="ghost" size="icon-sm" aria-label="Weitere Aktionen">
									<Ellipsis class="size-4" />
								</Button>
							{/snippet}
						</DropdownMenu.Trigger>
						<DropdownMenu.Content align="end" class="w-56">
							<DropdownMenu.Item onSelect={markUnread} disabled={busy}>
								<Mail class="size-4" /> Als ungelesen markieren
							</DropdownMenu.Item>
							{#if mail.mailboxKey !== 'unassigned' && !mail.spam}
								<DropdownMenu.Item onSelect={openMove} disabled={busy}>
									<FolderInput class="size-4" /> Verschieben nach …
								</DropdownMenu.Item>
							{/if}
							{#if cats.length}
								<DropdownMenu.Separator />
								<DropdownMenu.Label>Kategorie</DropdownMenu.Label>
								{#each cats as c (c.id)}
									<DropdownMenu.Item
										onSelect={() => setCategory(mail?.categoryId === c.id ? null : c.id)}
									>
										<span
											class="size-2 rounded-full"
											style:background-color={c.color}
											aria-hidden="true"
										></span>
										<span class="flex-1">{c.name}</span>
										{#if mail.categoryId === c.id}
											<Check class="size-4" />
										{/if}
									</DropdownMenu.Item>
								{/each}
							{/if}
						</DropdownMenu.Content>
					</DropdownMenu.Root>
				{/if}
				{#if embedded && onleave}
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label="Lesebereich schließen"
						onclick={onleave}
					>
						<X class="size-4" />
					</Button>
				{/if}
			</span>
		</div>

		<div class={cn('flex min-h-0 flex-1', !embedded && 'flex-col')}>
			<article
				class={cn('mx-auto w-full max-w-3xl min-w-0 space-y-5', embedded && 'flex-1 px-6 py-6')}
			>
				<!-- Betreff und Absender -->
				<header class="space-y-4">
					{#if embedded}
						<h2 class="text-2xl font-semibold tracking-tight break-words">
							{mail.subject || '(kein Betreff)'}
						</h2>
					{:else}
						<h1 class="text-2xl font-semibold tracking-tight break-words">
							{mail.subject || '(kein Betreff)'}
						</h1>
					{/if}
					<div class="flex items-start gap-3">
						<span
							class="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-medium text-muted-foreground"
							aria-hidden="true"
						>
							{initialsOf(mail.from.name ?? mail.from.address)}
						</span>
						<div class="min-w-0 flex-1 text-sm">
							<div class="flex flex-wrap items-baseline gap-x-2 gap-y-1">
								<span class="font-semibold">{mail.from.name ?? mail.from.address}</span>
								{#if mail.external}
									<span
										class="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-px text-[0.6875rem] font-medium text-amber-600 dark:text-amber-400"
									>
										<Globe class="size-3" aria-hidden="true" /> Extern
									</span>
								{/if}
								{#if mail.authResult === 'fail'}
									<Badge variant="warning" class="gap-1">
										<ShieldAlert class="size-3" /> Absender nicht bestätigt
									</Badge>
								{/if}
								<time
									class="ml-auto text-xs text-muted-foreground tabular-nums"
									datetime={mail.receivedAt}
								>
									{formatLongDate(mail.receivedAt)}
								</time>
							</div>
							<p class="truncate text-muted-foreground">
								{mail.from.address} → {mail.to.map((a) => a.name ?? a.address).join(', ') || '–'}
							</p>
							<button
								type="button"
								class="focus-ring mt-1 inline-flex items-center gap-1 rounded text-xs text-muted-foreground hover:text-foreground"
								aria-expanded={detailsOpen}
								onclick={() => (detailsOpen = !detailsOpen)}
							>
								<ChevronDown
									class={cn('size-3.5 transition-transform', detailsOpen && 'rotate-180')}
									aria-hidden="true"
								/>
								{detailsOpen ? 'Details ausblenden' : 'Details anzeigen'}
							</button>
							{#if detailsOpen}
								<dl
									class="mt-2 grid gap-x-4 gap-y-1 rounded-lg bg-muted/50 p-3 text-xs sm:grid-cols-[7rem_minmax(0,1fr)]"
								>
									<dt class="text-muted-foreground">Von</dt>
									<dd class="break-words">{label(mail.from)}</dd>
									<dt class="text-muted-foreground">An</dt>
									<dd class="break-words">{mail.to.map(label).join(', ') || '–'}</dd>
									{#if mail.cc.length}
										<dt class="text-muted-foreground">Cc</dt>
										<dd class="break-words">{mail.cc.map(label).join(', ')}</dd>
									{/if}
									{#if mail.replyTo && mail.replyTo !== mail.from.address}
										<dt class="text-muted-foreground">Antwort an</dt>
										<dd class="break-words">{mail.replyTo}</dd>
									{/if}
									<dt class="text-muted-foreground">Postfach</dt>
									<dd class="break-words">
										{mail.mailboxName}{mail.mailboxAddress ? ` (${mail.mailboxAddress})` : ''}
									</dd>
									{#if mail.folderPath.length}
										<dt class="text-muted-foreground">Ordner</dt>
										<dd class="break-words">{mail.folderPath.map((f) => f.name).join(' › ')}</dd>
									{/if}
								</dl>
							{/if}
						</div>
					</div>
				</header>

				{#if mail.mailboxKey === 'unassigned'}
					<div class="space-y-3 rounded-lg border p-4">
						<div class="space-y-1">
							<h3 class="font-semibold">Nicht zugeordnet</h3>
							<p class="text-sm text-muted-foreground">
								{mail.unassignedReason === 'ambiguous'
									? `Die Adresse ${mail.mailboxAddress} passt zu mehreren Personen (gleicher Name).`
									: `Zu ${mail.mailboxAddress || 'dieser Adresse'} gibt es kein Postfach.`}
								Ordne die Nachricht einem Postfach zu – die Berechtigten werden dann benachrichtigt.
							</p>
						</div>
						<div class="flex flex-wrap items-end gap-3">
							<div class="min-w-64 flex-1">
								<FormField label="Postfach" id="assign-target">
									<SelectField
										id="assign-target"
										label="Postfach"
										options={targets}
										bind:value={target}
										placeholder="Postfach wählen …"
									/>
								</FormField>
							</div>
							<Button onclick={assign} disabled={!target || busy}>
								<Send class="size-4" /> Zuordnen
							</Button>
						</div>
					</div>
				{/if}

				{#if mail.spam}
					{@const reasons = mail.spamReasons.filter((r) => r.points > 0 || r.code === 'blocked')}
					<Alert variant="warning">
						<ShieldAlert />
						<AlertDescription>
							<p>
								{SPAM_SOURCE_TEXT[mail.spamSource ?? 'server']} Links sind deaktiviert; Anhänge nur
								öffnen, wenn du den Absender kennst. Mit „Kein Spam“ kommt der Absender auf die
								Vertrauensliste.
							</p>
							{#if reasons.length && mail.spamSource !== 'user'}
								<ul class="mt-2 list-disc space-y-0.5 pl-5">
									{#each reasons as r (r.code)}
										<li>{r.label}</li>
									{/each}
								</ul>
							{/if}
							<p class="mt-2 text-xs">Spam wird nach 30 Tagen automatisch gelöscht.</p>
						</AlertDescription>
					</Alert>
				{/if}
				{#if mail.deleted}
					<Alert variant="info">
						<AlertDescription>
							Diese Nachricht liegt im Papierkorb und wird nach 30 Tagen gelöscht.
						</AlertDescription>
					</Alert>
				{/if}
				{#if mail.replies.length}
					<p class="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
						<Reply class="size-3.5" aria-hidden="true" />
						{#each mail.replies as r, i (r.messageId)}
							{i ? ' · ' : ''}
							<a class="underline hover:text-foreground" href={`${BASE}/${r.messageId}`}>
								{r.kind === 'reply' ? 'Beantwortet' : 'Weitergeleitet'} von {r.byName} am
								{formatDateTime(r.at)}
							</a>
						{/each}
					</p>
				{/if}
				{#if mail.authResult === 'fail'}
					<p class="text-xs text-warning" role="note">
						Der Mailserver konnte nicht bestätigen, dass die Nachricht wirklich von dieser Adresse
						stammt. Vorsicht bei Bitten um Geld, Passwörter oder Bankdaten.
					</p>
				{/if}
				{#if mail.truncated}
					<Alert variant="warning">
						<AlertDescription>
							Die Nachricht war zu groß und wurde nur teilweise übernommen. Die vollständige Mail
							liegt auf dem Mailserver.
						</AlertDescription>
					</Alert>
				{/if}
				{#if mail.blockedImages}
					<p class="text-xs text-muted-foreground">
						{mail.blockedImages === 1
							? 'Ein externes Bild wurde'
							: `${mail.blockedImages} externe Bilder wurden`}
						aus Datenschutzgründen nicht geladen.
					</p>
				{/if}

				<!-- Mail-HTML (serverseitig bereinigt) ohne Skripte und ohne Nachladen; Links öffnen in einem neuen Tab -->
				{#if mail.plainText !== null}
					<div class="text-sm leading-relaxed break-words whitespace-pre-wrap"
						>{mail.plainText}</div
					>
				{:else}
					<iframe
						title="Inhalt der Nachricht"
						srcdoc={mail.document}
						sandbox="allow-popups allow-popups-to-escape-sandbox"
						class="h-[55dvh] min-h-64 w-full resize-y rounded-lg bg-white"
					></iframe>
				{/if}

				{#if mail.attachments.length || mail.skippedAttachments.length}
					<section class="space-y-2" aria-label="Anhänge">
						<h3 class="flex items-center gap-1.5 text-sm font-medium text-muted-foreground">
							<Paperclip class="size-4" />
							{mail.attachments.length === 1 ? '1 Anhang' : `${mail.attachments.length} Anhänge`}
						</h3>
						<ul class="grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-2">
							{#each mail.attachments as a (a.id)}
								<li class="group flex items-center gap-3 rounded-lg border p-2.5 hover:bg-muted/50">
									<span
										class="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-[0.625rem] font-semibold text-muted-foreground uppercase"
										aria-hidden="true"
									>
										{a.filename.split('.').pop()?.slice(0, 4) || 'Datei'}
									</span>
									<span class="min-w-0 flex-1">
										<span class="block truncate text-sm font-medium" title={a.filename}>
											{a.filename}
										</span>
										<span class="text-xs text-muted-foreground tabular-nums"
											>{formatSize(a.size)}</span
										>
									</span>
									{#if viewable(a.contentType)}
										<Button
											variant="ghost"
											size="icon-sm"
											href={fileUrl(a.id, true)}
											target="_blank"
											rel="noopener"
											aria-label={`${a.filename} ansehen`}
										>
											<Eye class="size-4" />
										</Button>
									{/if}
									<Button
										variant="ghost"
										size="icon-sm"
										href={fileUrl(a.id)}
										download
										aria-label={`${a.filename} herunterladen`}
									>
										<Download class="size-4" />
									</Button>
								</li>
							{/each}
							{#each mail.skippedAttachments as s, i (s.filename + i)}
								<li class="flex items-center gap-3 rounded-lg border border-dashed p-2.5">
									<span class="min-w-0 flex-1">
										<span class="block truncate text-sm text-muted-foreground">{s.filename}</span>
										<span class="text-xs text-muted-foreground">nicht übernommen (Dateityp)</span>
									</span>
								</li>
							{/each}
						</ul>
					</section>
				{/if}

				<!-- Schnellantwort -->
				{#if canAnswer}
					<div class="flex flex-wrap gap-2">
						{#if oncompose}
							<button
								type="button"
								class="focus-ring flex h-10 min-w-48 flex-1 items-center rounded-lg border px-3 text-left text-sm text-muted-foreground hover:bg-muted/50"
								onclick={() => oncompose(`reply=${mailId}`)}
							>
								Antworten an {first} …
							</button>
						{:else}
							<a
								href={`${BASE}/new?reply=${mail.id}`}
								class="focus-ring flex h-10 min-w-48 flex-1 items-center rounded-lg border px-3 text-sm text-muted-foreground hover:bg-muted/50"
							>
								Antworten an {first} …
							</a>
						{/if}
						{#if recipientCount > 1}
							{#if oncompose}
								<Button
									variant="outline"
									class="h-10"
									onclick={() => oncompose(`reply=${mailId}&mode=reply-all`)}
								>
									<ReplyAll class="size-4" /> Allen antworten
								</Button>
							{:else}
								<Button
									variant="outline"
									class="h-10"
									href={`${BASE}/new?reply=${mail.id}&mode=reply-all`}
								>
									<ReplyAll class="size-4" /> Allen antworten
								</Button>
							{/if}
						{/if}
						{#if oncompose}
							<Button variant="outline" class="h-10" onclick={() => oncompose(`forward=${mailId}`)}>
								<Forward class="size-4" /> Weiterleiten
							</Button>
						{:else}
							<Button variant="outline" class="h-10" href={`${BASE}/new?forward=${mail.id}`}>
								<Forward class="size-4" /> Weiterleiten
							</Button>
						{/if}
					</div>
				{/if}

				{#if mail.thread.length}
					<section class="space-y-2 border-t pt-4" aria-label="Verlauf">
						<h3 class="text-sm font-medium text-muted-foreground">Verlauf</h3>
						<ol class="space-y-1">
							{#each mail.thread as t (t.direction + t.id)}
								<li>
									<a
										href={t.href}
										onclick={(e) => {
											if (onopen && t.direction === 'in' && !t.current) {
												e.preventDefault();
												onopen(t.id);
											}
										}}
										class={cn(
											'block rounded-lg px-3 py-2 text-sm hover:bg-muted/60',
											t.current && 'bg-muted',
											t.direction === 'out' && 'sm:ml-8'
										)}
										aria-current={t.current ? 'true' : undefined}
									>
										<span class="flex flex-wrap items-center justify-between gap-2">
											<span class="min-w-0 truncate font-medium">
												{#if t.direction === 'out'}
													<Send class="mr-1 inline size-3.5" aria-label="Gesendet" />
												{/if}
												{t.from}
											</span>
											<span class="text-xs text-muted-foreground tabular-nums">
												{formatDateTime(t.at)}
											</span>
										</span>
										<span class="block truncate text-xs text-muted-foreground">{t.snippet}</span>
									</a>
								</li>
							{/each}
						</ol>
					</section>
				{/if}
			</article>
			{#if embedded && sender}
				<!-- Kontaktspalte: Absender und seine letzten Mails -->
				<aside
					class="hidden w-72 shrink-0 space-y-6 border-l px-5 py-6 2xl:block"
					aria-label="Absender"
				>
					<div class="space-y-1 text-center">
						<span
							class="mx-auto flex size-14 items-center justify-center rounded-full bg-muted text-lg font-medium text-muted-foreground"
							aria-hidden="true"
						>
							{initialsOf(sender.name ?? sender.address)}
						</span>
						<p class="pt-2 font-semibold break-words">{sender.name ?? sender.address}</p>
						<p class="text-xs break-all text-muted-foreground">{sender.address}</p>
						{#if oncompose}
							<div class="pt-3">
								<Button
									variant="outline"
									size="sm"
									onclick={() => oncompose(`to=${encodeURIComponent(sender?.address ?? '')}`)}
								>
									<Mail class="size-4" /> Mail
								</Button>
							</div>
						{/if}
					</div>
					<section class="space-y-2" aria-labelledby="sender-recent">
						<h3 id="sender-recent" class="text-xs font-medium text-muted-foreground"
							>Letzte Mails</h3
						>
						{#if !sender.recent.length}
							<p class="text-sm text-muted-foreground">Noch keine anderen Mails.</p>
						{:else}
							<ul class="space-y-0.5">
								{#each sender.recent as r (r.id)}
									<li>
										<button
											type="button"
											class="focus-ring w-full rounded-md px-2 py-1.5 text-left hover:bg-muted/60"
											onclick={() => (onopen ? onopen(r.id) : goto(`${BASE}/inbox/${r.id}`))}
										>
											<span class="block truncate text-sm">{r.subject || '(kein Betreff)'}</span>
											<span class="block text-xs text-muted-foreground">
												{formatShortDate(r.receivedAt)}
											</span>
										</button>
									</li>
								{/each}
							</ul>
						{/if}
					</section>
				</aside>
			{/if}
		</div>
	{/if}
</div>

<ConfirmDialog
	bind:open={confirmDelete}
	title="In den Papierkorb?"
	description={mail && mail.mailboxKey !== 'unassigned' && !mail.mailboxKey.startsWith('personal:')
		? 'Das Postfach wird gemeinsam genutzt – die Nachricht verschwindet für alle. Sie lässt sich 30 Tage lang aus dem Papierkorb wiederherstellen.'
		: 'Die Nachricht lässt sich 30 Tage lang aus dem Papierkorb wiederherstellen.'}
	confirmLabel="In den Papierkorb"
	destructive
	onconfirm={remove}
/>

<MoveToFolderDialog
	bind:open={moveOpen}
	mailbox={moveBox}
	current={mail?.folderId ?? null}
	onpick={(id) => void moveTo(id)}
/>
