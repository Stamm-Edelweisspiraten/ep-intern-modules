<script lang="ts">
	import AlarmClock from '@lucide/svelte/icons/alarm-clock';
	import Archive from '@lucide/svelte/icons/archive';
	import ArrowUpDown from '@lucide/svelte/icons/arrow-up-down';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import Ellipsis from '@lucide/svelte/icons/ellipsis';
	import FileText from '@lucide/svelte/icons/file-text';
	import Folder from '@lucide/svelte/icons/folder';
	import FolderInput from '@lucide/svelte/icons/folder-input';
	import FolderPlus from '@lucide/svelte/icons/folder-plus';
	import Globe from '@lucide/svelte/icons/globe';
	import History from '@lucide/svelte/icons/history';
	import Inbox from '@lucide/svelte/icons/inbox';
	import Info from '@lucide/svelte/icons/info';
	import Keyboard from '@lucide/svelte/icons/keyboard';
	import Layers from '@lucide/svelte/icons/layers';
	import Mail from '@lucide/svelte/icons/mail';
	import MailOpen from '@lucide/svelte/icons/mail-open';
	import Menu from '@lucide/svelte/icons/menu';
	import Paperclip from '@lucide/svelte/icons/paperclip';
	import Pencil from '@lucide/svelte/icons/pencil';
	import Plus from '@lucide/svelte/icons/plus';
	import RefreshCw from '@lucide/svelte/icons/refresh-cw';
	import Reply from '@lucide/svelte/icons/reply';
	import Search from '@lucide/svelte/icons/search';
	import Send from '@lucide/svelte/icons/send';
	import Settings from '@lucide/svelte/icons/settings';
	import ShieldAlert from '@lucide/svelte/icons/shield-alert';
	import ShieldCheck from '@lucide/svelte/icons/shield-check';
	import SquarePen from '@lucide/svelte/icons/square-pen';
	import Star from '@lucide/svelte/icons/star';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import Undo2 from '@lucide/svelte/icons/undo-2';
	import User from '@lucide/svelte/icons/user';
	import Users from '@lucide/svelte/icons/users';
	import X from '@lucide/svelte/icons/x';
	import { type Component, onMount, untrack } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { goto, replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import {
		ConfirmDialog,
		DataTable,
		ErrorState,
		LoadingState,
		PageTitle,
		toastWithUndo
	} from '$lib/components/layout';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { Checkbox } from '$lib/components/ui/checkbox';
	import * as ContextMenu from '$lib/components/ui/context-menu';
	import * as Dialog from '$lib/components/ui/dialog';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
	import { Input } from '$lib/components/ui/input';
	import * as Sheet from '$lib/components/ui/sheet';
	import * as Table from '$lib/components/ui/table';
	import * as Tabs from '$lib/components/ui/tabs';
	import { apiFetch, can } from '$lib/sdk/client';
	import { refreshNavBadges } from '$lib/sdk/client/nav-badges.svelte';
	import { cn } from '$lib/utils';
	import { descendantIds, folderDepth, folderPath } from '../folders';
	import {
		ALL_MAILBOXES,
		type BulkAction,
		type InboxFolder,
		type InboxListResponse,
		type InboxSummary,
		MAX_FOLDER_DEPTH,
		type MailboxesResponse,
		type MailboxInfo,
		type MailboxSentItem,
		type MailboxSentResponse,
		MESSAGE_STATUS_LABELS,
		type MessageDraft,
		type MessageStatus,
		type MoveMailsResult,
		type PollResult,
		type SpamMarkResult
	} from '../schemas';
	import CategoriesDialog from './CategoriesDialog.svelte';
	import ColumnResizer from './ColumnResizer.svelte';
	import ComposePage from './ComposePage.svelte';
	import FolderDetailsDialog from './FolderDetailsDialog.svelte';
	import FolderDialog from './FolderDialog.svelte';
	import {
		BASE,
		errorText,
		type FolderAction,
		formatDateTime,
		formatShortDate,
		initialsOf
	} from './helpers';
	import InboxMessagePage from './InboxMessagePage.svelte';
	import { inboxDrag, MAIL_DRAG_MIME, setDragGhost } from './inbox-drag.svelte';
	import { INBOX_KEY_HELP, inboxKeyAction } from './inbox-keys';
	import MailboxTree from './MailboxTree.svelte';
	import MoveToFolderDialog from './MoveToFolderDialog.svelte';
	import SpamRulesDialog from './SpamRulesDialog.svelte';

	const PAGE_SIZE = 50;
	const SYSTEM_LABELS: Record<string, string> = {
		inbox: 'Posteingang',
		sent: 'Gesendet',
		spam: 'Spam',
		trash: 'Papierkorb',
		archive: 'Archiv',
		drafts: 'Entwürfe'
	};
	const statusVariant = (s: MessageStatus) =>
		s === 'done'
			? 'success'
			: s === 'sending'
				? 'info'
				: s === 'partial'
					? 'warning'
					: 'destructive';
	const nachrichten = (n: number) => (n === 1 ? '1 Nachricht' : `${n} Nachrichten`);

	const permissions = $derived((page.data.permissions ?? []) as string[]);
	const canSettings = $derived(can(permissions, 'messages.settings.manage'));
	const canMailboxes = $derived(can(permissions, 'messages.mailbox.manage'));

	let boxes = $state<MailboxesResponse | null>(null);
	let boxesError = $state('');
	/** Postfach-Schlüssel oder `all` = alle Posteingänge */
	let mailbox = $state<string | null>(null);
	/** Zuletzt gewähltes einzelnes Postfach (Ordner, Gesendet, „Posteingang“ in der Seitenleiste) */
	let lastBox = $state<string | null>(null);
	/** `inbox`, `sent`, `spam`, `trash`, `archive`, `drafts` oder Ordner-ID */
	let view = $state('inbox');
	/** Nur Mails dieser Kategorie */
	let category = $state<string | null>(null);
	let sort = $state<'desc' | 'asc'>('desc');
	let drafts = $state<MessageDraft[]>([]);
	let filter = $state<'all' | 'unread'>('all');
	let searchText = $state('');
	let query = $state('');
	let offset = $state(0);

	let items = $state<InboxSummary[]>([]);
	/** Ansicht „Gesendet“: von der Adresse des Postfachs gesendete Nachrichten */
	let sentItems = $state<MailboxSentItem[]>([]);
	let total = $state(0);
	let loading = $state(true);
	let listError = $state('');
	let polling = $state(false);
	let selected = $state<string[]>([]);
	let treeOpen = $state(false);

	/** Touch-Geräte: kein Drag & Drop (Long-Press öffnet das Kontextmenü) */
	let isCoarse = $state(false);
	/** Breite Ansicht (xl): Lesebereich als dritte Spalte statt eigener Seite */
	let wide = $state(false);
	onMount(() => {
		const watch = (query: string, set: (on: boolean) => void) => {
			const mq = window.matchMedia(query);
			const update = () => set(mq.matches);
			update();
			mq.addEventListener('change', update);
			return () => mq.removeEventListener('change', update);
		};
		const offs = [
			watch('(pointer: coarse)', (on) => (isCoarse = on)),
			watch('(min-width: 80rem)', (on) => (wide = on))
		];
		return () => {
			for (const off of offs) off();
		};
	});

	// ---------- Spaltenbreiten und aufgeklappte Postfächer (je Person und Gerät gemerkt) ----------

	const SIDE_DEFAULT = 240;
	/** 24rem bzw. 28rem ab 2xl wie zuvor per Klasse */
	const listDefault = () => (innerWidth >= 1536 ? 448 : 384);
	const PANE_MIN = 400;
	const layoutKey = $derived(
		`messages:inbox-layout:${(page.data.user as { id?: string } | null | undefined)?.id ?? ''}`
	);
	let innerWidth = $state(1440);
	/** `null` = Standardbreite */
	let sideWidth = $state<number | null>(null);
	let listWidth = $state<number | null>(null);
	/** Postfach-Schlüssel → aufgeklappt? Ohne Eintrag: aufgeklappt, wenn gewählt */
	let boxExpanded = $state<Record<string, boolean>>({});
	const sideMax = $derived(Math.max(180, Math.min(480, innerWidth - 280 - PANE_MIN)));
	const listMax = $derived(Math.max(280, innerWidth - (sideWidth ?? SIDE_DEFAULT) - PANE_MIN));
	/** Gespeicherte Breite, an ein kleineres Fenster angepasst */
	const sideW = $derived(sideWidth === null ? null : Math.min(Math.max(sideWidth, 180), sideMax));
	const listW = $derived(listWidth === null ? null : Math.min(Math.max(listWidth, 280), listMax));

	onMount(() => {
		try {
			const saved = JSON.parse(localStorage.getItem(layoutKey) ?? 'null') as {
				side?: unknown;
				list?: unknown;
				boxes?: unknown;
			} | null;
			const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
			sideWidth = num(saved?.side);
			listWidth = num(saved?.list);
			if (saved?.boxes && typeof saved.boxes === 'object') {
				boxExpanded = Object.fromEntries(
					Object.entries(saved.boxes).filter(
						(e): e is [string, boolean] => typeof e[1] === 'boolean'
					)
				);
			}
		} catch {
			// Speicher nicht verfügbar – Standard
		}
	});
	function saveLayout() {
		try {
			localStorage.setItem(
				layoutKey,
				JSON.stringify({ side: sideWidth, list: listWidth, boxes: boxExpanded })
			);
		} catch {
			// egal
		}
	}
	const isBoxOpen = (key: string) => boxExpanded[key] ?? key === sideBox?.key;
	function toggleBox(key: string) {
		boxExpanded = { ...boxExpanded, [key]: !isBoxOpen(key) };
		saveLayout();
	}

	// ---------- Lesebereich (dritte Spalte) ----------

	/** Geöffnete Mail im Lesebereich */
	let reading = $state<string | null>(null);
	/** Schreiben im Lesebereich: Abfrage wie `/new?…` (`''` = neue Nachricht) */
	let composeQuery = $state<string | null>(null);
	/** Tastatur-Cursor in der Liste */
	let cursor = $state<string | null>(null);
	let keysOpen = $state(false);
	let searchInput = $state<HTMLInputElement | null>(null);
	const paneOpen = $derived(wide && (reading !== null || composeQuery !== null));
	/** „Neue Nachricht“: breit im Lesebereich statt eigener Seite */
	function newMail(e: MouseEvent) {
		if (!wide) return;
		e.preventDefault();
		compose('');
	}

	function setMailParam(id: string | null) {
		const url = new URL(location.href);
		if (id) url.searchParams.set('mail', id);
		else url.searchParams.delete('mail');
		replaceState(url, page.state);
	}
	function closePane() {
		reading = null;
		composeQuery = null;
		setMailParam(null);
	}
	/** Mail öffnen: breit im Lesebereich, sonst als eigene Seite */
	function open(id: string) {
		cursor = id;
		if (!wide) {
			void goto(`${BASE}/inbox/${id}`);
			return;
		}
		composeQuery = null;
		reading = id;
		setMailParam(id);
	}
	/** Schreiben: breit im Lesebereich, sonst als eigene Seite */
	function compose(query: string) {
		if (!wide) {
			void goto(`${BASE}/new${query ? `?${query}` : ''}`);
			return;
		}
		reading = null;
		setMailParam(null);
		composeQuery = query;
	}

	const current = $derived(boxes?.mailboxes.find((b) => b.key === mailbox) ?? null);
	const currentFolder = $derived(current?.folders.find((f) => f.id === view) ?? null);
	/** Ungelesene im gezeigten Ordner (Kopf der Liste) */
	const unreadHere = $derived(
		currentFolder ? currentFolder.unread : view === 'inbox' ? (current?.inboxUnread ?? 0) : 0
	);
	const path = $derived(current && currentFolder ? folderPath(current.folders, view) : []);
	const categories = $derived(boxes?.categories ?? []);
	const currentCategory = $derived(categories.find((c) => c.id === category) ?? null);
	const viewLabel = $derived(
		currentCategory?.name ??
			currentFolder?.name ??
			(mailbox === ALL_MAILBOXES && view === 'inbox'
				? 'Alle Posteingänge'
				: (SYSTEM_LABELS[view] ?? 'Posteingang'))
	);
	/** Das einzelne Postfach der Seitenleiste (bei „Alle Posteingänge“ das zuletzt gewählte) */
	const sideBox = $derived(
		boxes?.mailboxes.find((b) => b.key === (mailbox === ALL_MAILBOXES ? lastBox : mailbox)) ?? null
	);
	const allUnread = $derived(
		(boxes?.mailboxes ?? [])
			.filter((b) => b.kind !== 'unassigned')
			.reduce((n, b) => n + b.inboxUnread, 0)
	);
	const showSent = $derived(view === 'sent');
	const showDrafts = $derived(view === 'drafts');
	const isFolderView = $derived(view === 'inbox' || currentFolder !== null);
	/** Einsortieren: nicht in „Nicht zugeordnet“, Spam, Papierkorb, Gesendet */
	const canSort = $derived(!!current && current.kind !== 'unassigned' && isFolderView);
	const selectedSet = $derived(new Set(selected));
	const selectedItems = $derived(items.filter((m) => selectedSet.has(m.id)));
	const allSelected = $derived(items.length > 0 && items.every((m) => selectedSet.has(m.id)));

	const isView = (v: string | null): v is string => !!v && /^[A-Za-z0-9-]{1,100}$/.test(v);

	/** Postfächer laden; wählt beim ersten Mal Postfach und Ordner aus der URL bzw. das erste Postfach */
	async function loadBoxes() {
		try {
			const res = await apiFetch<MailboxesResponse>(`${BASE}/mailboxes`);
			boxes = res;
			boxesError = '';
			const keys = res.mailboxes.map((b) => b.key);
			const first = untrack(() => mailbox) === null;
			const params = new URLSearchParams(location.search);
			const wanted = untrack(() => mailbox) ?? params.get('mailbox');
			const next =
				wanted === ALL_MAILBOXES || (wanted && keys.includes(wanted)) ? wanted : (keys[0] ?? null);
			if (next && next !== ALL_MAILBOXES) lastBox = next;
			else if (!untrack(() => lastBox)) {
				lastBox = res.mailboxes.find((b) => b.kind !== 'unassigned')?.key ?? keys[0] ?? null;
			}
			if (first) {
				const v = params.get('folder');
				if (isView(v)) view = v;
				const c = params.get('category');
				if (isView(c)) category = c;
				const m = params.get('mail');
				if (m && isView(m) && untrack(() => wide)) reading = m;
			}
			// Ordner inzwischen gelöscht (auch von jemand anderem) → Posteingang
			const box = res.mailboxes.find((b) => b.key === next);
			const v = untrack(() => view);
			if (box && !SYSTEM_LABELS[v] && !box.folders.some((f) => f.id === v)) view = 'inbox';
			if (box?.kind === 'unassigned' && untrack(() => view) === 'sent') view = 'inbox';
			if (next !== untrack(() => mailbox)) mailbox = next;
			if (!next) loading = false;
		} catch (e) {
			boxesError = errorText(e, 'Die Postfächer konnten nicht geladen werden.');
			loading = false;
		}
	}

	let inFlight = false;
	/** Liste laden; liest selbst keinen reaktiven Zustand (Aufruf aus `$effect` mit `untrack`) */
	async function loadList(
		key: string,
		v: string,
		f: 'all' | 'unread',
		q: string,
		at: number,
		silent = false,
		cat: string | null = null,
		order: 'desc' | 'asc' = 'desc',
		sentBox: string | null = null
	): Promise<void> {
		if (inFlight) return;
		inFlight = true;
		if (!silent) loading = true;
		try {
			const params = new URLSearchParams({
				mailbox: key,
				limit: String(PAGE_SIZE),
				offset: String(at),
				sort: order
			});
			if (q) params.set('search', q);
			if (v === 'drafts') {
				drafts = await apiFetch<MessageDraft[]>(`${BASE}/drafts`);
				items = [];
				sentItems = [];
				total = drafts.length;
			} else if (v === 'sent') {
				// „Gesendet“ gibt es je Postfach (bei „Alle Posteingänge“ das zuletzt gewählte)
				if (key === ALL_MAILBOXES) params.set('mailbox', sentBox ?? '');
				params.delete('sort');
				const res = await apiFetch<MailboxSentResponse>(`${BASE}/mailboxes/sent?${params}`);
				sentItems = res.items;
				items = [];
				total = res.total;
			} else {
				if (v === 'spam' || v === 'trash' || v === 'archive') params.set('filter', v);
				else {
					params.set('filter', f);
					params.set('folder', v);
				}
				if (cat) params.set('category', cat);
				const res = await apiFetch<InboxListResponse>(`${BASE}/inbox?${params}`);
				items = res.items;
				sentItems = [];
				total = res.total;
			}
			// Auswahl nur behalten, soweit die Mails noch da sind
			const ids = new Set(items.map((m) => m.id));
			if (untrack(() => selected).some((id) => !ids.has(id))) {
				selected = untrack(() => selected).filter((id) => ids.has(id));
			}
			listError = '';
		} catch (e) {
			listError = errorText(e, 'Die Nachrichten konnten nicht geladen werden.');
		} finally {
			inFlight = false;
			loading = false;
		}
	}

	void loadBoxes();
	// Der Server gleicht beim Öffnen sofort ab – kurz danach still nachladen
	setTimeout(() => void refresh(), 6000);

	// Postfach, Ordner, Filter, Suche oder Seite geändert → Liste neu laden und Ort in der URL merken
	$effect(() => {
		const key = mailbox;
		const v = view;
		const f = filter;
		const q = query;
		const at = offset;
		const cat = category;
		const order = sort;
		if (!key) return;
		untrack(() => {
			const url = new URL(location.href);
			const folderParam = v === 'inbox' ? null : v;
			if (
				url.searchParams.get('mailbox') !== key ||
				url.searchParams.get('folder') !== folderParam ||
				url.searchParams.get('category') !== cat
			) {
				url.searchParams.set('mailbox', key);
				if (folderParam) url.searchParams.set('folder', folderParam);
				else url.searchParams.delete('folder');
				if (cat) url.searchParams.set('category', cat);
				else url.searchParams.delete('category');
				replaceState(url, page.state);
			}
			void loadList(key, v, f, q, at, false, cat, order, lastBox);
		});
	});

	// Suche mit kurzer Verzögerung
	$effect(() => {
		const q = searchText.trim();
		const t = setTimeout(() => {
			if (q !== untrack(() => query)) {
				query = q;
				offset = 0;
			}
		}, 300);
		return () => clearTimeout(t);
	});

	// Neue Mails: jede Minute still aktualisieren (nur im sichtbaren Tab)
	$effect(() => {
		const t = setInterval(() => {
			if (document.hidden) return;
			untrack(() => void refresh());
		}, 60_000);
		return () => clearInterval(t);
	});

	/** Nach Änderungen: Postfächer (Zähler, Ordner), Liste und Seitenleiste still nachladen */
	async function refresh() {
		await loadBoxes();
		void refreshNavBadges();
		const key = untrack(() => mailbox);
		if (key) {
			await loadList(
				key,
				untrack(() => view),
				untrack(() => filter),
				untrack(() => query),
				untrack(() => offset),
				true,
				untrack(() => category),
				untrack(() => sort),
				untrack(() => lastBox)
			);
		}
	}

	function select(key: string, v: string) {
		treeOpen = false;
		if (key === mailbox && v === view && !category) return;
		if (key !== ALL_MAILBOXES) lastBox = key;
		mailbox = key;
		view = v;
		category = null;
		offset = 0;
		selected = [];
		if (v !== 'inbox' && !current?.folders.some((f) => f.id === v)) filter = 'all';
	}
	/** Nur Mails einer Kategorie (im gewählten Postfach bzw. allen Posteingängen) */
	function selectCategory(id: string) {
		treeOpen = false;
		category = category === id ? null : id;
		view = 'inbox';
		offset = 0;
		selected = [];
	}
	let categoriesOpen = $state(false);
	async function deleteDraft(id: string) {
		try {
			await apiFetch(`${BASE}/drafts/${id}`, { method: 'DELETE' });
			toast.success('Entwurf gelöscht');
		} catch (e) {
			toast.error(errorText(e, 'Löschen nicht möglich.'));
		}
		await refresh();
	}
	/** Ansicht der Seitenleiste (Entwürfe, Gesendet, Archiv, Spam, Papierkorb) im gewählten Postfach bzw. allen */
	function openView(v: string) {
		treeOpen = false;
		category = null;
		filter = 'all';
		offset = 0;
		selected = [];
		view = v;
		if (!mailbox) mailbox = lastBox;
	}

	async function pollNow() {
		polling = true;
		try {
			const res = await apiFetch<PollResult>(`${BASE}/inbox/poll`, { method: 'POST' });
			toast.success(res.message);
			await refresh();
		} catch (e) {
			toast.error(errorText(e, 'Der Abruf ist fehlgeschlagen.'));
		} finally {
			polling = false;
		}
	}

	// ---------- Tastaturkürzel ----------

	/** Mail unter dem Cursor (sonst die geöffnete) */
	const focusId = () => cursor ?? reading;
	function step(delta: number) {
		if (!items.length) return;
		const at = items.findIndex((m) => m.id === focusId());
		const next = items[Math.min(items.length - 1, Math.max(0, at < 0 ? 0 : at + delta))]!;
		cursor = next.id;
		document.querySelector(`[data-mail-id="${next.id}"]`)?.scrollIntoView({ block: 'nearest' });
		if (reading) open(next.id);
	}
	function onKeydown(e: KeyboardEvent) {
		if (showSent || document.querySelector('[role="dialog"], [role="menu"]')) return;
		const action = inboxKeyAction(e, e.target);
		if (!action) return;
		const id = focusId();
		const targets = selected.length ? selected.slice() : id ? [id] : [];
		const run: Record<typeof action, () => void> = {
			next: () => step(1),
			prev: () => step(-1),
			open: () => id && open(id),
			reply: () => id && compose(`reply=${id}`),
			'reply-all': () => id && compose(`reply=${id}&mode=reply-all`),
			forward: () => id && compose(`forward=${id}`),
			compose: () => compose(''),
			'toggle-read': () => {
				const m = items.find((i) => i.id === id);
				if (m && view !== 'trash') void bulk(m.read ? 'unread' : 'read', targets);
			},
			delete: () => targets.length && void bulk(view === 'trash' ? 'restore' : 'delete', targets),
			spam: () => targets.length && view !== 'trash' && void markSpam(targets, view !== 'spam'),
			select: () => id && setSelected(id, !selectedSet.has(id)),
			search: () => searchInput?.focus(),
			close: () => {
				if (paneOpen) closePane();
				else selected = [];
			},
			help: () => (keysOpen = true)
		};
		e.preventDefault();
		run[action]();
	}
	const folderName = (box: MailboxInfo, id: string | null) =>
		id ? (box.folders.find((f) => f.id === id)?.name ?? 'Ordner') : 'Posteingang';

	// ---------- Auswahl und Sammelaktionen ----------

	function setSelected(id: string, on: boolean) {
		selected = on ? [...new Set([...selected, id])] : selected.filter((s) => s !== id);
	}
	function setAll(on: boolean) {
		selected = on ? items.map((m) => m.id) : [];
	}

	async function bulk(action: BulkAction, ids: string[]) {
		if (!ids.length) return;
		try {
			await apiFetch(`${BASE}/inbox/bulk`, {
				method: 'POST',
				body: JSON.stringify({ ids, action })
			});
			selected = [];
			if ((action === 'delete' || action === 'restore') && reading && ids.includes(reading)) {
				closePane();
			}
			if (action === 'delete') {
				toastWithUndo({
					message: `${nachrichten(ids.length)} in den Papierkorb verschoben`,
					undo: () =>
						apiFetch(`${BASE}/inbox/bulk`, {
							method: 'POST',
							body: JSON.stringify({ ids, action: 'restore' })
						}),
					onundone: refresh
				});
			} else if (action === 'restore') {
				toast.success(`${nachrichten(ids.length)} wiederhergestellt`);
			} else {
				toast.success(action === 'read' ? 'Als gelesen markiert' : 'Als ungelesen markiert');
			}
		} catch (e) {
			toast.error(errorText(e, 'Das hat nicht geklappt.'));
		}
		await refresh();
	}

	// ---------- Spam / Kein Spam (Absender kommt auf die Sperr- bzw. Vertrauensliste) ----------

	let spamRulesOpen = $state(false);
	async function markSpam(ids: string[], spam: boolean) {
		if (!ids.length) return;
		try {
			const res = await apiFetch<SpamMarkResult>(`${BASE}/inbox/spam`, {
				method: 'POST',
				body: JSON.stringify({ ids, spam, remember: true })
			});
			selected = [];
			if (reading && ids.includes(reading)) closePane();
			const extra = res.changed - ids.length;
			toast.success(
				`${nachrichten(ids.length)} ${spam ? 'in den Spam verschoben' : 'als kein Spam markiert'}${
					extra > 0 ? ` (dazu ${nachrichten(extra)} derselben Absender)` : ''
				}`,
				{
					description: res.remembered
						? spam
							? 'Neue Mails dieser Absender landen direkt im Spam.'
							: 'Diese Absender gelten jetzt als vertrauenswürdig.'
						: undefined
				}
			);
			void refreshNavBadges();
		} catch (e) {
			toast.error(errorText(e, 'Das hat nicht geklappt.'));
		}
		await refresh();
	}

	// ---------- Verschieben ----------

	async function moveMails(boxKey: string, ids: string[], folderId: string | null) {
		const box = boxes?.mailboxes.find((b) => b.key === boxKey);
		if (!box || !ids.length) return;
		try {
			const res = await apiFetch<MoveMailsResult>(`${BASE}/inbox/move`, {
				method: 'POST',
				body: JSON.stringify({ ids, folderId })
			});
			selected = [];
			toastWithUndo({
				message: `${nachrichten(res.moved)} nach „${folderName(box, folderId)}“ verschoben`,
				undo: async () => {
					// Jede Mail zurück an ihren alten Ort (gruppiert nach Ordner)
					const back = new Map<string | null, string[]>();
					for (const p of res.previous)
						back.set(p.folderId, [...(back.get(p.folderId) ?? []), p.id]);
					for (const [target, list] of back) {
						await apiFetch(`${BASE}/inbox/move`, {
							method: 'POST',
							body: JSON.stringify({ ids: list, folderId: target })
						});
					}
				},
				onundone: refresh
			});
		} catch (e) {
			toast.error(errorText(e, 'Verschieben nicht möglich.'));
		}
		await refresh();
	}

	async function moveFolder(boxKey: string, folderId: string, parentId: string | null) {
		const box = boxes?.mailboxes.find((b) => b.key === boxKey);
		const folder = box?.folders.find((f) => f.id === folderId);
		if (!box || !folder) return;
		const before = folder.parentId;
		const patch = (target: string | null) =>
			apiFetch(`${BASE}/folders/${folderId}`, {
				method: 'PATCH',
				body: JSON.stringify({ parentId: target })
			});
		try {
			await patch(parentId);
			toastWithUndo({
				message: `„${folder.name}“ nach „${parentId ? folderName(box, parentId) : 'oberste Ebene'}“ verschoben`,
				undo: () => patch(before),
				onundone: refresh
			});
		} catch (e) {
			toast.error(errorText(e, 'Verschieben nicht möglich.'));
		}
		await refresh();
	}

	// ---------- Ordner-Dialoge ----------

	let folderDialog = $state<{
		open: boolean;
		mode: 'create' | 'rename';
		box: MailboxInfo | null;
		parentId: string | null;
		folder: InboxFolder | null;
	}>({ open: false, mode: 'create', box: null, parentId: null, folder: null });

	let moveDialog = $state<{
		open: boolean;
		box: MailboxInfo | null;
		ids: string[];
		folder: InboxFolder | null;
		current: string | null;
	}>({ open: false, box: null, ids: [], folder: null, current: null });

	let deleteDialog = $state<{
		open: boolean;
		box: MailboxInfo | null;
		folder: InboxFolder | null;
		description: string;
	}>({ open: false, box: null, folder: null, description: '' });

	let detailsDialog = $state<{ open: boolean; mailbox: string | null; folderId: string | null }>({
		open: false,
		mailbox: null,
		folderId: null
	});

	function onFolderAction(action: FolderAction, box: MailboxInfo, folder: InboxFolder | null) {
		treeOpen = false;
		if (action === 'details') {
			detailsDialog = { open: true, mailbox: box.key, folderId: folder?.id ?? null };
		} else if (action === 'create') {
			folderDialog = {
				open: true,
				mode: 'create',
				box,
				parentId: folder?.id ?? null,
				folder: null
			};
		} else if (action === 'rename' && folder) {
			folderDialog = { open: true, mode: 'rename', box, parentId: null, folder };
		} else if (action === 'move' && folder) {
			moveDialog = { open: true, box, ids: [], folder, current: folder.parentId };
		} else if (action === 'delete' && folder) {
			const ids = [folder.id, ...descendantIds(box.folders, folder.id)];
			const mails = box.folders.filter((f) => ids.includes(f.id)).reduce((n, f) => n + f.total, 0);
			const subs = ids.length - 1;
			deleteDialog = {
				open: true,
				box,
				folder,
				description:
					(subs
						? `Der Ordner und ${subs === 1 ? 'sein Unterordner werden' : `seine ${subs} Unterordner werden`} entfernt.`
						: 'Der Ordner wird entfernt.') +
					(mails
						? ` ${nachrichten(mails)} darin ${mails === 1 ? 'landet' : 'landen'} wieder im Posteingang – es geht nichts verloren.`
						: '') +
					(box.shared ? ' Das gilt für alle mit Zugriff auf das Postfach.' : '')
			};
		}
	}

	async function deleteFolder() {
		const { box, folder } = deleteDialog;
		if (!box || !folder) return;
		const gone = new Set([folder.id, ...descendantIds(box.folders, folder.id)]);
		try {
			const res = await apiFetch<{ movedMessages: number }>(`${BASE}/folders/${folder.id}`, {
				method: 'DELETE'
			});
			toast.success(
				res.movedMessages
					? `Ordner gelöscht · ${nachrichten(res.movedMessages)} im Posteingang`
					: 'Ordner gelöscht'
			);
			if (mailbox === box.key && gone.has(view)) {
				view = 'inbox';
				offset = 0;
			}
		} catch (e) {
			toast.error(errorText(e, 'Löschen nicht möglich.'));
		}
		await refresh();
	}

	function openMoveMails(ids: string[]) {
		if (!current || !ids.length) return;
		const folders = new Set(items.filter((m) => ids.includes(m.id)).map((m) => m.folderId));
		moveDialog = {
			open: true,
			box: current,
			ids,
			folder: null,
			current: folders.size === 1 ? ([...folders][0] ?? null) : '__mixed__'
		};
	}

	function onMovePick(target: string | null) {
		const { box, ids, folder } = moveDialog;
		if (!box) return;
		if (folder) void moveFolder(box.key, folder.id, target);
		else void moveMails(box.key, ids, target);
	}

	// ---------- Drag & Drop der Zeilen ----------

	function onRowDragStart(e: DragEvent, m: InboxSummary) {
		if (!canSort || isCoarse || !e.dataTransfer || !current) return;
		const ids = selectedSet.has(m.id) ? selected.slice() : [m.id];
		inboxDrag.current = { kind: 'mails', mailbox: current.key, ids };
		e.dataTransfer.setData(MAIL_DRAG_MIME, JSON.stringify({ mailbox: current.key, ids }));
		e.dataTransfer.effectAllowed = 'move';
		setDragGhost(e, nachrichten(ids.length));
	}
	function onRowDragEnd() {
		inboxDrag.current = null;
	}

	// ---------- Kontextmenü der Zeilen (und „…“ im Ordnerkopf) ----------

	interface MenuEntry {
		key: string;
		label: string;
		icon: Component;
		run: () => void;
		destructive?: boolean;
		separator?: boolean;
	}

	let ctxOpen = $state(false);
	let ctxPending: string | null = null;
	let ctxTitle = $state<string | null>(null);
	let ctxEntries = $state<MenuEntry[]>([]);

	function mailEntries(targets: InboxSummary[]): MenuEntry[] {
		const ids = targets.map((m) => m.id);
		const close = (fn: () => void) => () => {
			ctxOpen = false;
			fn();
		};
		const entries: MenuEntry[] = [];
		if (targets.length === 1) {
			entries.push({
				key: 'open',
				label: 'Öffnen',
				icon: MailOpen,
				run: close(() => open(ids[0]!))
			});
		}
		if (view !== 'trash') {
			if (targets.some((m) => !m.read)) {
				entries.push({
					key: 'read',
					label: 'Als gelesen markieren',
					icon: MailOpen,
					run: close(() => void bulk('read', ids))
				});
			}
			if (targets.some((m) => m.read)) {
				entries.push({
					key: 'unread',
					label: 'Als ungelesen markieren',
					icon: Mail,
					run: close(() => void bulk('unread', ids))
				});
			}
		}
		if (canSort) {
			entries.push({
				key: 'move',
				label: 'Verschieben nach …',
				icon: FolderInput,
				run: close(() => openMoveMails(ids))
			});
		}
		if (view !== 'trash' && view !== 'sent') {
			entries.push(
				targets.every((m) => m.spam)
					? {
							key: 'not-spam',
							label: 'Kein Spam',
							icon: ShieldCheck,
							run: close(() => void markSpam(ids, false))
						}
					: {
							key: 'spam',
							label: 'Spam',
							icon: ShieldAlert,
							run: close(() => void markSpam(ids, true))
						}
			);
		}
		entries.push(
			view === 'trash'
				? {
						key: 'restore',
						label: 'Wiederherstellen',
						icon: Undo2,
						run: close(() => void bulk('restore', ids)),
						separator: entries.length > 0
					}
				: {
						key: 'delete',
						label: 'In den Papierkorb',
						icon: Trash2,
						run: close(() => void bulk('delete', ids)),
						destructive: true,
						separator: entries.length > 0
					}
		);
		return entries;
	}

	function mailIdAt(target: EventTarget | null): string | null {
		const el = target instanceof Element ? target.closest('[data-mail-id]') : null;
		const id = el?.getAttribute('data-mail-id') ?? null;
		return id && items.some((m) => m.id === id) ? id : null;
	}
	function onCtxMenu(e: MouseEvent) {
		ctxPending = mailIdAt(e.target);
		if (!ctxPending) {
			e.preventDefault();
			return;
		}
		if (ctxOpen) onCtxOpenChange(true);
	}
	function onCtxPointerDown(e: PointerEvent) {
		if (e.pointerType !== 'mouse') ctxPending = mailIdAt(e.target);
	}
	function onCtxOpenChange(isOpen: boolean) {
		if (!isOpen) return;
		const m = ctxPending ? items.find((i) => i.id === ctxPending) : undefined;
		if (!m) {
			ctxOpen = false;
			return;
		}
		// Rechtsklick auf eine nicht markierte Zeile gilt nur ihr; sonst der ganzen Auswahl
		const targets = selectedSet.has(m.id) ? selectedItems : [m];
		ctxTitle = targets.length > 1 ? `${nachrichten(targets.length)} ausgewählt` : null;
		ctxEntries = mailEntries(targets);
	}

	const folderHeaderEntries = $derived.by((): MenuEntry[] => {
		const box = current;
		const folder = currentFolder;
		if (!box || !folder) return [];
		const entries: MenuEntry[] = [];
		if (folderDepth(box.folders, folder.id) < MAX_FOLDER_DEPTH) {
			entries.push({
				key: 'create',
				label: 'Unterordner anlegen',
				icon: FolderPlus,
				run: () => onFolderAction('create', box, folder)
			});
		}
		entries.push(
			{
				key: 'rename',
				label: 'Umbenennen',
				icon: Pencil,
				run: () => onFolderAction('rename', box, folder)
			},
			{
				key: 'move',
				label: 'Verschieben nach …',
				icon: FolderInput,
				run: () => onFolderAction('move', box, folder)
			},
			{
				key: 'details',
				label: 'Details',
				icon: Info,
				run: () => onFolderAction('details', box, folder)
			},
			{
				key: 'delete',
				label: 'Ordner löschen …',
				icon: Trash2,
				run: () => onFolderAction('delete', box, folder),
				destructive: true,
				separator: true
			}
		);
		return entries;
	});

	const emptyTitle = $derived(
		filter === 'unread' && isFolderView
			? 'Keine ungelesenen Nachrichten.'
			: view === 'trash'
				? 'Der Papierkorb ist leer.'
				: view === 'spam'
					? 'Kein Spam.'
					: view === 'sent'
						? 'Von dieser Adresse wurde noch nichts gesendet.'
						: currentFolder
							? 'Dieser Ordner ist leer. Ziehe Nachrichten hierher oder nutze „Verschieben nach …“.'
							: 'Noch keine Nachrichten in diesem Postfach.'
	);
</script>

<PageTitle title="Posteingang" />

{#snippet navItem(Icon: typeof Mail, text: string, active: boolean, run: () => void, count = 0)}
	<button
		type="button"
		class={cn(
			'focus-ring flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-sm',
			active ? 'bg-muted font-medium' : 'text-foreground/80 hover:bg-muted/60'
		)}
		aria-current={active ? 'true' : undefined}
		onclick={run}
	>
		<Icon class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
		<span class="flex-1 truncate">{text}</span>
		{#if count}
			<span class="text-xs text-muted-foreground tabular-nums">{count}</span>
		{/if}
	</button>
{/snippet}

{#snippet folderTree(b: MailboxInfo)}
	{#if boxes}
		<MailboxTree
			mailboxes={boxes.mailboxes}
			mailbox={b.key}
			view={mailbox === b.key ? view : ''}
			dnd={!isCoarse}
			flat
			onselect={select}
			onfolderaction={onFolderAction}
			onmovemails={(key, ids, folderId) => void moveMails(key, ids, folderId)}
			onmovefolder={(key, id, parentId) => void moveFolder(key, id, parentId)}
		/>
	{/if}
	{#if !b.folders.length}
		<p class="px-2 py-1 text-xs text-muted-foreground">Noch keine Ordner.</p>
	{/if}
{/snippet}

{#snippet sidebar(idp: string)}
	<div class="p-3">
		<Button
			class="w-full bg-foreground text-background hover:bg-foreground/90"
			href={`${BASE}/new`}
			onclick={newMail}
		>
			<SquarePen class="size-4" /> Neue Mail
		</Button>
	</div>
	<div class="min-h-0 flex-1 space-y-5 overflow-y-auto px-3 pb-3">
		<nav class="space-y-0.5" aria-label="Ansichten">
			{@render navItem(
				Layers,
				'Alle Posteingänge',
				mailbox === ALL_MAILBOXES && view === 'inbox' && !category,
				() => select(ALL_MAILBOXES, 'inbox'),
				allUnread
			)}
			{@render navItem(
				Inbox,
				'Posteingang',
				mailbox !== ALL_MAILBOXES && view === 'inbox' && !category,
				() => sideBox && select(sideBox.key, 'inbox'),
				sideBox?.inboxUnread ?? 0
			)}
			{@render navItem(
				FileText,
				'Entwürfe',
				view === 'drafts',
				() => openView('drafts'),
				boxes?.drafts ?? 0
			)}
			{@render navItem(Send, 'Gesendet', view === 'sent', () => openView('sent'))}
			{@render navItem(Archive, 'Archiv', view === 'archive', () => openView('archive'))}
			{@render navItem(ShieldAlert, 'Spam', view === 'spam', () => openView('spam'))}
			{@render navItem(Trash2, 'Papierkorb', view === 'trash', () => openView('trash'))}
		</nav>

		{#if boxes && boxes.mailboxes.length > 1}
			<section class="space-y-0.5" aria-labelledby={`${idp}-boxes`}>
				<h2 id={`${idp}-boxes`} class="px-2 pb-1 text-xs font-medium text-muted-foreground"
					>Postfächer</h2
				>
				{#each boxes.mailboxes as b (b.key)}
					{@const active = b.key === mailbox}
					{@const hasFolders = b.kind !== 'unassigned'}
					{@const expanded = hasFolders && isBoxOpen(b.key)}
					<div
						class={cn(
							'flex items-center rounded-md text-sm',
							active ? 'bg-muted font-medium' : 'text-foreground/80 hover:bg-muted/60'
						)}
					>
						{#if hasFolders}
							<button
								type="button"
								class="focus-ring inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground"
								aria-label={expanded
									? `Ordner von ${b.address || b.name} zuklappen`
									: `Ordner von ${b.address || b.name} aufklappen`}
								aria-expanded={expanded}
								onclick={() => toggleBox(b.key)}
							>
								<ChevronRight
									class={cn('size-3.5 transition-transform', expanded && 'rotate-90')}
								/>
							</button>
						{:else}
							<span class="w-6 shrink-0" aria-hidden="true"></span>
						{/if}
						<button
							type="button"
							class="focus-ring flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md pr-2 text-left"
							aria-current={active ? 'true' : undefined}
							title={b.address || b.name}
							onclick={() => select(b.key, 'inbox')}
						>
							{#if active}
								<span class="size-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true"></span>
							{:else if b.kind === 'personal'}
								<User class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
							{:else}
								<Users class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
							{/if}
							<span class="min-w-0 flex-1 truncate">{b.address || b.name}</span>
							{#if b.inboxUnread}
								<span class="text-xs text-muted-foreground tabular-nums">{b.inboxUnread}</span>
							{/if}
						</button>
					</div>
					{#if expanded}
						<div class="pb-1 pl-6">
							{@render folderTree(b)}
							<button
								type="button"
								class="focus-ring flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-xs text-link hover:bg-muted/60"
								onclick={() => onFolderAction('create', b, null)}
							>
								<Plus class="size-3.5 shrink-0" aria-hidden="true" /> Ordner anlegen
							</button>
						</div>
					{/if}
				{/each}
			</section>
		{:else if sideBox && sideBox.kind !== 'unassigned'}
			<section class="space-y-0.5" aria-labelledby={`${idp}-folders`}>
				<div class="flex items-center justify-between px-2 pb-1">
					<h2 id={`${idp}-folders`} class="text-xs font-medium text-muted-foreground"
						>Eigene Ordner</h2
					>
					<button
						type="button"
						class="focus-ring rounded p-0.5 text-muted-foreground hover:text-foreground"
						aria-label="Ordner anlegen"
						title="Ordner anlegen"
						onclick={() => sideBox && onFolderAction('create', sideBox, null)}
					>
						<Plus class="size-4" />
					</button>
				</div>
				{@render folderTree(sideBox)}
			</section>
		{/if}

		{#if categories.length || boxes?.canEditCategories}
			<section class="space-y-0.5" aria-labelledby={`${idp}-categories`}>
				<div class="flex items-center justify-between px-2 pb-1">
					<h2 id={`${idp}-categories`} class="text-xs font-medium text-muted-foreground"
						>Kategorien</h2
					>
					{#if boxes?.canEditCategories}
						<button
							type="button"
							class="focus-ring rounded p-0.5 text-muted-foreground hover:text-foreground"
							aria-label="Kategorien bearbeiten"
							title="Kategorien bearbeiten"
							onclick={() => (categoriesOpen = true)}
						>
							<Pencil class="size-3.5" />
						</button>
					{/if}
				</div>
				{#each categories as c (c.id)}
					{@const active = category === c.id}
					<button
						type="button"
						class={cn(
							'focus-ring flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-sm',
							active ? 'bg-muted font-medium' : 'text-foreground/80 hover:bg-muted/60'
						)}
						aria-current={active ? 'true' : undefined}
						onclick={() => selectCategory(c.id)}
					>
						<span
							class="size-2 shrink-0 rounded-full"
							style:background-color={c.color}
							aria-hidden="true"
						></span>
						<span class="truncate">{c.name}</span>
					</button>
				{/each}
			</section>
		{/if}
	</div>
	<div class="flex items-center gap-0.5 border-t p-2">
		<Button
			variant="ghost"
			size="icon-sm"
			href={`${BASE}/sent`}
			title="Alle gesendeten Nachrichten"
			aria-label="Alle gesendeten Nachrichten"
		>
			<History class="size-4" />
		</Button>
		{#if boxes?.canManage && boxes.enabled}
			<Button
				variant="ghost"
				size="icon-sm"
				title={polling ? 'Ruft ab …' : 'Jetzt abrufen'}
				aria-label="Jetzt abrufen"
				onclick={pollNow}
				disabled={polling}
			>
				<RefreshCw class={cn('size-4', polling && 'animate-spin')} />
			</Button>
		{/if}
		{#if boxes?.canManage}
			<Button
				variant="ghost"
				size="icon-sm"
				title="Spam-Schutz"
				aria-label="Spam-Schutz"
				onclick={() => (spamRulesOpen = true)}
			>
				<ShieldCheck class="size-4" />
			</Button>
		{/if}
		{#if canMailboxes}
			<Button
				variant="ghost"
				size="icon-sm"
				href={`${BASE}/admin`}
				title="Postfächer verwalten"
				aria-label="Postfächer verwalten"
			>
				<Settings class="size-4" />
			</Button>
		{/if}
		{#if !isCoarse}
			<Button
				variant="ghost"
				size="icon-sm"
				class="ml-auto"
				title="Tastenkürzel (?)"
				aria-label="Tastenkürzel"
				onclick={() => (keysOpen = true)}
			>
				<Keyboard class="size-4" />
			</Button>
		{/if}
	</div>
{/snippet}

<div class="flex h-full min-h-0">
	<!-- Linke Spalte: neue Nachricht, Postfächer und Ordner, Werkzeuge -->
	<aside
		class={cn('hidden shrink-0 flex-col lg:flex', sideW === null && 'w-60')}
		style:width={sideW === null ? undefined : `${sideW}px`}
		aria-label="Postfächer und Ordner"
	>
		{@render sidebar('side')}
	</aside>
	<ColumnResizer
		class="hidden lg:block"
		label="Breite der Ordnerspalte"
		value={sideW ?? SIDE_DEFAULT}
		min={180}
		max={sideMax}
		onresize={(w) => (sideWidth = w)}
		oncommit={saveLayout}
		onreset={() => (sideWidth = null)}
	/>

	<!-- Mailliste -->
	<section
		class={cn(
			'flex min-w-0 flex-col',
			wide ? (listW === null ? 'w-[24rem] shrink-0 2xl:w-[28rem]' : 'shrink-0') : 'flex-1'
		)}
		style:width={wide && listW !== null ? `${listW}px` : undefined}
		aria-label="Nachrichten"
	>
		<div class="shrink-0 space-y-3 px-4 pt-4 pb-3">
			<div class="flex items-start gap-2">
				<!-- schmal: Seitenleiste öffnen -->
				<Button
					class="-ml-2 shrink-0 self-end lg:hidden"
					variant="ghost"
					size="icon"
					aria-label="Postfächer und Ordner"
					onclick={() => (treeOpen = true)}
				>
					<Menu class="size-5" />
				</Button>
				<div class="min-w-0 flex-1">
					{#if current}
						<p class="truncate text-xs text-muted-foreground">
							{#each [current.name, ...path.slice(0, -1).map((p) => p.name)] as crumb, i (i)}
								{i ? ' › ' : ''}{crumb}
							{/each}
						</p>
					{/if}
					<div class="flex min-w-0 items-center gap-1">
						<h1 class="truncate text-xl font-semibold tracking-tight">{viewLabel}</h1>
						{#if folderHeaderEntries.length}
							<DropdownMenu.Root>
								<DropdownMenu.Trigger>
									{#snippet child({ props })}
										<Button
											{...props}
											variant="ghost"
											size="icon-sm"
											aria-label={`Aktionen für Ordner ${viewLabel}`}
										>
											<Ellipsis class="size-4" />
										</Button>
									{/snippet}
								</DropdownMenu.Trigger>
								<DropdownMenu.Content align="start" class="w-52">
									{#each folderHeaderEntries as entry (entry.key)}
										{@const Icon = entry.icon}
										{#if entry.separator}
											<DropdownMenu.Separator />
										{/if}
										<DropdownMenu.Item
											variant={entry.destructive ? 'destructive' : 'default'}
											onclick={entry.run}
										>
											<Icon />
											{entry.label}
										</DropdownMenu.Item>
									{/each}
								</DropdownMenu.Content>
							</DropdownMenu.Root>
						{/if}
					</div>
				</div>
				{#if unreadHere && !category}
					<span
						class="hidden shrink-0 self-end pb-1.5 text-xs text-muted-foreground tabular-nums sm:inline"
					>
						{unreadHere} ungelesen
					</span>
				{/if}
				{#if !showDrafts && !showSent}
					<Button
						variant="ghost"
						size="icon-sm"
						class="shrink-0 self-end"
						title={sort === 'desc' ? 'Neueste zuerst' : 'Älteste zuerst'}
						aria-label={sort === 'desc'
							? 'Sortierung: neueste zuerst'
							: 'Sortierung: älteste zuerst'}
						onclick={() => {
							sort = sort === 'desc' ? 'asc' : 'desc';
							offset = 0;
						}}
					>
						<ArrowUpDown class="size-4" />
					</Button>
				{/if}
				<!-- schmal: neue Nachricht -->
				<Button
					class="shrink-0 self-end lg:hidden"
					size="icon"
					href={`${BASE}/new`}
					aria-label="Neue Nachricht"
				>
					<SquarePen class="size-4" />
				</Button>
			</div>
			<div class="relative">
				<Search
					class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
					aria-hidden="true"
				/>
				<Input
					type="search"
					class="pr-9 pl-8"
					placeholder={showSent ? 'Betreff oder Empfänger …' : `In „${viewLabel}“ suchen …`}
					bind:ref={searchInput}
					aria-label="Nachrichten durchsuchen"
					bind:value={searchText}
				/>
				{#if !isCoarse}
					<kbd
						class="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded border px-1.5 font-mono text-[0.625rem] text-muted-foreground"
						aria-hidden="true"
						>/</kbd
					>
				{/if}
			</div>
			{#if boxes && !boxes.enabled}
				<p class="rounded-lg bg-info-muted px-3 py-2 text-xs">
					Der Posteingang ist noch nicht eingerichtet: Antworten erscheinen erst hier, wenn ein
					Catch-all-Postfach (Administration → Einstellungen → Module) oder ein Postfach mit eigenem
					IMAP-Server hinterlegt ist.
					{#if canSettings}
						<a class="text-link underline" href="/admin/settings/modules">Zu den Einstellungen</a>
					{/if}
				</p>
			{:else if boxes?.lastPoll?.status === 'error'}
				<p class="rounded-lg bg-warning-muted px-3 py-2 text-xs">
					Letzter Abruf fehlgeschlagen{boxes.lastPoll.at
						? ` (${formatDateTime(boxes.lastPoll.at)})`
						: ''}: {boxes.lastPoll.message}
				</p>
			{/if}
			{#if selected.length}
				<div
					class="flex flex-wrap items-center gap-0.5 rounded-lg bg-muted px-2 py-1"
					role="toolbar"
					aria-label="Sammelaktionen"
				>
					<span class="mr-1 px-1 text-sm font-medium tabular-nums"
						>{selected.length} ausgewählt</span
					>
					{#if canSort}
						<Button
							size="icon-sm"
							variant="ghost"
							title="Verschieben nach …"
							aria-label="Verschieben nach …"
							onclick={() => openMoveMails(selected.slice())}
						>
							<FolderInput class="size-4" />
						</Button>
					{/if}
					{#if view === 'trash'}
						<Button
							size="icon-sm"
							variant="ghost"
							title="Wiederherstellen"
							aria-label="Wiederherstellen"
							onclick={() => bulk('restore', selected.slice())}
						>
							<Undo2 class="size-4" />
						</Button>
					{:else}
						<Button
							size="icon-sm"
							variant="ghost"
							title="Als gelesen markieren"
							aria-label="Als gelesen markieren"
							onclick={() => bulk('read', selected.slice())}
						>
							<MailOpen class="size-4" />
						</Button>
						<Button
							size="icon-sm"
							variant="ghost"
							title="Als ungelesen markieren"
							aria-label="Als ungelesen markieren"
							onclick={() => bulk('unread', selected.slice())}
						>
							<Mail class="size-4" />
						</Button>
						<Button
							size="icon-sm"
							variant="ghost"
							title={view === 'spam' ? 'Kein Spam' : 'Spam'}
							aria-label={view === 'spam' ? 'Kein Spam' : 'Spam'}
							onclick={() => markSpam(selected.slice(), view !== 'spam')}
						>
							{#if view === 'spam'}
								<ShieldCheck class="size-4" />
							{:else}
								<ShieldAlert class="size-4" />
							{/if}
						</Button>
						<Button
							size="icon-sm"
							variant="ghost"
							title="In den Papierkorb"
							aria-label="In den Papierkorb"
							onclick={() => bulk('delete', selected.slice())}
						>
							<Trash2 class="size-4" />
						</Button>
					{/if}
					<Button
						size="icon-sm"
						variant="ghost"
						class="ml-auto"
						aria-label="Auswahl aufheben"
						onclick={() => (selected = [])}
					>
						<X class="size-4" />
					</Button>
				</div>
			{:else if !showSent}
				<div class="flex items-center gap-2">
					{#if isFolderView}
						<Tabs.Root
							value={filter}
							onValueChange={(v) => {
								filter = v === 'unread' ? 'unread' : 'all';
								offset = 0;
							}}
						>
							<Tabs.List aria-label="Filter">
								<Tabs.Trigger value="all">Alle</Tabs.Trigger>
								<Tabs.Trigger value="unread">Ungelesen</Tabs.Trigger>
							</Tabs.List>
						</Tabs.Root>
					{/if}
					{#if items.length}
						<span class="ml-auto flex items-center gap-2 pr-1 text-xs text-muted-foreground">
							<span class="tabular-nums">{nachrichten(total)}</span>
							<Checkbox
								checked={allSelected}
								indeterminate={selected.length > 0 && !allSelected}
								onCheckedChange={(v) => setAll(v === true)}
								aria-label="Alle auf dieser Seite auswählen"
							/>
						</span>
					{/if}
				</div>
			{/if}
		</div>
		<!-- schmal: dieselbe Seitenleiste als Schublade (Ansichten, Postfächer, Ordner, Kategorien, Werkzeuge) -->
		<Sheet.Root bind:open={treeOpen}>
			<Sheet.Content side="left" class="flex w-[min(20rem,85vw)] flex-col gap-0 p-0">
				<Sheet.Header class="sr-only">
					<Sheet.Title>Postfächer und Ordner</Sheet.Title>
				</Sheet.Header>
				{@render sidebar('sheet')}
			</Sheet.Content>
		</Sheet.Root>

		<div class="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
			{#if !boxes && !boxesError}
				<div class="px-2"><LoadingState label="Lädt …" rows={6} /></div>
			{:else if boxesError || !boxes}
				<div class="px-2"><ErrorState message={boxesError} onretry={loadBoxes} /></div>
			{:else if boxes.mailboxes.length === 0}
				<p class="px-4 py-10 text-center text-sm text-muted-foreground">
					Du hast noch kein Postfach. Postfächer entstehen aus deinen Absenderadressen: der
					persönlichen Adresse, deinen Ämtern und den Gruppen, die du leitest.
				</p>
			{:else}
				{#snippet pager()}
					{#if total > PAGE_SIZE}
						<div class="flex items-center justify-between gap-2 text-sm">
							<span class="text-muted-foreground tabular-nums">
								{offset + 1}–{Math.min(offset + PAGE_SIZE, total)} von {total}
							</span>
							<span class="flex gap-2">
								<Button
									size="sm"
									variant="outline"
									disabled={offset === 0}
									onclick={() => (offset = Math.max(0, offset - PAGE_SIZE))}
									>Zurück</Button
								>
								<Button
									size="sm"
									variant="outline"
									disabled={offset + PAGE_SIZE >= total}
									onclick={() => (offset += PAGE_SIZE)}
									>Weiter</Button
								>
							</span>
						</div>
					{/if}
				{/snippet}
				{#if showDrafts}
					{#if !drafts.length}
						<p class="px-4 py-10 text-center text-sm text-muted-foreground">Keine Entwürfe.</p>
					{:else}
						<ul class="space-y-0.5" aria-label="Entwürfe">
							{#each drafts as d (d.id)}
								<li
									class="group relative flex items-start gap-3 rounded-lg px-3 py-2.5 hover:bg-muted/60"
								>
									<button
										type="button"
										class="focus-ring min-w-0 flex-1 rounded text-left"
										onclick={() => compose(`draft=${d.id}`)}
									>
										<span class="flex items-center gap-2">
											<span class="min-w-0 flex-1 truncate text-sm font-medium">
												{d.subject || '(kein Betreff)'}
											</span>
											<time
												class="shrink-0 font-mono text-xs text-muted-foreground"
												datetime={d.updatedAt}
											>
												{formatShortDate(d.updatedAt)}
											</time>
										</span>
										<span class="block truncate text-xs text-destructive">Entwurf</span>
									</button>
									<Button
										variant="ghost"
										size="icon-sm"
										class="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
										aria-label={`Entwurf „${d.subject || 'ohne Betreff'}“ löschen`}
										onclick={() => deleteDraft(d.id)}
									>
										<Trash2 class="size-4" />
									</Button>
								</li>
							{/each}
						</ul>
					{/if}
				{:else if showSent}
					<DataTable
						mobile="cards"
						caption={current ? `Gesendet von ${current.name}` : 'Gesendet'}
						{loading}
						error={listError}
						onretry={() => void refresh()}
						empty={sentItems.length === 0}
						{emptyTitle}
					>
						{#snippet head()}
							<Table.Row>
								<Table.Head>An</Table.Head>
								<Table.Head>Betreff</Table.Head>
								<Table.Head>Von</Table.Head>
								<Table.Head class="text-right">Gesendet</Table.Head>
								<Table.Head>Status</Table.Head>
							</Table.Row>
						{/snippet}
						{#each sentItems as s (s.id)}
							{@const href = `${BASE}/${s.id}?mailbox=${encodeURIComponent(mailbox ?? '')}`}
							<Table.Row class="cursor-pointer" onclick={() => goto(href)}>
								<Table.Cell class="max-w-56">
									<span class="block truncate" title={s.to}>{s.to || '–'}</span>
									{#if s.recipients > 1}
										<span class="text-xs text-muted-foreground">
											und {s.recipients - 1} weitere
										</span>
									{/if}
								</Table.Cell>
								<Table.Cell class="max-w-[28rem]">
									<div class="min-w-0 text-left">
										<a
											class="block truncate hover:underline"
											{href}
											onclick={(e) => e.stopPropagation()}
										>
											{s.subject}
										</a>
										{#if s.attachmentCount}
											<Paperclip
												class="inline size-3 text-muted-foreground"
												aria-label={`${s.attachmentCount} Anhänge`}
											/>
										{/if}
									</div>
								</Table.Cell>
								<Table.Cell class="max-w-40"
									><span class="block truncate">{s.createdByName}</span></Table.Cell
								>
								<Table.Cell class="text-right whitespace-nowrap tabular-nums">
									{formatDateTime(s.createdAt)}
								</Table.Cell>
								<Table.Cell>
									<Badge variant={statusVariant(s.status)}>{MESSAGE_STATUS_LABELS[s.status]}</Badge>
								</Table.Cell>
							</Table.Row>
						{/each}
						{#snippet footer()}
							{@render pager()}
						{/snippet}
					</DataTable>
				{:else}
					<ContextMenu.Root bind:open={ctxOpen} onOpenChange={onCtxOpenChange}>
						<ContextMenu.Trigger oncontextmenu={onCtxMenu} onpointerdown={onCtxPointerDown}>
							{#snippet child({ props })}
								<div {...props} class="[-webkit-touch-callout:none]">
									{#if loading && !items.length}
										<LoadingState label="Lädt …" rows={6} />
									{:else if listError}
										<ErrorState message={listError} onretry={() => void refresh()} />
									{:else if !items.length}
										<p
											class="rounded-lg border border-dashed px-4 py-10 text-center text-sm text-muted-foreground"
										>
											{emptyTitle}
										</p>
									{:else}
										<div>
											<ul
												class="space-y-0.5"
												aria-label={current
													? `Nachrichten in ${current.name}${currentFolder ? ` › ${currentFolder.name}` : ''}`
													: 'Nachrichten'}
											>
												{#each items as m (m.id)}
													{@const isSelected = selectedSet.has(m.id)}
													{@const isOpen = paneOpen && reading === m.id}
													{@const sender = m.from.name ?? m.from.address}
													{@const showBox = isCoarse || selected.length > 0}
													<!-- Zeile klickbar; per Tastatur über den Link im Betreff oder die Kürzel -->
													<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
													<li
														class={cn(
															'group relative flex cursor-pointer gap-3 rounded-lg px-3 py-2.5 transition-colors hover:bg-muted/60',
															(isSelected || isOpen) && 'bg-muted hover:bg-muted',
															cursor === m.id && !isOpen && 'ring-2 ring-ring ring-inset'
														)}
														data-mail-id={m.id}
														aria-current={isOpen ? 'true' : undefined}
														draggable={canSort && !isCoarse ? 'true' : undefined}
														ondragstart={(e) => onRowDragStart(e, m)}
														ondragend={onRowDragEnd}
														onclick={() => open(m.id)}
													>
														<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
														<div
															class="relative mt-0.5 size-8 shrink-0"
															onclick={(e) => e.stopPropagation()}
														>
															<span
																class={cn(
																	'flex size-8 items-center justify-center rounded-full bg-muted text-xs font-medium text-muted-foreground group-focus-within:hidden group-hover:hidden',
																	(isSelected || isOpen) && 'bg-background',
																	showBox && 'hidden'
																)}
																aria-hidden="true"
															>
																{initialsOf(sender)}
															</span>
															<span
																class={cn(
																	'absolute inset-0 hidden items-center justify-center group-focus-within:flex group-hover:flex',
																	showBox && 'flex'
																)}
															>
																<Checkbox
																	checked={isSelected}
																	onCheckedChange={(v) => setSelected(m.id, v === true)}
																	aria-label={`${m.subject || 'Nachricht'} auswählen`}
																/>
															</span>
														</div>
														<div class="min-w-0 flex-1">
															<div class="flex items-center gap-2">
																{#if !m.read}
																	<span
																		class="size-1.5 shrink-0 rounded-full bg-primary"
																		aria-hidden="true"
																	></span>
																{/if}
																<span
																	class={cn(
																		'min-w-0 flex-1 truncate text-sm',
																		m.read ? 'text-foreground/80' : 'font-semibold'
																	)}
																	title={m.from.address}
																>
																	{sender}
																</span>
																{#if m.starred}
																	<Star
																		class="size-3.5 shrink-0 fill-amber-400 text-amber-400"
																		aria-label="Markiert"
																	/>
																{/if}
																<time
																	class={cn(
																		'shrink-0 font-mono text-xs tabular-nums group-hover:invisible',
																		m.read ? 'text-muted-foreground' : 'font-medium text-foreground'
																	)}
																	datetime={m.receivedAt}
																	title={formatDateTime(m.receivedAt)}
																>
																	{formatShortDate(m.receivedAt)}
																</time>
															</div>
															<a
																class={cn(
																	'block truncate text-sm hover:underline',
																	!m.read && 'font-semibold'
																)}
																href={`${BASE}/inbox/${m.id}`}
																draggable="false"
																onclick={(e) => {
																	e.stopPropagation();
																	if (wide) {
																		e.preventDefault();
																		open(m.id);
																	}
																}}
																onfocus={() => (cursor = m.id)}
															>
																{#if !m.read}
																	<span class="sr-only">Ungelesen: </span>
																{/if}
																{m.subject || '(kein Betreff)'}
															</a>
															<span class="flex items-center gap-1.5 text-xs text-muted-foreground">
																{#if m.answered}
																	<Reply class="size-3 shrink-0" aria-label="Beantwortet" />
																{/if}
																{#if m.attachmentCount}
																	<Paperclip
																		class="size-3 shrink-0"
																		aria-label={`${m.attachmentCount} Anhänge`}
																	/>
																{/if}
																{#if m.spam}
																	<Badge variant="warning">Spam</Badge>
																{/if}
																{#if view === 'trash' && m.folderId && current}
																	<span class="inline-flex shrink-0 items-center gap-0.5">
																		<Folder class="size-3" aria-hidden="true" />
																		{folderName(current, m.folderId)}
																	</span>
																{/if}
																{#if m.external}
																	<span
																		class="inline-flex shrink-0 items-center gap-1 rounded bg-amber-500/15 px-1.5 py-px text-[0.6875rem] font-medium text-amber-600 dark:text-amber-400"
																	>
																		<Globe class="size-3" aria-hidden="true" /> Extern
																	</span>
																{/if}
																{#if m.categoryId && categories.some((c) => c.id === m.categoryId)}
																	{@const cat = categories.find((c) => c.id === m.categoryId)!}
																	<span
																		class="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-px text-[0.6875rem] font-medium"
																		style:background-color={`${cat.color}26`}
																		style:color={cat.color}
																	>
																		<span
																			class="size-1.5 rounded-full"
																			style:background-color={cat.color}
																			aria-hidden="true"
																		></span>
																		{cat.name}
																	</span>
																{/if}
																{#if m.snoozedUntil}
																	<AlarmClock class="size-3 shrink-0" aria-label="Wiedervorlage" />
																{/if}
																<span class="truncate">{m.snippet}</span>
															</span>
														</div>
														<!-- Schnellaktionen beim Überfahren (Tastatur: Kürzel bzw. Rechtsklick-Menü) -->
														{#if !isCoarse}
															<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
															<div
																class="absolute top-1.5 right-2 hidden items-center gap-0.5 rounded-md border bg-background p-0.5 shadow-sm group-hover:flex"
																onclick={(e) => e.stopPropagation()}
															>
																{#if view === 'trash'}
																	<Button
																		size="icon-sm"
																		variant="ghost"
																		title="Wiederherstellen"
																		aria-label="Wiederherstellen"
																		tabindex={-1}
																		onclick={() => bulk('restore', [m.id])}
																	>
																		<Undo2 class="size-4" />
																	</Button>
																{:else}
																	<Button
																		size="icon-sm"
																		variant="ghost"
																		title={m.read
																			? 'Als ungelesen markieren (u)'
																			: 'Als gelesen markieren (u)'}
																		aria-label={m.read
																			? 'Als ungelesen markieren'
																			: 'Als gelesen markieren'}
																		tabindex={-1}
																		onclick={() => bulk(m.read ? 'unread' : 'read', [m.id])}
																	>
																		{#if m.read}
																			<Mail class="size-4" />
																		{:else}
																			<MailOpen class="size-4" />
																		{/if}
																	</Button>
																	{#if canSort}
																		<Button
																			size="icon-sm"
																			variant="ghost"
																			title="Verschieben nach …"
																			aria-label="Verschieben nach …"
																			tabindex={-1}
																			onclick={() => openMoveMails([m.id])}
																		>
																			<FolderInput class="size-4" />
																		</Button>
																	{/if}
																	<Button
																		size="icon-sm"
																		variant="ghost"
																		title={m.spam ? 'Kein Spam' : 'Spam (!)'}
																		aria-label={m.spam ? 'Kein Spam' : 'Spam'}
																		tabindex={-1}
																		onclick={() => markSpam([m.id], !m.spam)}
																	>
																		{#if m.spam}
																			<ShieldCheck class="size-4" />
																		{:else}
																			<ShieldAlert class="size-4" />
																		{/if}
																	</Button>
																	<Button
																		size="icon-sm"
																		variant="ghost"
																		title="In den Papierkorb (#)"
																		aria-label="In den Papierkorb"
																		tabindex={-1}
																		onclick={() => bulk('delete', [m.id])}
																	>
																		<Trash2 class="size-4" />
																	</Button>
																{/if}
															</div>
														{/if}
													</li>
												{/each}
											</ul>
										</div>
										<div class="mt-3">{@render pager()}</div>
									{/if}
								</div>
							{/snippet}
						</ContextMenu.Trigger>
						<ContextMenu.Content class="w-56">
							{#if ctxTitle}
								<ContextMenu.Label>{ctxTitle}</ContextMenu.Label>
								<ContextMenu.Separator />
							{/if}
							{#each ctxEntries as entry (entry.key)}
								{@const Icon = entry.icon}
								{#if entry.separator}
									<ContextMenu.Separator />
								{/if}
								<ContextMenu.Item
									variant={entry.destructive ? 'destructive' : 'default'}
									onclick={entry.run}
								>
									<Icon />
									{entry.label}
								</ContextMenu.Item>
							{/each}
						</ContextMenu.Content>
					</ContextMenu.Root>
				{/if}
				{#if boxes.canManage && boxes.lastPoll?.at && boxes.lastPoll.status === 'ok'}
					<p class="px-3 pt-3 text-xs text-muted-foreground">
						Letzter Abruf {formatDateTime(boxes.lastPoll.at)}: {boxes.lastPoll.message}
					</p>
				{/if}
			{/if}
		</div>
	</section>

	{#if wide}
		<ColumnResizer
			label="Breite der Mailliste"
			value={listW ?? listDefault()}
			min={280}
			max={listMax}
			onresize={(w) => (listWidth = w)}
			oncommit={saveLayout}
			onreset={() => (listWidth = null)}
		/>
		<!-- Lesebereich: Mail oder Schreiben -->
		<section
			class="min-w-0 flex-1 overflow-y-auto"
			aria-label={composeQuery !== null ? 'Nachricht schreiben' : 'Nachricht lesen'}
		>
			{#if composeQuery !== null}
				<div class="flex h-full flex-col p-4">
					{#key composeQuery}
						<ComposePage
							query={composeQuery}
							embedded
							onclose={closePane}
							onsent={() => {
								closePane();
								void refresh();
							}}
						/>
					{/key}
				</div>
			{:else if reading}
				<InboxMessagePage
					id={reading}
					embedded
					{categories}
					onleave={() => {
						closePane();
						void refresh();
					}}
					onchanged={() => void refresh()}
					oncompose={compose}
					onopen={open}
				/>
			{:else}
				<div
					class="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground"
				>
					<MailOpen class="size-8 opacity-40" aria-hidden="true" />
					<p>Wähle links eine Nachricht aus.</p>
					{#if !isCoarse}
						<p class="text-xs">
							<kbd class="rounded border px-1 font-mono">j</kbd> /
							<kbd class="rounded border px-1 font-mono">k</kbd> blättern ·
							<kbd class="rounded border px-1 font-mono">?</kbd> alle Kürzel
						</p>
					{/if}
				</div>
			{/if}
		</section>
	{/if}
</div>

<FolderDetailsDialog
	bind:open={detailsDialog.open}
	mailbox={detailsDialog.mailbox}
	folderId={detailsDialog.folderId}
/>
<FolderDialog
	bind:open={folderDialog.open}
	mode={folderDialog.mode}
	mailbox={folderDialog.box}
	parentId={folderDialog.parentId}
	folder={folderDialog.folder}
	onsaved={() => void refresh()}
/>
<MoveToFolderDialog
	bind:open={moveDialog.open}
	mailbox={moveDialog.box}
	title={moveDialog.folder ? `„${moveDialog.folder.name}“ verschieben` : 'Verschieben nach'}
	description={moveDialog.folder
		? 'Ziel innerhalb des Postfachs wählen.'
		: `${nachrichten(moveDialog.ids.length)} in einen Ordner von „${moveDialog.box?.name ?? ''}“ verschieben.`}
	current={moveDialog.current}
	movingFolderId={moveDialog.folder?.id ?? null}
	onpick={onMovePick}
/>
<ConfirmDialog
	bind:open={deleteDialog.open}
	title={`„${deleteDialog.folder?.name ?? ''}“ löschen?`}
	description={deleteDialog.description}
	confirmLabel="Ordner löschen"
	destructive
	onconfirm={deleteFolder}
/>
<SpamRulesDialog bind:open={spamRulesOpen} />
<CategoriesDialog bind:open={categoriesOpen} {categories} onsaved={() => void refresh()} />

<svelte:window onkeydown={onKeydown} bind:innerWidth />

<Dialog.Root bind:open={keysOpen}>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>Tastenkürzel</Dialog.Title>
			<Dialog.Description>Gelten in der Mailliste, nicht beim Schreiben.</Dialog.Description>
		</Dialog.Header>
		<dl class="grid grid-cols-[7rem_1fr] gap-x-4 gap-y-1.5 text-sm">
			{#each INBOX_KEY_HELP as [k, text] (k)}
				<dt><kbd class="rounded border bg-muted px-1.5 py-0.5 font-mono text-xs">{k}</kbd></dt>
				<dd>{text}</dd>
			{/each}
		</dl>
	</Dialog.Content>
</Dialog.Root>
