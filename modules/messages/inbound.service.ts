/**
 * Abruf des Catch-all-Postfachs (IMAP) und Ablage im Posteingang.
 *
 * Ablauf je Lauf (`pollInbox`, Job `inbox-poll` jede Minute oder „Jetzt abrufen“):
 * 1. Postfach-Verzeichnis laden (persönliche, Amts-, Gruppen-, Stamm-Adressen) und Adressindex bauen.
 * 2. Bis zu `INBOX_FETCH_LIMIT` Mails aus dem Eingangsordner lesen.
 * 3. Je Mail: parsen → eigene Benachrichtigungen überspringen → Empfänger zuordnen (`Delivered-To` & Co.
 *    zuerst, dann An/Cc) → je Postfach eine Zeile (ohne Treffer: „Nicht zugeordnet“) → Doppelimport über
 *    (Postfach, Message-ID bzw. Hash) ausschließen → Anhänge in den Speicher → EINE Transaktion.
 * 4. Erst danach werden die erfolgreich gespeicherten Mails im IMAP-Postfach in den Ablageordner verschoben;
 *    bricht der Lauf vorher ab, verhindert der Doppelimport-Schutz Duplikate beim nächsten Lauf.
 * 5. Benachrichtigungen (`inbox-notify.service.ts`) und Audit (nur Zähler).
 *
 * Zusatzpostfächer mit eigenem IMAP-Server gleicht `imap-sync.service.ts` im selben Lauf vorher ab (alle Ordner,
 * beide Richtungen).
 * Core-Aufrufe nie innerhalb einer Modul-Transaktion (PGlite).
 */
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import {
	bestEffort,
	core,
	errors,
	inList,
	moduleDb,
	type RequestContext,
	rowsOf,
	safeFileName
} from '$lib/sdk/server';
import { htmlToText, sanitizeInbound, textToHtml } from './html';
import { type ImapConfig, type ImapMessage, openImap } from './imap.client';
import { syncOwnMailboxes } from './imap-sync.service';
import { type ParsedInbound, parseInbound } from './inbound-parse';
import { notifyNewMail } from './inbox-notify.service';
import { buildAddressIndex, routeAddresses, UNASSIGNED } from './mailbox';
import { loadMailboxDirectory, type MailboxEntry } from './mailbox.service';
import {
	INBOX_FETCH_LIMIT,
	INBOX_MAX_BYTES,
	INBOX_SETTING_KEYS,
	INBOX_SPAM_DAYS,
	INBOX_TRASH_DAYS,
	MODULE_ID,
	type PollResult,
	UNASSIGNED_DAYS
} from './schemas';
import { isValidDomain } from './sender';
import { loadSettings } from './sender.service';
import { evaluateSpam, loadSpamEnvironment, type SpamEnvironment } from './spam.service';
import type { SpamVerdict } from './spam-rules';

const mdb = () => moduleDb(MODULE_ID);
const system = () => core.auth.systemContext(MODULE_ID);

export interface InboxConfig extends ImapConfig {
	enabled: boolean;
	retentionDays: number;
}

export async function loadInboxConfig(): Promise<InboxConfig> {
	const s = await core.settings.getMany(Object.values(INBOX_SETTING_KEYS));
	const port = Number(s[INBOX_SETTING_KEYS.port]);
	const days = Number(s[INBOX_SETTING_KEYS.retentionDays]);
	return {
		enabled: s[INBOX_SETTING_KEYS.enabled] === true,
		host: String(s[INBOX_SETTING_KEYS.host] ?? '').trim(),
		port: Number.isInteger(port) && port > 0 && port < 65536 ? port : 993,
		secure: s[INBOX_SETTING_KEYS.secure] !== false,
		user: String(s[INBOX_SETTING_KEYS.user] ?? '').trim(),
		password: String(s[INBOX_SETTING_KEYS.password] ?? ''),
		folder: String(s[INBOX_SETTING_KEYS.folder] ?? '').trim() || 'INBOX',
		processedFolder: String(s[INBOX_SETTING_KEYS.processedFolder] ?? '').trim() || 'Importiert',
		retentionDays: Number.isInteger(days) && days >= 30 ? days : 365
	};
}

/** Fehlende Angaben für den Abruf (leer = vollständig) */
function missingConfig(cfg: InboxConfig): string | null {
	if (!cfg.host || !cfg.user || !cfg.password) {
		return 'IMAP-Server, Benutzer und Passwort fehlen in den Einstellungen des Moduls Nachrichten.';
	}
	return null;
}

/** Eingefügte Zeile (für Benachrichtigungen) */
export interface ImportedMail {
	id: string;
	mailboxKey: string;
	mailboxName: string;
	mailboxAddress: string;
	from: { address: string; name: string | null };
	subject: string;
	text: string;
	notify: boolean;
}

export interface Directory {
	entries: MailboxEntry[];
	index: ReturnType<typeof buildAddressIndex>;
	ownDomains: Set<string>;
}

export async function loadDirectory(): Promise<Directory> {
	const entries = await loadMailboxDirectory();
	const settings = await loadSettings();
	const ownDomains = new Set(entries.map((e) => e.address.split('@').pop() ?? ''));
	if (isValidDomain(settings.domain)) ownDomains.add(settings.domain);
	return { entries, index: buildAddressIndex(entries), ownDomains };
}

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

/** Thread der Mail: über In-Reply-To/References im selben Postfach oder in gesendeten Nachrichten */
async function findThread(mailboxKey: string, parsed: ParsedInbound): Promise<string | null> {
	const refs = [parsed.inReplyTo, ...[...parsed.references].reverse()].filter(
		(r): r is string => !!r
	);
	if (!refs.length) return null;
	return mdb().transaction(async (tx) => {
		const [inbound] = await rowsOf(
			tx,
			sql`SELECT thread_id FROM inbox_messages
				WHERE mailbox_key = ${mailboxKey} AND message_id_header IN (${inList(refs)})
				ORDER BY received_at DESC LIMIT 1`
		);
		if (inbound) return String(inbound.thread_id);
		const [sent] = await rowsOf(
			tx,
			sql`SELECT COALESCE(m.thread_id, m.id) AS thread_id FROM message_recipients r
				JOIN messages m ON m.id = r.message_id
				WHERE r.message_id_header IN (${inList(refs)})
				ORDER BY m.created_at DESC LIMIT 1`
		);
		return sent ? String(sent.thread_id) : null;
	});
}

interface StoredAttachment {
	id: string;
	filename: string;
	contentType: string;
	size: number;
	contentId: string | null;
	inline: boolean;
	path: string;
}

/** Anhänge ablegen; nicht erlaubte Dateitypen werden nur vermerkt */
async function storeAttachments(
	rowId: string,
	parsed: ParsedInbound
): Promise<{ stored: StoredAttachment[]; skipped: StoredAttachment[] }> {
	const stored: StoredAttachment[] = [];
	const skipped: StoredAttachment[] = [];
	for (const a of parsed.attachments) {
		const id = crypto.randomUUID();
		const path = `inbox/${rowId}/${id}-${safeFileName(a.filename, { fallback: 'anhang' })}`;
		const entry = {
			id,
			filename: a.filename,
			contentType: a.contentType,
			size: a.size,
			contentId: a.contentId,
			inline: a.inline,
			path
		};
		try {
			await core.storage.upload(system(), {
				module: MODULE_ID,
				path,
				file: a.content,
				contentType: a.contentType,
				name: a.filename
			});
			stored.push(entry);
		} catch (e) {
			// Speicher nicht eingerichtet → ganze Mail später erneut versuchen
			if ((e as { status?: number })?.status === 503) throw e;
			skipped.push(entry);
		}
	}
	return { stored, skipped };
}

async function removePaths(paths: string[]): Promise<void> {
	if (!paths.length) return;
	await bestEffort('messages.inbox.remove-files', () =>
		core.storage.removeMany(system(), { module: MODULE_ID, paths })
	);
}

/** Festes Ziel (Postfach mit eigenem Server) statt Zuordnung über die Adressen */
export interface FixedTarget {
	key: string;
	name: string;
	address: string;
	/** Ort auf dem Server (Postfach mit eigenem IMAP-Server) und Zustand daraus */
	location?: MailLocation;
}

/** Ort einer Mail auf dem Server und was das in der App bedeutet */
export interface MailLocation {
	path: string;
	uid: number;
	/** App-Ordner (`null` = Posteingang) */
	folderId: string | null;
	/** liegt im Spam-Ordner des Servers */
	spam: boolean;
	/** liegt im Papierkorb des Servers */
	trash: boolean;
	/** liegt im Archiv-Ordner des Servers */
	archive: boolean;
	/** auf dem Server schon gelesen → für diese Konten als gelesen übernehmen */
	seenBy: string[];
	/** Flags auf dem Server (für den laufenden Abgleich gemerkt) */
	seen?: boolean;
	flagged?: boolean;
	/** Benachrichtigen (nicht beim ersten Abgleich eines Ordners) */
	notify: boolean;
	/**
	 * Bestand beim Erstimport: keine Spam-Regeln (sonst schlüge z. B. „viele Mails desselben Absenders in einer
	 * Stunde“ an) – Spam ist nur, was auf dem Server im Spam-Ordner liegt.
	 */
	backfill?: boolean;
}

/** Eine Mail importieren: `true` = erledigt (verschieben), `false` = übersprungen (auch verschieben) */
export async function importOne(
	msg: ImapMessage,
	dir: Directory,
	spamEnv: SpamEnvironment,
	imported: ImportedMail[],
	fixed?: FixedTarget
): Promise<'imported' | 'skipped'> {
	const parsed = await parseInbound(msg.source);
	if (parsed.ownNotification) return 'skipped';
	const verdict: SpamVerdict = fixed?.location?.backfill
		? { spam: false, score: 0, source: null, reasons: [] }
		: await evaluateSpam(spamEnv, parsed);
	const candidates = [
		...parsed.envelopeTo,
		...parsed.to.map((a) => a.address),
		...parsed.cc.map((a) => a.address)
	];
	const route = fixed ? null : routeAddresses(candidates, dir.index, dir.ownDomains);
	const targets: FixedTarget[] = fixed
		? [fixed]
		: route!.targets.map((t) => ({
				key: t.mailbox.key,
				name: t.mailbox.name,
				address: t.address
			}));
	if (route?.unassigned) {
		targets.push({ key: UNASSIGNED, name: 'Nicht zugeordnet', address: route.unassigned.address });
	}
	const dedupeKey = parsed.messageId ?? `sha256:${sha256(msg.source)}`;
	const sanitized = parsed.html ? sanitizeInbound(parsed.html) : { html: '', blockedImages: 0 };
	const bodyHtml = sanitized.html || textToHtml(parsed.text);
	let bodyText = (parsed.text || htmlToText(sanitized.html)).trim();
	if (msg.truncated) {
		const mb = Math.ceil(msg.size / 1024 / 1024);
		bodyText = `[Die Nachricht ist zu groß (${mb} MB) und wurde nur teilweise übernommen; Anhänge fehlen. Sie liegt vollständig im Ablageordner des Postfachs.]\n\n${bodyText}`;
	}
	const from = parsed.from ?? { address: 'unbekannt@invalid', name: null };
	const receivedAt = (parsed.date ?? new Date()).toISOString();

	let added = 0;
	for (const target of targets) {
		const loc = target.location;
		const exists = await mdb().transaction((tx) =>
			rowsOf(
				tx,
				sql`SELECT id FROM inbox_messages WHERE mailbox_key = ${target.key} AND dedupe_key = ${dedupeKey}`
			)
		);
		if (exists.length) {
			// schon da (z. B. auf dem Server verschoben): nur den Ort nachziehen
			if (loc) await relocate(String(exists[0]!.id), loc);
			continue;
		}
		const id = crypto.randomUUID();
		const threadId = (await findThread(target.key, parsed)) ?? id;
		const files = msg.truncated ? { stored: [], skipped: [] } : await storeAttachments(id, parsed);
		let inserted: boolean;
		try {
			inserted = await mdb().transaction(async (tx) => {
				const rows = await rowsOf(
					tx,
					sql`INSERT INTO inbox_messages (id, mailbox_key, mailbox_address, dedupe_key, message_id_header,
							in_reply_to, references_list, thread_id, from_address, from_name, reply_to, to_list, cc_list,
							subject, body_html, body_text, received_at, size, spam, auto_submitted, auth_result,
							unassigned_reason, truncated, skipped_attachments, blocked_images,
							spam_score, spam_reasons, spam_source, folder_id, imap_path, imap_uid, deleted_at, archived_at,
							imap_seen, imap_flagged, starred)
						VALUES (${id}, ${target.key}, ${target.address}, ${dedupeKey}, ${parsed.messageId},
							${parsed.inReplyTo}, ${parsed.references.join(' ') || null}, ${threadId},
							${from.address}, ${from.name}, ${parsed.replyTo},
							${JSON.stringify(parsed.to)}::jsonb, ${JSON.stringify(parsed.cc)}::jsonb,
							${parsed.subject}, ${bodyHtml}, ${bodyText}, ${receivedAt}::timestamptz, ${msg.size},
							${verdict.spam}, ${parsed.autoSubmitted}, ${parsed.authResult},
							${target.key === UNASSIGNED ? (route?.unassigned?.reason ?? 'unknown') : null},
							${msg.truncated},
							${JSON.stringify(files.skipped.map((s) => ({ filename: s.filename, contentType: s.contentType, size: s.size })))}::jsonb,
							${sanitized.blockedImages},
							${verdict.score}, ${JSON.stringify(verdict.reasons)}::jsonb, ${verdict.source},
							${loc?.folderId ?? null}, ${loc?.path ?? null}, ${loc?.uid ?? null},
							${loc?.trash ? sql`now()` : null}, ${loc?.archive ? sql`now()` : null},
							${loc?.seen ?? null}, ${loc?.flagged ?? null}, ${loc?.flagged === true})
						ON CONFLICT (mailbox_key, dedupe_key) DO NOTHING
						RETURNING id`
				);
				if (!rows.length) return false;
				if (loc?.spam && !verdict.spam) {
					await tx.execute(
						sql`UPDATE inbox_messages SET spam = true, spam_source = 'server', spam_marked_at = now()
							WHERE id = ${id}`
					);
				}
				for (const userId of loc?.seenBy ?? []) {
					await tx.execute(
						sql`INSERT INTO inbox_reads (inbox_message_id, user_id) VALUES (${id}, ${userId})
							ON CONFLICT DO NOTHING`
					);
				}
				for (const a of files.stored) {
					await tx.execute(
						sql`INSERT INTO inbox_attachments (id, inbox_message_id, filename, content_type, size,
								content_id, inline, storage_path)
							VALUES (${a.id}, ${id}, ${a.filename}, ${a.contentType}, ${a.size}, ${a.contentId},
								${a.inline}, ${a.path})`
					);
				}
				return true;
			});
		} catch (e) {
			await removePaths(files.stored.map((a) => a.path));
			throw e;
		}
		if (!inserted) {
			await removePaths(files.stored.map((a) => a.path));
			continue;
		}
		added++;
		imported.push({
			id,
			mailboxKey: target.key,
			mailboxName: target.name,
			mailboxAddress: target.address,
			from,
			subject: parsed.subject,
			text: bodyText,
			notify:
				!verdict.spam &&
				!parsed.autoSubmitted &&
				(!loc || (loc.notify && !loc.spam && !loc.trash && loc.seenBy.length === 0))
		});
	}
	// schon vorhanden (Doppelimport): nicht als neu zählen
	return added || targets.length === 0 ? 'imported' : 'skipped';
}

/**
 * Ort einer schon importierten Mail nachziehen (auf dem Server verschoben): Ordner, Spam und Papierkorb
 * folgen dem Server-Ordner.
 */
export async function relocate(id: string, loc: MailLocation): Promise<void> {
	// Nur ein echter Umzug auf dem Server (bisheriger Ort bekannt und anders) setzt Ordner, Papierkorb, Archiv und
	// Spam um. Der erste Treffer (z. B. nach dem Update oder neuen UIDs) ergänzt nur – sonst kämen in der App
	// gelöschte, archivierte oder als Spam markierte Mails zurück. (Alle Ausdrücke sehen die alten Werte.)
	// UID −1: vom Abgleich als verschwunden in den Papierkorb gelegt → Wiederauftauchen gilt als Umzug
	const moved = sql`((imap_path IS NOT NULL AND imap_path <> ${loc.path}) OR imap_uid = -1)`;
	await mdb().transaction((tx) =>
		tx.execute(
			sql`UPDATE inbox_messages SET imap_path = ${loc.path}, imap_uid = ${loc.uid},
					folder_id = CASE WHEN ${moved} OR (imap_path IS NULL AND folder_id IS NULL) THEN ${loc.folderId}
						ELSE folder_id END,
					deleted_at = CASE WHEN ${loc.trash} THEN COALESCE(deleted_at, now())
						WHEN ${moved} THEN NULL ELSE deleted_at END,
					archived_at = CASE WHEN ${loc.archive} THEN COALESCE(archived_at, now())
						WHEN ${moved} THEN NULL ELSE archived_at END,
					spam = CASE WHEN ${loc.spam} THEN true
						WHEN ${moved} AND spam_source IN ('server', 'user') THEN false ELSE spam END,
					spam_source = CASE WHEN ${loc.spam} AND NOT spam THEN 'server'
						WHEN ${moved} AND NOT ${loc.spam} AND spam_source IN ('server', 'user') THEN NULL
						ELSE spam_source END
				WHERE id = ${id}`
		)
	);
}

let current: Promise<PollResult> | null = null;
/** Pause bis zum nächsten Durchgang eines laufenden Erstimports (`null` = keine Abrufe im Hintergrund, für Tests) */
let continueDelayMs: number | null = 1000;
export function setContinueDelayForTests(ms: number | null): void {
	continueDelayMs = ms;
}
let lastSoon = 0;

/** Abgleich sofort im Hintergrund anstoßen (beim Öffnen des Posteingangs), höchstens alle 20 s */
export function pollSoon(): void {
	if (continueDelayMs === null || current || Date.now() - lastSoon < 20_000) return;
	lastSoon = Date.now();
	void pollInbox(system()).catch(() => undefined);
}

/**
 * Ein Abruf. Läuft je Prozess höchstens einmal gleichzeitig (Job und „Jetzt abrufen“ teilen sich den Lauf).
 * Wirft bei Verbindungsfehlern (Job meldet Fehler, Endpunkt 503).
 */
export function pollInbox(ctx: RequestContext): Promise<PollResult> {
	if (!current) {
		current = runPoll(ctx)
			.then(async (r) => {
				await savePollState('ok', r.message);
				// Erstimport läuft noch: gleich weiter statt erst beim nächsten Job in einer Minute
				if (r.pending && continueDelayMs !== null) {
					setTimeout(() => {
						if (!current) void pollInbox(system()).catch(() => undefined);
					}, continueDelayMs);
				}
				return r;
			})
			.catch(async (e: unknown) => {
				await savePollState('error', shortError(e));
				throw e;
			})
			.finally(() => {
				current = null;
			});
	}
	return current;
}

/** Letzten Abruf merken (Anzeige im Posteingang für die Verwaltung) */
async function savePollState(status: 'ok' | 'error', message: string): Promise<void> {
	await bestEffort('messages.inbox.poll-state', () =>
		mdb().transaction((tx) =>
			tx.execute(
				sql`INSERT INTO inbox_poll_state (id, last_at, status, message) VALUES (1, now(), ${status}, ${message})
					ON CONFLICT (id) DO UPDATE SET last_at = now(), status = excluded.status, message = excluded.message`
			)
		)
	);
}

async function runPoll(ctx: RequestContext): Promise<PollResult> {
	const own = await syncOwnMailboxes(ctx);
	const cfg = await loadInboxConfig();
	if (!cfg.enabled) {
		return {
			imported: own.mails,
			skipped: own.skipped,
			failed: own.failed,
			message: own.boxes
				? `${own.mails} Mails aus ${own.boxes} eigenen Postfächern übernommen${own.failed ? `, ${own.failed} Fehler` : ''}${own.remaining ? `; Erstimport: noch ca. ${own.remaining}` : ''}`
				: 'Posteingang ist ausgeschaltet',
			pending: own.remaining > 0
		};
	}
	const catchAll = await runCatchAll(ctx, cfg);
	return {
		imported: catchAll.imported + own.mails,
		skipped: catchAll.skipped + own.skipped,
		failed: catchAll.failed + own.failed,
		message: own.boxes
			? `${catchAll.message}; ${own.mails} aus eigenen Postfächern${own.remaining ? ` (Erstimport: noch ca. ${own.remaining})` : ''}`
			: catchAll.message,
		pending: own.remaining > 0
	};
}

/** Catch-all-Postfach: Mails den Postfächern zuordnen und danach auf dem Server verschieben */
async function runCatchAll(ctx: RequestContext, cfg: InboxConfig): Promise<PollResult> {
	const missing = missingConfig(cfg);
	if (missing) throw errors.unavailable(missing);
	const dir = await loadDirectory();
	let session: Awaited<ReturnType<typeof openImap>>;
	try {
		session = await openImap(cfg);
	} catch (e) {
		throw errors.unavailable(`IMAP-Verbindung fehlgeschlagen: ${shortError(e)}`);
	}
	const imported: ImportedMail[] = [];
	let skipped = 0;
	let failed = 0;
	let mails = 0;
	try {
		const messages = await session.fetch(INBOX_FETCH_LIMIT, INBOX_MAX_BYTES);
		const done: number[] = [];
		// Listen und bekannte Absender nur laden, wenn es etwas zu bewerten gibt (der Job läuft jede Minute)
		const spamEnv = messages.length ? await loadSpamEnvironment(dir.ownDomains) : null;
		for (const msg of messages) {
			try {
				const result = await importOne(msg, dir, spamEnv!, imported);
				if (result === 'skipped') skipped++;
				else mails++;
				done.push(msg.uid);
			} catch (e) {
				failed++;
				console.error(`[messages] Mail ${msg.uid} nicht übernommen:`, shortError(e));
			}
		}
		await session.move(done);
	} finally {
		await session.close().catch(() => undefined);
	}
	if (imported.length) await notifyNewMail(imported, dir.entries);
	if (mails || failed) {
		await core.audit.logFromContext(ctx, 'messages.inbox.received', {
			metadata: { mails, rows: imported.length, skipped, failed }
		});
	}
	return {
		imported: mails,
		skipped,
		failed,
		message: `${mails} Mails übernommen${skipped ? `, ${skipped} übersprungen` : ''}${failed ? `, ${failed} fehlgeschlagen` : ''}`
	};
}

/** Verbindung prüfen (Anmeldung + Ordner öffnen), ohne etwas zu verändern */
export async function testConnection(): Promise<{ ok: true; message: string }> {
	const cfg = await loadInboxConfig();
	const missing = missingConfig(cfg);
	if (missing) throw errors.validation([{ path: ['host'], message: missing }], missing);
	let session: Awaited<ReturnType<typeof openImap>>;
	try {
		session = await openImap(cfg);
	} catch (e) {
		throw errors.unavailable(`IMAP-Verbindung fehlgeschlagen: ${shortError(e)}`);
	}
	await session.close().catch(() => undefined);
	return {
		ok: true,
		message: `Verbindung zu ${cfg.host} hergestellt, Ordner „${cfg.folder}“ geöffnet.`
	};
}

/**
 * Aufbewahrung im Posteingang (Job `cleanup`): Papierkorb nach `INBOX_TRASH_DAYS`, Spam nach
 * `INBOX_SPAM_DAYS` (ab Import bzw. Markierung), „Nicht zugeordnet“
 * nach `UNASSIGNED_DAYS`, alles nach `messages.inbox.retentionDays` Tagen löschen (inkl. Anhänge).
 */
export async function cleanupInbox(): Promise<string> {
	const { retentionDays } = await loadInboxConfig();
	const expired = sql`(i.deleted_at IS NOT NULL AND i.deleted_at < now() - make_interval(days => ${INBOX_TRASH_DAYS}))
		OR (i.spam AND i.deleted_at IS NULL AND COALESCE(i.spam_marked_at, i.imported_at) < now() - make_interval(days => ${INBOX_SPAM_DAYS}))
		OR (i.mailbox_key = ${UNASSIGNED} AND i.imported_at < now() - make_interval(days => ${UNASSIGNED_DAYS}))
		OR i.received_at < now() - make_interval(days => ${retentionDays})`;
	const result = await mdb().transaction(async (tx) => {
		const files = await rowsOf(
			tx,
			sql`SELECT a.storage_path FROM inbox_attachments a JOIN inbox_messages i ON i.id = a.inbox_message_id
				WHERE ${expired}`
		);
		// Mails mit Server-Ort merken, sonst holte der nächste Abgleich sie erneut (sie liegen ja noch dort)
		await tx.execute(
			sql`INSERT INTO imap_skip_uids (mailbox_key, path, uid)
				SELECT i.mailbox_key, i.imap_path, i.imap_uid FROM inbox_messages i
				WHERE (${expired}) AND i.imap_path IS NOT NULL AND i.imap_uid > 0
				ON CONFLICT DO NOTHING`
		);
		const gone = await rowsOf(
			tx,
			sql`DELETE FROM inbox_messages i WHERE ${expired} RETURNING i.id`
		);
		return { paths: files.map((f) => String(f.storage_path)), gone: gone.length };
	});
	await removePaths(result.paths);
	return `${result.gone} Mails im Posteingang entfernt`;
}

/** Kurze Fehlermeldung ohne Zugangsdaten */
function shortError(e: unknown): string {
	const raw = e instanceof Error ? e.message : String(e);
	return raw.replace(/\s+/g, ' ').trim().slice(0, 200) || 'unbekannter Fehler';
}
