<script lang="ts">
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import Eye from '@lucide/svelte/icons/eye';
	import Mail from '@lucide/svelte/icons/mail';
	import Paperclip from '@lucide/svelte/icons/paperclip';
	import Send from '@lucide/svelte/icons/send';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import X from '@lucide/svelte/icons/x';
	import { untrack } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { page } from '$app/state';
	import {
		type AssistConfig,
		AssistInput,
		AssistRichTextEditor,
		BUSY_SEND,
		ConfirmDialog,
		LoadingState,
		PageHeader,
		PageTitle
	} from '$lib/components/layout';
	import { Alert, AlertDescription } from '$lib/components/ui/alert';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { contrastTextColor } from '$lib/components/ui/color-picker/color';
	import { Input } from '$lib/components/ui/input';
	import { SelectField } from '$lib/components/ui/select-field';
	import { apiFetch, can } from '$lib/sdk/client';
	import { assistStatus } from '$lib/sdk/client/assist';
	import { cn } from '$lib/utils';
	import {
		type ComposePrefill,
		emailAddress,
		type InboxAttachmentInfo,
		LAYOUT_LABELS,
		LAYOUTS,
		MAX_ADDRESSES,
		MAX_FILE_BYTES,
		MAX_FILES,
		MAX_TOTAL_BYTES,
		type MessageDetail,
		type MessageDraft,
		type MessageLayout,
		type MessagePreview,
		type RecipientsResult,
		type SendersResponse
	} from '../schemas';
	import { BASE, COMPOSE_KEY, type ComposePreset, errorText, formatSize } from './helpers';

	let {
		query,
		embedded = false,
		onclose,
		onsent
	}: {
		/** Abfrage wie in der URL (`reply=<id>[&mode=reply-all]`, `forward=<id>`); ohne = aus der Adresszeile */
		query?: string;
		/** Im Lesebereich des Posteingangs (ohne Rücklink und Seitenkopf) */
		embedded?: boolean;
		onclose?: () => void;
		onsent?: (id: string) => void;
	} = $props();
	const urlParams = () => new URLSearchParams(query ?? location.search);

	const permissions = $derived((page.data.permissions ?? []) as string[]);
	/** Wer alle Mitglieder sehen darf, nutzt `/members`; Gruppenleitungen den eigenen Bereich `/led` */
	const membersBase = $derived(
		can(permissions, 'members.member.view') ? '/modules/members' : '/modules/members/led'
	);

	interface GroupOption {
		id: string;
		name: string;
		/** #rrggbb oder null */
		color: string | null;
	}
	interface PickedMember {
		id: string;
		name: string;
	}

	let senders = $state<SendersResponse | null>(null);
	let groups = $state<GroupOption[]>([]);
	let loading = $state(true);
	let loadError = $state('');

	let senderKey = $state<string | null>(null);
	let layout = $state<MessageLayout>('stamm');
	let replyTo = $state('');
	let subject = $state('');
	let bodyHtml = $state('');
	let groupIds = $state<string[]>([]);
	let members = $state<PickedMember[]>([]);
	/** Frei eingegebene Adressen (klein geschrieben) */
	let addresses = $state<string[]>([]);
	let excluded = $state<string[]>([]);
	let files = $state<File[]>([]);
	/** Antwort/Weiterleitung aus dem Posteingang (`?reply=<id>&mode=…` bzw. `?forward=<id>`) */
	let composeMode = $state<ComposePrefill['mode'] | null>(null);
	let replyOf = $state<string | null>(null);
	let forwardOf = $state<string | null>(null);
	/** Anhänge der weitergeleiteten Mail, die mitgehen */
	let forwarded = $state<InboxAttachmentInfo[]>([]);
	const inboxRef = $derived(replyOf ?? forwardOf);
	/** Aktion, aus der die Schreibhilfe Eckdaten holt (`?action=<id>`, z. B. Info-Mail an Teilnehmende) */
	let actionId = $state<string | null>(null);
	/** Eingegangene Mail darf als Kontext an die KI (Einstellung der Verwaltung) */
	let assistInbox = $state(false);
	void assistStatus().then((st) => (assistInbox = st.allowInbox));
	const bodyAssist = $derived<AssistConfig>(
		replyOf && assistInbox
			? {
					module: 'messages',
					purpose: 'inbox-reply',
					context: { module: 'messages', kind: 'inbox-message', id: replyOf }
				}
			: {
					module: 'messages',
					purpose: 'mail',
					context: actionId ? { module: 'actions', kind: 'action', id: actionId } : undefined
				}
	);
	const subjectAssist = $derived<AssistConfig>({
		module: 'messages',
		purpose: 'mail-subject',
		context: actionId ? { module: 'actions', kind: 'action', id: actionId } : undefined
	});
	const pageTitle = $derived(
		composeMode === 'forward' ? 'Weiterleiten' : composeMode ? 'Antworten' : 'Neue Nachricht'
	);

	let errors = $state<Record<string, string>>({});
	let formError = $state('');
	let busy = $state(false);
	let confirmOpen = $state(false);

	// --- Laden -----------------------------------------------------------------------------
	async function load() {
		try {
			const [s, g] = await Promise.all([
				apiFetch<SendersResponse>(`${BASE}/senders`),
				apiFetch<{ id: string; name: string; color: string | null }[]>(
					`${membersBase}/groups`
				).catch(() => [])
			]);
			senders = s;
			groups = g.map((x) => ({ id: x.id, name: x.name, color: x.color ?? null }));
			senderKey = s.senders[0]?.key ?? null;
			layout = s.layoutDefault;
			applyPreset();
			await applyInboxPrefill(s);
			await applyDraft(s);
			lastSaved = JSON.stringify(draftData());
			loadError = '';
		} catch (e) {
			loadError = errorText(e, 'Die Absender konnten nicht geladen werden.');
		} finally {
			loading = false;
		}
	}

	/** Auswahl aus der Mitglieder- bzw. Gruppenliste übernehmen (einmalig) */
	function applyPreset() {
		try {
			const raw = sessionStorage.getItem(COMPOSE_KEY);
			if (raw) {
				sessionStorage.removeItem(COMPOSE_KEY);
				const preset = JSON.parse(raw) as ComposePreset;
				groupIds = [...new Set(preset.groupIds ?? [])];
				members = (preset.members ?? []).map((m) => ({ id: m.id, name: m.name }));
				addresses = [...new Set((preset.addresses ?? []).map((a) => a.trim().toLowerCase()))]
					.filter(Boolean)
					.slice(0, 100);
				if (preset.actionId) actionId = preset.actionId;
			}
		} catch {
			// Auswahl nicht lesbar – leer starten
		}
		const action = urlParams().get('action');
		if (action && /^[0-9a-f-]{36}$/i.test(action)) actionId = action;
		const fromUrl = urlParams().get('group');
		if (fromUrl && !groupIds.includes(fromUrl)) groupIds = [...groupIds, fromUrl];
		// Kontaktspalte: „Mail“ an eine Adresse
		const to = asAddress(urlParams().get('to') ?? '');
		if (to && !addresses.includes(to)) addresses = [...addresses, to];
	}

	// --- Entwürfe (automatisch speichern, ohne neu hochgeladene Anhänge) ---------------------
	let draftId = $state<string | null>(null);
	let draftSavedAt = $state<string | null>(null);
	let draftBusy = $state(false);
	let lastSaved = '';
	/** Formularstand für den Entwurf */
	function draftData() {
		return {
			senderKey,
			layout,
			replyTo,
			subject,
			bodyHtml,
			groupIds,
			members,
			addresses,
			excluded,
			composeMode,
			replyOf,
			forwardOf,
			forwarded
		};
	}
	async function applyDraft(s: SendersResponse) {
		const id = urlParams().get('draft');
		if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return;
		const draft = await apiFetch<MessageDraft>(`${BASE}/drafts/${id}`);
		const d = draft.data as Partial<ReturnType<typeof draftData>>;
		draftId = draft.id;
		draftSavedAt = draft.updatedAt;
		if (d.senderKey && s.senders.some((x) => x.key === d.senderKey)) senderKey = d.senderKey;
		if (d.layout) layout = d.layout;
		replyTo = d.replyTo ?? '';
		subject = d.subject ?? '';
		bodyHtml = d.bodyHtml ?? '';
		groupIds = d.groupIds ?? [];
		members = d.members ?? [];
		addresses = d.addresses ?? [];
		excluded = d.excluded ?? [];
		composeMode = d.composeMode ?? null;
		replyOf = d.replyOf ?? null;
		forwardOf = d.forwardOf ?? null;
		forwarded = d.forwarded ?? [];
	}
	const hasContent = () =>
		!!(subject.trim() || !bodyEmpty || groupIds.length || members.length || addresses.length);
	/** Laufendes Speichern (Senden/Verwerfen warten darauf, sonst bliebe ein Entwurf übrig) */
	let saving: Promise<void> | null = null;
	/** Nach Senden/Verwerfen nicht mehr speichern */
	let finished = false;
	async function saveDraft(manual = false): Promise<void> {
		if (saving) {
			if (!manual) return saving;
			// „Als Entwurf speichern“ während eines automatischen Speicherns: danach selbst speichern (mit Rückmeldung)
			await saving.catch(() => undefined);
		}
		saving = doSaveDraft(manual).finally(() => {
			saving = null;
		});
		return saving;
	}
	async function doSaveDraft(manual: boolean) {
		const json = JSON.stringify(draftData());
		if (finished || (!manual && json === lastSaved) || !hasContent()) return;
		draftBusy = true;
		let ok = false;
		try {
			const body = JSON.stringify({ subject: subject.trim(), data: draftData() });
			const saved = draftId
				? await apiFetch<MessageDraft>(`${BASE}/drafts/${draftId}`, { method: 'PUT', body })
				: await apiFetch<MessageDraft>(`${BASE}/drafts`, { method: 'POST', body });
			draftId = saved.id;
			draftSavedAt = saved.updatedAt;
			lastSaved = json;
			ok = true;
			if (manual) toast.success('Als Entwurf gespeichert');
		} catch (e) {
			if (manual) toast.error(errorText(e, 'Der Entwurf konnte nicht gespeichert werden.'));
		} finally {
			draftBusy = false;
		}
		// während des Speicherns weitergeschrieben: gleich noch einmal (nicht nach einem Fehler – keine Schleife)
		if (ok && !finished && JSON.stringify(draftData()) !== lastSaved) {
			setTimeout(() => void saveDraft(), 3000);
		}
	}
	/** Entwurf endgültig entfernen (nach einem laufenden Speichern) */
	async function dropDraft() {
		finished = true;
		await saving?.catch(() => undefined);
		if (draftId) {
			await apiFetch(`${BASE}/drafts/${draftId}`, { method: 'DELETE' }).catch(() => undefined);
		}
		lastSaved = JSON.stringify(draftData());
	}
	// Automatisch 3 s nach der letzten Änderung (liest den Zustand nur über `draftData`)
	$effect(() => {
		if (loading) return;
		const json = JSON.stringify(draftData());
		if (json === lastSaved) return;
		const t = setTimeout(() => untrack(() => void saveDraft()), 3000);
		return () => clearTimeout(t);
	});
	/** Verwerfen: Entwurf löschen und schließen */
	async function discard() {
		await dropDraft();
		if (onclose) onclose();
		else location.assign(BASE);
	}
	let showReplyTo = $state(false);
	let fileInput = $state<HTMLInputElement | null>(null);
	/** Vorbelegung für Antworten/Weiterleiten aus dem Posteingang laden */
	async function applyInboxPrefill(s: SendersResponse) {
		const params = urlParams();
		const reply = params.get('reply');
		const forward = params.get('forward');
		const id = forward ?? reply;
		if (!id) return;
		const mode = forward ? 'forward' : params.get('mode') === 'reply-all' ? 'reply-all' : 'reply';
		const pre = await apiFetch<ComposePrefill>(
			`${BASE}/inbox/${encodeURIComponent(id)}/compose?mode=${mode}`
		);
		composeMode = pre.mode;
		replyOf = pre.replyOf;
		forwardOf = pre.forwardOf;
		forwarded = pre.attachments;
		subject = pre.subject;
		bodyHtml = pre.bodyHtml;
		addresses = pre.addresses;
		// Absender des Postfachs vorwählen (falls die Person ihn verwenden darf)
		if (pre.senderKey && s.senders.some((x) => x.key === pre.senderKey)) senderKey = pre.senderKey;
	}
	void load();

	// --- Absender / Antwortadresse -----------------------------------------------------------
	const senderOptions = $derived(
		(senders?.senders ?? []).map((s) => ({ value: s.key, label: s.label }))
	);
	const chosenSender = $derived(senders?.senders.find((s) => s.key === senderKey) ?? null);
	const replyToPlaceholder = $derived(
		senders?.inboxEnabled || senders?.replyToDefault === 'sender' || chosenSender?.kind === 'extra'
			? (chosenSender?.address ?? '')
			: (senders?.accountEmail ?? chosenSender?.address ?? '')
	);

	// --- Empfänger (Vorschau) ----------------------------------------------------------------
	let preview = $state<RecipientsResult | null>(null);
	let previewError = $state('');
	let previewBusy = $state(false);
	let showAddresses = $state(false);
	let timer: ReturnType<typeof setTimeout> | undefined;
	let previewSeq = 0;

	$effect(() => {
		const body = {
			groupIds: [...groupIds],
			memberIds: members.map((m) => m.id),
			excludeMemberIds: [...excluded],
			addresses: [...addresses]
		};
		clearTimeout(timer);
		if (!body.groupIds.length && !body.memberIds.length && !body.addresses.length) {
			preview = null;
			previewError = '';
			return;
		}
		const seq = ++previewSeq;
		timer = setTimeout(async () => {
			previewBusy = true;
			try {
				const res = await apiFetch<RecipientsResult>(`${BASE}/recipients/resolve`, {
					method: 'POST',
					body: JSON.stringify(body)
				});
				if (seq === previewSeq) {
					preview = res;
					previewError = '';
				}
			} catch (e) {
				if (seq === previewSeq) {
					preview = null;
					previewError = errorText(e, 'Die Empfänger konnten nicht ermittelt werden.');
				}
			} finally {
				if (seq === previewSeq) previewBusy = false;
			}
		}, 250);
		return () => clearTimeout(timer);
	});

	// --- Ein Eingabefeld für Gruppen und Mitglieder ---------------------------------------------
	let search = $state('');
	let focused = $state(false);
	let memberResults = $state<PickedMember[]>([]);
	let activeIndex = $state(0);
	let searchTimer: ReturnType<typeof setTimeout> | undefined;
	let searchSeq = 0;

	type Option =
		| { kind: 'address'; id: string; label: string }
		| { kind: 'group'; id: string; label: string; color: string | null }
		| { kind: 'member'; id: string; label: string };

	const OPTION_HEADINGS: Record<Option['kind'], string> = {
		address: 'E-Mail-Adresse',
		group: 'Gruppen',
		member: 'Mitglieder'
	};

	/** Gültige, normalisierte Adresse oder `null` (gleiche Regel wie der Server) */
	function asAddress(v: string): string | null {
		const r = emailAddress.safeParse(v.trim().replace(/^<|>$/g, ''));
		return r.success ? r.data : null;
	}
	function addAddresses(list: string[]): boolean {
		const next = [...addresses];
		for (const a of list) {
			if (next.length >= MAX_ADDRESSES) {
				toast.error(`Höchstens ${MAX_ADDRESSES} einzelne Adressen`);
				break;
			}
			if (!next.includes(a)) next.push(a);
		}
		const changed = next.length !== addresses.length;
		addresses = next;
		return changed;
	}
	/** Getippte Adresse übernehmen (Enter, Komma, Semikolon, Verlassen des Felds) */
	function commitTypedAddress(): boolean {
		const a = asAddress(search);
		if (!a) return false;
		addAddresses([a]);
		search = '';
		memberResults = [];
		return true;
	}
	/** Mehrere eingefügte Adressen (z. B. aus einer Mail-Liste) auf einmal übernehmen */
	function onPaste(e: ClipboardEvent) {
		const text = e.clipboardData?.getData('text') ?? '';
		const parts = text.split(/[\s,;]+/).filter(Boolean);
		if (parts.length < 2) return;
		const valid = parts.map(asAddress).filter((a): a is string => !!a);
		if (!valid.length) return;
		e.preventDefault();
		addAddresses(valid);
		const rest = parts.filter((p) => !asAddress(p));
		search = rest.join(' ');
		if (rest.length) toast.warning(`Keine gültige Adresse: ${rest.join(', ')}`);
	}

	const fold = (v: string) =>
		v.toLocaleLowerCase('de').replace(/ß/g, 'ss').normalize('NFD').replace(/\p{M}/gu, '');

	const options = $derived.by<Option[]>(() => {
		const q = fold(search.trim());
		const typed = asAddress(search);
		const addressHit: Option[] =
			typed && !addresses.includes(typed)
				? [{ kind: 'address', id: typed, label: `„${typed}“ hinzufügen` }]
				: [];
		const groupHits = groups
			.filter((g) => !groupIds.includes(g.id) && (!q || fold(g.name).includes(q)))
			.map((g): Option => ({ kind: 'group', id: g.id, label: g.name, color: g.color }));
		const memberHits = memberResults.map(
			(m): Option => ({
				kind: 'member',
				id: m.id,
				label: m.name
			})
		);
		return [...addressHit, ...groupHits, ...memberHits];
	});
	const open = $derived(focused && options.length > 0);

	$effect(() => {
		const q = search.trim();
		clearTimeout(searchTimer);
		// Adressen (mit @) suchen keine Mitglieder; ohne Modul „Mitglieder & Gruppen“ nur Adressen
		if (q.length < 2 || q.includes('@') || senders?.membersEnabled === false) {
			memberResults = [];
			return;
		}
		const seq = ++searchSeq;
		searchTimer = setTimeout(async () => {
			try {
				const res = await apiFetch<{
					items: { id: string; firstName: string; lastName: string }[];
				}>(`${membersBase}/members?search=${encodeURIComponent(q)}&limit=8`);
				if (seq === searchSeq) {
					memberResults = res.items
						.filter((m) => !members.some((x) => x.id === m.id))
						.map((m) => ({ id: m.id, name: `${m.firstName} ${m.lastName}`.trim() }));
				}
			} catch {
				if (seq === searchSeq) memberResults = [];
			}
		}, 250);
		return () => clearTimeout(searchTimer);
	});
	// Treffer ändern sich: Auswahl zurück an den Anfang
	$effect(() => {
		void options.length;
		activeIndex = 0;
	});

	function choose(o: Option) {
		if (o.kind === 'address') addAddresses([o.id]);
		else if (o.kind === 'group') groupIds = [...groupIds, o.id];
		else members = [...members, { id: o.id, name: o.label }];
		search = '';
		memberResults = [];
	}
	function removeMember(id: string) {
		members = members.filter((m) => m.id !== id);
	}
	function removeGroup(id: string) {
		groupIds = groupIds.filter((g) => g !== id);
	}
	function removeAddress(address: string) {
		addresses = addresses.filter((a) => a !== address);
	}
	function excludeMember(id: string) {
		excluded = [...excluded, id];
	}
	function onKey(e: KeyboardEvent) {
		if (e.key === 'ArrowDown' && options.length) {
			e.preventDefault();
			activeIndex = (activeIndex + 1) % options.length;
		} else if (e.key === 'ArrowUp' && options.length) {
			e.preventDefault();
			activeIndex = (activeIndex - 1 + options.length) % options.length;
		} else if (e.key === 'Enter' && open) {
			e.preventDefault();
			const o = options[activeIndex];
			if (o) choose(o);
		} else if ((e.key === ',' || e.key === ';') && commitTypedAddress()) {
			e.preventDefault();
		} else if (e.key === 'Enter' && search.trim()) {
			e.preventDefault();
			commitTypedAddress();
		} else if (e.key === 'Escape') {
			focused = false;
		} else if (e.key === 'Backspace' && !search) {
			if (addresses.length) removeAddress(addresses[addresses.length - 1]!);
			else if (members.length) removeMember(members[members.length - 1]!.id);
			else if (groupIds.length) removeGroup(groupIds[groupIds.length - 1]!);
		}
	}
	const groupById = (id: string) => groups.find((g) => g.id === id);

	// --- Anhänge ---------------------------------------------------------------------------------
	let fileError = $state('');
	const forwardedBytes = $derived(forwarded.reduce((s, f) => s + f.size, 0));
	const totalBytes = $derived(files.reduce((s, f) => s + f.size, 0) + forwardedBytes);
	const attachmentCount = $derived(files.length + forwarded.length);

	function addFiles(list: FileList | null) {
		fileError = '';
		const next = [...files];
		for (const f of Array.from(list ?? [])) {
			if (f.size === 0) fileError = `„${f.name}“ ist leer.`;
			else if (f.size > MAX_FILE_BYTES)
				fileError = `„${f.name}“ ist zu groß (höchstens ${formatSize(MAX_FILE_BYTES)}).`;
			else if (next.length + forwarded.length >= MAX_FILES)
				fileError = `Höchstens ${MAX_FILES} Anhänge.`;
			else if (next.reduce((s, x) => s + x.size, 0) + forwardedBytes + f.size > MAX_TOTAL_BYTES)
				fileError = `Die Anhänge dürfen zusammen höchstens ${formatSize(MAX_TOTAL_BYTES)} groß sein.`;
			else next.push(f);
		}
		files = next;
	}

	const confirmText = $derived(
		`Die Nachricht „${subject.trim()}“ geht als eigene Mail an ${preview?.recipients.length ?? 0} Adressen${
			attachmentCount
				? `, mit ${attachmentCount} ${attachmentCount === 1 ? 'Anhang' : 'Anhängen'}`
				: ''
		}. Das lässt sich nicht zurückholen.`
	);

	// --- Senden ---------------------------------------------------------------------------------
	const layoutOptions = LAYOUTS.map((l) => ({ value: l, label: LAYOUT_LABELS[l] }));

	/** Betreff, der Spam-Filter eher auslöst: Großbuchstaben, viele Ausrufezeichen, Reizwörter */
	const subjectHint = $derived.by(() => {
		const t = subject.trim();
		if (!t) return '';
		const letters = t.replace(/[^\p{L}]/gu, '');
		if (letters.length >= 6 && letters === letters.toUpperCase()) {
			return 'Ein Betreff in Großbuchstaben landet eher im Spam – besser normal schreiben.';
		}
		if ((t.match(/[!?]/g) ?? []).length > 2) {
			return 'Viele Ausrufe- oder Fragezeichen im Betreff erhöhen den Spam-Wert.';
		}
		return '';
	});

	const bodyEmpty = $derived(!bodyHtml.replace(/<[^>]*>/g, '').trim());

	// --- Vorschau (Reiter in „Nachricht“) --------------------------------------------------------
	let messageTab = $state<'write' | 'preview'>('write');
	let mailPreview = $state<MessagePreview | null>(null);
	let mailPreviewError = $state('');
	let mailPreviewTimer: ReturnType<typeof setTimeout> | undefined;
	let mailPreviewSeq = 0;

	// Nur bei geöffnetem Reiter und nach kurzer Pause neu rendern lassen (Server bereinigt wie beim Senden)
	$effect(() => {
		if (messageTab !== 'preview') return;
		const body = { senderKey: senderKey ?? undefined, layout, subject, bodyHtml };
		clearTimeout(mailPreviewTimer);
		const seq = ++mailPreviewSeq;
		mailPreviewTimer = setTimeout(
			async () => {
				try {
					const res = await apiFetch<MessagePreview>(`${BASE}/preview`, {
						method: 'POST',
						body: JSON.stringify(body)
					});
					if (seq === mailPreviewSeq) {
						mailPreview = res;
						mailPreviewError = '';
					}
				} catch (e) {
					if (seq === mailPreviewSeq) {
						mailPreviewError = errorText(e, 'Die Vorschau konnte nicht erstellt werden.');
					}
				}
			},
			// untrack: das Ergebnis selbst darf den Effekt nicht erneut auslösen (Endlosschleife → 429)
			untrack(() => mailPreview) ? 400 : 0
		);
		return () => clearTimeout(mailPreviewTimer);
	});

	const previewTo = $derived.by(() => {
		const list = preview?.recipients ?? [];
		const first = list[0];
		if (!first) return 'Noch keine Empfänger';
		const label = first.name ? `${first.name} <${first.address}>` : first.address;
		return list.length > 1 ? `${label} und ${list.length - 1} weitere (je eigene Mail)` : label;
	});

	function validate(): boolean {
		const e: Record<string, string> = {};
		if (!senderKey) e.senderKey = 'Bitte einen Absender wählen';
		if (!preview || preview.recipients.length === 0) e.recipients = 'Bitte Empfänger auswählen';
		else if (preview.recipients.length > preview.maxRecipients)
			e.recipients = `Höchstens ${preview.maxRecipients} Empfänger auf einmal`;
		if (!subject.trim()) e.subject = 'Bitte einen Betreff eingeben';
		if (bodyEmpty) e.bodyHtml = 'Bitte einen Text eingeben';
		errors = e;
		return Object.keys(e).length === 0;
	}

	function askSend() {
		formError = '';
		if (validate()) confirmOpen = true;
		// Fehler im Text sichtbar machen, auch wenn gerade die Vorschau offen ist
		else if (errors.subject || errors.bodyHtml) messageTab = 'write';
	}

	async function send() {
		busy = true;
		formError = '';
		try {
			const form = new FormData();
			form.set(
				'data',
				JSON.stringify({
					senderKey,
					layout,
					replyTo: replyTo.trim(),
					subject: subject.trim(),
					bodyHtml,
					groupIds,
					memberIds: members.map((m) => m.id),
					excludeMemberIds: excluded,
					addresses,
					...(replyOf ? { replyOf } : {}),
					...(forwardOf ? { forwardOf, forwardAttachmentIds: forwarded.map((a) => a.id) } : {})
				})
			);
			for (const f of files) form.append('files', f);
			const created = await apiFetch<MessageDetail>(`${BASE}/messages`, {
				method: 'POST',
				body: form
			});
			toast.success('Nachricht wird gesendet');
			await dropDraft();
			if (onsent) onsent(created.id);
			else location.assign(`${BASE}/${created.id}`);
		} catch (e) {
			formError = errorText(e, 'Die Nachricht konnte nicht gesendet werden.');
			toast.error(formError);
		} finally {
			busy = false;
		}
	}
</script>

{#if !embedded}
	<PageTitle title={pageTitle} />
{/if}

<div class={cn('flex min-h-0 flex-col', embedded ? 'h-full gap-3' : 'gap-4')}>
	{#if embedded}
		<div class="flex items-center justify-between gap-2">
			<h2 class="truncate text-lg font-semibold tracking-tight">{subject.trim() || pageTitle}</h2>
			<Button variant="ghost" size="icon-sm" aria-label="Schließen" onclick={onclose}>
				<X class="size-4" />
			</Button>
		</div>
	{:else}
		<a
			href={inboxRef ? `${BASE}/inbox/${inboxRef}` : BASE}
			class="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
		>
			<ArrowLeft class="size-4" />
			{inboxRef ? 'Zur Nachricht' : 'Zum Posteingang'}
		</a>
		<PageHeader
			title={pageTitle}
			description="E-Mail an Mitglieder, Gruppen oder einzelne Adressen. Jede Person bekommt ihre eigene Mail – die Empfänger sehen einander nicht."
		/>
	{/if}

	{#if loading}
		<LoadingState label="Lädt …" rows={4} />
	{:else if loadError}
		<Alert variant="destructive"><AlertDescription>{loadError}</AlertDescription></Alert>
	{:else if senders && senders.senders.length === 0}
		<Alert variant="warning">
			<AlertDescription>
				Du hast keine Absenderadresse.
				{senders.personalHint ?? ''}
				Bitte wende dich an die Administration.
			</AlertDescription>
		</Alert>
	{:else if senders}
		<!-- Ein Kasten wie im Mailprogramm: Kopfzeilen, Editor, Leiste unten -->
		<div class={cn('flex min-h-0 flex-col rounded-lg border bg-background', embedded && 'flex-1')}>
			<!-- Von -->
			<div class="flex items-center gap-3 border-b px-3 py-1.5">
				<label for="m-sender" class="w-16 shrink-0 text-sm text-muted-foreground">Von</label>
				<div
					class="min-w-0 flex-1 [&_button]:border-0 [&_button]:bg-transparent [&_button]:px-0 [&_button]:shadow-none dark:[&_button]:bg-transparent"
				>
					<SelectField id="m-sender" label="Von" options={senderOptions} bind:value={senderKey} />
				</div>
			</div>
			{#if errors.senderKey}
				<p class="border-b px-3 py-1 text-xs text-destructive" role="alert">{errors.senderKey}</p>
			{/if}

			<!-- An -->
			<div class="relative border-b px-3 py-1.5">
				<div class="flex items-start gap-3">
					<label for="m-to" class="w-16 shrink-0 pt-1.5 text-sm text-muted-foreground">An</label>
					<div class="min-w-0 flex-1">
						<div class="flex flex-wrap items-center gap-1.5">
							{#each groupIds as gid (gid)}
								{@const g = groupById(gid)}
								<Badge
									variant="outline"
									class="gap-1"
									style={g?.color
										? `background-color:${g.color};color:${contrastTextColor(g.color)};border-color:${g.color}`
										: ''}
								>
									{g?.name ?? 'Gruppe'}
									<button
										type="button"
										class="focus-ring rounded-sm"
										aria-label={`Gruppe ${g?.name ?? ''} entfernen`}
										onclick={() => removeGroup(gid)}
									>
										<X class="size-3" />
									</button>
								</Badge>
							{/each}
							{#each members as m (m.id)}
								<Badge variant="secondary" class="gap-1">
									{m.name}
									<button
										type="button"
										class="focus-ring rounded-sm"
										aria-label={`${m.name} entfernen`}
										onclick={() => removeMember(m.id)}
									>
										<X class="size-3" />
									</button>
								</Badge>
							{/each}
							{#each addresses as a (a)}
								<Badge variant="outline" class="gap-1">
									<Mail class="size-3" aria-hidden="true" />
									{a}
									<button
										type="button"
										class="focus-ring rounded-sm"
										aria-label={`${a} entfernen`}
										onclick={() => removeAddress(a)}
									>
										<X class="size-3" />
									</button>
								</Badge>
							{/each}
							<Input
								id="m-to"
								role="combobox"
								class="h-8 min-w-48 flex-1 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0 dark:bg-transparent"
								aria-expanded={open}
								aria-controls="m-to-list"
								aria-autocomplete="list"
								aria-activedescendant={open ? `m-to-opt-${activeIndex}` : undefined}
								aria-describedby="m-to-hint"
								bind:value={search}
								placeholder={groupIds.length || members.length || addresses.length
									? ''
									: senders?.membersEnabled === false
										? 'E-Mail-Adresse …'
										: 'Gruppe, Mitglied oder E-Mail-Adresse …'}
								autocomplete="off"
								onfocus={() => (focused = true)}
								onblur={() =>
									setTimeout(() => {
										focused = false;
										commitTypedAddress();
									}, 120)}
								onkeydown={onKey}
								onpaste={onPaste}
							/>
						</div>
						<span id="m-to-hint" class="sr-only">
							Gruppe, Name oder E-Mail-Adresse eingeben und mit Enter übernehmen – mehrere Adressen
							lassen sich auch einfügen
						</span>
					</div>
					<button
						type="button"
						class="focus-ring shrink-0 rounded px-1 pt-1.5 text-xs text-muted-foreground hover:text-foreground"
						aria-expanded={showReplyTo || !!replyTo}
						onclick={() => (showReplyTo = !showReplyTo)}
					>
						Antwort an
					</button>
				</div>
				{#if open}
					<ul
						id="m-to-list"
						role="listbox"
						aria-label="Vorschläge"
						class="absolute top-full right-3 left-22 z-20 mt-1 max-h-64 overflow-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
					>
						{#each options as o, i (o.kind + o.id)}
							{#if i === 0 || options[i - 1]!.kind !== o.kind}
								<li
									role="presentation"
									class="px-2 pt-1.5 pb-0.5 text-xs font-medium text-muted-foreground"
								>
									{OPTION_HEADINGS[o.kind]}
								</li>
							{/if}
							<li
								id={`m-to-opt-${i}`}
								role="option"
								aria-selected={i === activeIndex}
								class="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm {i ===
								activeIndex
									? 'bg-muted'
									: ''}"
								onmousedown={(e) => {
									e.preventDefault();
									choose(o);
								}}
								onmouseenter={() => (activeIndex = i)}
							>
								{#if o.kind === 'address'}
									<Mail class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
								{:else if o.kind === 'group'}
									<span
										class="size-3 shrink-0 rounded-full border"
										style:background-color={o.color ?? 'transparent'}
										aria-hidden="true"
									></span>
								{/if}
								{o.label}
							</li>
						{/each}
					</ul>
				{/if}
				<!-- Empfänger-Zusammenfassung -->
				<div aria-live="polite" class="space-y-1.5 pl-19 text-xs">
					{#if errors.recipients}
						<p class="text-destructive" role="alert">{errors.recipients}</p>
					{/if}
					{#if previewBusy && !preview}
						<p class="text-muted-foreground">Empfänger werden ermittelt …</p>
					{:else if previewError}
						<p class="text-destructive" role="alert">{previewError}</p>
					{:else if preview}
						<p class="text-muted-foreground">
							<strong class="text-foreground">{preview.recipients.length}</strong> Adressen
							{#if preview.members}
								von <strong class="text-foreground">{preview.members}</strong> Mitgliedern
							{/if}
							{#if preview.external}
								{preview.members ? '+' : '–'}
								<strong class="text-foreground">{preview.external}</strong>
								{preview.external === 1 ? 'einzelne Adresse' : 'einzelne Adressen'}
							{/if}
							{#if preview.recipients.length > 0}
								·
								<button
									type="button"
									class="text-link underline"
									onclick={() => (showAddresses = !showAddresses)}
								>
									{showAddresses ? 'Liste ausblenden' : 'Liste anzeigen'}
								</button>
							{/if}
							{#if preview.exited}
								· {preview.exited} ausgetretene übersprungen
							{/if}
							{#if excluded.length}
								· {excluded.length} ausgeschlossen
								<button type="button" class="text-link underline" onclick={() => (excluded = [])}>
									zurücksetzen
								</button>
							{/if}
						</p>
						{#if preview.withoutEmail.length}
							<p class="text-warning">
								Ohne E-Mail-Adresse (werden nicht angeschrieben):
								{preview.withoutEmail.map((m) => m.name).join(', ')}
							</p>
						{/if}
						{#if showAddresses}
							<ul class="max-h-48 divide-y overflow-auto rounded-md border text-sm">
								{#each preview.recipients as r (r.address)}
									<li class="flex items-center justify-between gap-2 px-3 py-1">
										<span class="min-w-0 truncate">
											{r.name ? `${r.name} · ${r.address}` : r.address}
										</span>
										{#if r.memberId}
											{@const memberId = r.memberId}
											<button
												type="button"
												class="shrink-0 text-xs text-muted-foreground underline"
												onclick={() => excludeMember(memberId)}
											>
												Mitglied ausschließen
											</button>
										{:else}
											<button
												type="button"
												class="shrink-0 text-xs text-muted-foreground underline"
												onclick={() => removeAddress(r.address)}
											>
												Entfernen
											</button>
										{/if}
									</li>
								{/each}
							</ul>
						{/if}
					{/if}
				</div>
			</div>

			{#if showReplyTo || replyTo}
				<div class="flex items-center gap-3 border-b px-3 py-1.5">
					<label for="m-reply" class="w-16 shrink-0 text-sm text-muted-foreground"
						>Antwort an</label
					>
					<Input
						id="m-reply"
						type="email"
						class="h-8 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0 dark:bg-transparent"
						bind:value={replyTo}
						placeholder={replyToPlaceholder}
						autocomplete="off"
					/>
				</div>
			{/if}

			<!-- Betreff -->
			<div class="flex items-center gap-3 border-b px-3 py-1.5">
				<label for="m-subject" class="w-16 shrink-0 text-sm text-muted-foreground">Betreff</label>
				<div
					class="min-w-0 flex-1 [&_input]:h-8 [&_input]:border-0 [&_input]:bg-transparent [&_input]:px-0 [&_input]:shadow-none [&_input]:focus-visible:ring-0 dark:[&_input]:bg-transparent"
				>
					<AssistInput
						id="m-subject"
						bind:value={subject}
						maxlength={200}
						autocomplete="off"
						assist={subjectAssist}
						source={() => bodyHtml}
					/>
				</div>
			</div>
			{#if errors.subject || subjectHint}
				<p
					class={cn(
						'border-b px-3 py-1 text-xs',
						errors.subject ? 'text-destructive' : 'text-warning'
					)}
					role={errors.subject ? 'alert' : undefined}
				>
					{errors.subject || subjectHint}
				</p>
			{/if}

			<!-- Text bzw. Vorschau -->
			<div class="min-h-0 flex-1 overflow-y-auto">
				{#if messageTab === 'preview'}
					<div class="space-y-2 p-3">
						{#if mailPreviewError}
							<p class="text-sm text-destructive" role="alert">{mailPreviewError}</p>
						{:else if !mailPreview}
							<LoadingState label="Vorschau wird erstellt …" rows={3} />
						{:else}
							<!-- Mail-HTML ohne Skripte; Links öffnen in einem neuen Tab -->
							<iframe
								title="Vorschau der E-Mail"
								srcdoc={mailPreview.html}
								sandbox="allow-popups allow-popups-to-escape-sandbox"
								class="h-[32rem] w-full rounded-md border bg-white"
							></iframe>
							<p class="text-xs text-muted-foreground">
								An {previewTo} · so sieht die Mail ungefähr aus – jedes Mailprogramm stellt sie
								etwas anders dar.
							</p>
						{/if}
					</div>
				{/if}
				<!-- Bleibt beim Wechsel zur Vorschau eingehängt (Editor-Zustand) -->
				<div
					class="[&_.tiptap]:min-h-[18rem] [&>div]:rounded-none [&>div]:border-0"
					hidden={messageTab !== 'write'}
				>
					<AssistRichTextEditor
						id="m-body"
						label="Nachrichtentext"
						bind:value={bodyHtml}
						assist={bodyAssist}
						invalid={!!errors.bodyHtml}
						describedby={errors.bodyHtml ? 'm-body-error' : undefined}
						placeholder="Liebe Eltern, liebe Pfadfinder*innen …"
						minHeight={embedded ? '22rem' : '18rem'}
					/>
					{#if errors.bodyHtml}
						<p id="m-body-error" class="px-3 pb-2 text-xs text-destructive" role="alert">
							{errors.bodyHtml}
						</p>
					{/if}
				</div>
			</div>

			{#if attachmentCount || fileError}
				<div class="space-y-1 border-t px-3 py-2">
					{#if fileError}
						<p class="text-xs text-destructive" role="alert">{fileError}</p>
					{/if}
					<ul class="flex flex-wrap gap-1.5" aria-label="Anhänge">
						{#each forwarded as f (f.id)}
							<li class="flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs">
								<Paperclip class="size-3" aria-hidden="true" />
								<span class="max-w-48 truncate">{f.filename}</span>
								<span class="text-muted-foreground tabular-nums">{formatSize(f.size)}</span>
								<button
									type="button"
									class="focus-ring rounded-sm"
									aria-label={`${f.filename} entfernen`}
									onclick={() => (forwarded = forwarded.filter((x) => x.id !== f.id))}
								>
									<X class="size-3" />
								</button>
							</li>
						{/each}
						{#each files as f, i (f.name + i)}
							<li class="flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs">
								<Paperclip class="size-3" aria-hidden="true" />
								<span class="max-w-48 truncate">{f.name}</span>
								<span class="text-muted-foreground tabular-nums">{formatSize(f.size)}</span>
								<button
									type="button"
									class="focus-ring rounded-sm"
									aria-label={`${f.name} entfernen`}
									onclick={() => (files = files.filter((_, j) => j !== i))}
								>
									<X class="size-3" />
								</button>
							</li>
						{/each}
					</ul>
					{#if attachmentCount}
						<p class="text-[0.6875rem] text-muted-foreground tabular-nums">
							Gesamt {formatSize(totalBytes)} · bis {MAX_FILES} Dateien, je
							{formatSize(MAX_FILE_BYTES)}, zusammen {formatSize(MAX_TOTAL_BYTES)}
						</p>
					{/if}
				</div>
			{/if}

			<!-- Leiste unten -->
			<div class="flex flex-wrap items-center gap-1 border-t px-2 py-2">
				<Button
					variant="ghost"
					size="icon-sm"
					title="Verwerfen"
					aria-label="Verwerfen"
					onclick={discard}
				>
					<Trash2 class="size-4" />
				</Button>
				<Button
					variant="ghost"
					size="icon-sm"
					title="Dateien anhängen"
					aria-label="Dateien anhängen"
					onclick={() => fileInput?.click()}
				>
					<Paperclip class="size-4" />
				</Button>
				<input
					bind:this={fileInput}
					type="file"
					multiple
					class="sr-only"
					tabindex="-1"
					aria-hidden="true"
					onchange={(e) => {
						addFiles(e.currentTarget.files);
						e.currentTarget.value = '';
					}}
				/>
				<Button
					variant="ghost"
					size="icon-sm"
					class={cn(messageTab === 'preview' && 'bg-muted')}
					title={messageTab === 'preview' ? 'Zurück zum Text' : 'Vorschau'}
					aria-label="Vorschau"
					aria-pressed={messageTab === 'preview'}
					onclick={() => (messageTab = messageTab === 'preview' ? 'write' : 'preview')}
				>
					<Eye class="size-4" />
				</Button>
				<div
					class="w-48 [&_button]:h-8 [&_button]:border-0 [&_button]:bg-transparent [&_button]:shadow-none dark:[&_button]:bg-transparent"
				>
					<SelectField
						id="m-layout"
						label="Aussehen"
						options={layoutOptions}
						value={layout}
						onchange={(v) => (layout = (v as MessageLayout) ?? 'stamm')}
					/>
				</div>
				<span class="ml-auto flex flex-wrap items-center gap-2">
					{#if draftSavedAt}
						<span class="text-xs text-muted-foreground">
							Entwurf gespeichert um
							{new Date(draftSavedAt).toLocaleTimeString('de-DE', {
								hour: '2-digit',
								minute: '2-digit'
							})}
						</span>
					{/if}
					<Button variant="ghost" size="sm" onclick={() => saveDraft(true)} disabled={draftBusy}>
						Als Entwurf speichern
					</Button>
					<Button size="sm" onclick={askSend} disabled={busy}>
						<Send class="size-4" />
						{busy ? BUSY_SEND : 'Senden'}
					</Button>
				</span>
			</div>
		</div>

		{#if formError}
			<p class="text-sm text-destructive" role="alert">{formError}</p>
		{/if}
		{#if senders.deliverabilityHint}
			<p class="text-xs text-warning" role="note">{senders.deliverabilityHint}</p>
		{/if}
		{#if senders.personalHint}
			<p class="text-xs text-muted-foreground">{senders.personalHint}</p>
		{/if}
	{/if}
</div>

<ConfirmDialog
	bind:open={confirmOpen}
	title="Nachricht senden?"
	description={confirmText}
	confirmLabel="Jetzt senden"
	onconfirm={send}
/>
