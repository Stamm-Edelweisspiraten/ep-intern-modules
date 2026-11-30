/**
 * Abgleich in beide Richtungen für Zusatzpostfächer mit eigenem IMAP-Server – das Postfach bleibt parallel in
 * normalen Mailprogrammen nutzbar.
 *
 * Server → App (`syncOwnMailboxes`, Job jede Minute und beim Öffnen des Posteingangs):
 * - Alle Server-Ordner werden App-Ordner (`inbox_folders.imap_path`); Posteingang = `INBOX`, Spam/Junk → Spam,
 *   Papierkorb → Papierkorb, Gesendet → Ordner „Gesendet (Server)“, Entwürfe/Alle/Markiert werden übersprungen.
 *   Ordner, die es auf dem Server nicht mehr gibt, verschwinden; App-Ordner ohne Server-Ordner werden dort angelegt.
 * - Je Ordner neue UIDs: zuerst nur Kopfdaten; ist die Message-ID schon bekannt (auf dem Server verschoben), wird
 *   nur der Ort nachgezogen, sonst die Mail geladen und importiert (Gelesen-Status vom Server beim ersten Import).
 * - Mails, die auf dem Server verschwunden sind (und nirgends neu auftauchen), kommen in den Papierkorb der App.
 *
 * App → Server (`serverMoveMails`, `serverCreateFolder`, `serverRenameFolder`, `serverDeleteFolders`):
 * Verschieben, Papierkorb, Wiederherstellen, Spam/Kein Spam und Ordner-Änderungen laufen **vor** der Änderung in
 * der App als IMAP-Befehl; schlägt der Server fehl, ändert sich nichts (503). Gelesen bleibt je Person in der App.
 *
 * Je Postfach läuft immer nur ein Vorgang gleichzeitig (Sperre je Prozess).
 */
import { sql } from 'drizzle-orm';
import {
	core,
	errors,
	inList,
	moduleDb,
	type RequestContext,
	rowsOf,
	type Tx
} from '$lib/sdk/server';
import {
	type ImapMailbox,
	imapMailboxes,
	saveImapState,
	shortServerError
} from './extra-mailbox.service';
import { folderDepth } from './folders';
import { type ImapAccount, type ImapFolderInfo, openImapAccount } from './imap.client';
import {
	type ImportedMail,
	importOne,
	loadDirectory,
	type MailLocation,
	relocate
} from './inbound.service';
import { messageIds } from './inbound-parse';
import { notifyNewMail } from './inbox-notify.service';
import { INBOX_MAX_BYTES, MAX_FOLDER_DEPTH, MAX_FOLDERS_PER_MAILBOX, MODULE_ID } from './schemas';
import { loadSpamEnvironment, type SpamEnvironment } from './spam.service';

const mdb = () => moduleDb(MODULE_ID);
const INBOX = 'INBOX';
/**
 * Stapelgröße (Mails je Server-Anfrage) und Zeitbudget je Durchgang über alle Postfächer. Ein laufender Erstimport
 * macht nach dem Budget sofort mit dem nächsten Durchgang weiter (`pending`), sonst kommt der Job jede Minute.
 */
const limits = { chunk: 100, budgetMs: 40_000 };
/** Nur für Tests: kleinere Stapel/Budget */
export function setSyncLimitsForTests(next: Partial<typeof limits> | null): void {
	Object.assign(limits, next ?? { chunk: 100, budgetMs: 40_000 });
}
/** Ordner, deren Mails Kopien aus anderen Ordnern sind oder die nicht in die App gehören */
const SKIPPED_USES = new Set(['\\Drafts', '\\All', '\\Flagged', '\\Important']);
const SENT_NAME = 'Gesendet (Server)';
/** `imap_uid` einer Mail, die auf dem Server verschwunden ist (Ort behalten: taucht sie wieder auf, gilt das als Umzug) */
export const VANISHED_UID = -1;

// --- Sperre je Postfach ------------------------------------------------------------------------

const locks = new Map<string, Promise<unknown>>();
/** `fn` exklusiv je Postfach ausführen (Abgleich und App-Befehle nie gleichzeitig) */
function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
	const prev = locks.get(key) ?? Promise.resolve();
	const next = prev.catch(() => undefined).then(fn);
	const tail = next.catch(() => undefined);
	locks.set(key, tail);
	void tail.then(() => {
		if (locks.get(key) === tail) locks.delete(key);
	});
	return next;
}

const open = (box: ImapMailbox) =>
	openImapAccount({
		host: box.host,
		port: box.port,
		secure: box.secure,
		user: box.user,
		password: box.password
	});

// --- Server → App ------------------------------------------------------------------------------

interface Roles {
	inbox: string;
	trash: string | null;
	junk: string | null;
	archive: string | null;
	/** Ordner, die als App-Ordner erscheinen (inkl. Gesendet und reiner Container) */
	mapped: ImapFolderInfo[];
}

function rolesOf(folders: ImapFolderInfo[]): Roles {
	const byUse = (use: string) =>
		folders.find((f) => f.specialUse === use && !f.noselect)?.path ?? null;
	const inbox = byUse('\\Inbox') ?? INBOX;
	const trash = byUse('\\Trash');
	const junk = byUse('\\Junk');
	const archive = byUse('\\Archive');
	const mapped = folders.filter(
		(f) =>
			f.path !== inbox &&
			f.path !== trash &&
			f.path !== junk &&
			f.path !== archive &&
			!SKIPPED_USES.has(f.specialUse ?? '')
	);
	return { inbox, trash, junk, archive, mapped };
}

const depthOf = (f: ImapFolderInfo) => (f.parentPath ? f.parentPath.split(f.delimiter).length : 0);

interface FolderRow {
	id: string;
	parentId: string | null;
	name: string;
	path: string | null;
}

async function appFolders(tx: Tx, key: string): Promise<FolderRow[]> {
	const rows = await rowsOf(
		tx,
		sql`SELECT id, parent_id, name, imap_path FROM inbox_folders WHERE mailbox_key = ${key}`
	);
	return rows.map((r) => ({
		id: String(r.id),
		parentId: r.parent_id == null ? null : String(r.parent_id),
		name: String(r.name),
		path: r.imap_path == null ? null : String(r.imap_path)
	}));
}

/**
 * Ordnerbaum abgleichen; liefert Server-Pfad → App-Ordner (`null` = Posteingang). Zu tiefe Ordner (> 3 Ebenen)
 * und Ordner über dem Limit landen im nächsthöheren App-Ordner.
 */
async function syncFolders(
	key: string,
	account: ImapAccount,
	folders: ImapFolderInfo[],
	roles: Roles
): Promise<Map<string, string | null>> {
	const delimiter = folders[0]?.delimiter ?? '/';
	const serverPaths = new Set(folders.map((f) => f.path));
	const map = new Map<string, string | null>([[roles.inbox, null]]);
	// 1. Server → App: fehlende Ordner anlegen (Eltern zuerst)
	await mdb().transaction(async (tx) => {
		const all = await appFolders(tx, key);
		const byPath = new Map(all.filter((f) => f.path).map((f) => [f.path!, f]));
		for (const f of [...roles.mapped].sort((a, b) => depthOf(a) - depthOf(b))) {
			const known = byPath.get(f.path);
			if (known) {
				map.set(f.path, known.id);
				continue;
			}
			const parentId =
				!f.parentPath || f.parentPath === roles.inbox ? null : (map.get(f.parentPath) ?? null);
			if (
				all.length >= MAX_FOLDERS_PER_MAILBOX ||
				(parentId && folderDepth(all, parentId) >= MAX_FOLDER_DEPTH)
			) {
				map.set(f.path, parentId);
				continue;
			}
			const name = (f.specialUse === '\\Sent' ? SENT_NAME : f.name).slice(0, 100);
			const same = all.find(
				(a) => a.parentId === parentId && a.name.toLowerCase() === name.toLowerCase()
			);
			if (same && !same.path) {
				// gleichnamiger App-Ordner ohne Server-Ordner → übernehmen
				await tx.execute(sql`UPDATE inbox_folders SET imap_path = ${f.path} WHERE id = ${same.id}`);
				same.path = f.path;
				map.set(f.path, same.id);
				continue;
			}
			if (same) {
				map.set(f.path, same.id);
				continue;
			}
			const id = crypto.randomUUID();
			await tx.execute(
				sql`INSERT INTO inbox_folders (id, mailbox_key, parent_id, name, imap_path)
					VALUES (${id}, ${key}, ${parentId}, ${name}, ${f.path})`
			);
			all.push({ id, parentId, name, path: f.path });
			map.set(f.path, id);
		}
		// 2. Server-Ordner gelöscht oder umbenannt → App-Ordner weg (Mails tauchen am neuen Ort wieder auf).
		//    Nur, wenn die Liste plausibel ist (Posteingang dabei), damit ein Serverfehler nichts löscht.
		if (serverPaths.has(roles.inbox)) {
			const gone = all.filter((f) => f.path && !serverPaths.has(f.path)).map((f) => f.id);
			if (gone.length) {
				await tx.execute(sql`DELETE FROM inbox_folders WHERE id IN (${inList(gone)})`);
				await tx.execute(
					sql`DELETE FROM imap_folder_state WHERE mailbox_key = ${key}
						AND path NOT IN (${inList([...serverPaths])})`
				);
				await tx.execute(
					sql`DELETE FROM imap_skip_uids WHERE mailbox_key = ${key}
						AND path NOT IN (${inList([...serverPaths])})`
				);
			}
		}
	});
	// 3. App → Server: Ordner ohne Server-Ordner dort anlegen (in der App angelegt, Server war nicht erreichbar)
	const pending = await mdb().transaction((tx) => appFolders(tx, key));
	for (const f of sortByDepth(pending).filter((x) => !x.path)) {
		try {
			const path = await createOnServer(account, key, f.id, delimiter);
			map.set(path, f.id);
		} catch (e) {
			console.error('[messages] Ordner auf dem Mailserver anlegen:', shortServerError(e));
		}
	}
	return map;
}

function sortByDepth(all: FolderRow[]): FolderRow[] {
	return [...all].sort((a, b) => folderDepth(all, a.id) - folderDepth(all, b.id));
}

/** Server-Pfad, den ein App-Ordner haben soll: Pfad des Elternordners + Trenner + Name */
async function wantedPath(key: string, folderId: string, delimiter: string): Promise<string> {
	const all = await mdb().transaction((tx) => appFolders(tx, key));
	const f = all.find((x) => x.id === folderId);
	if (!f) throw errors.notFound('Ordner nicht gefunden');
	const clean = f.name.replaceAll(delimiter, '-');
	if (!f.parentId) return clean;
	const parent = all.find((x) => x.id === f.parentId);
	if (!parent?.path) throw errors.unavailable('Der Elternordner ist noch nicht auf dem Mailserver');
	return `${parent.path}${delimiter}${clean}`;
}

async function createOnServer(
	account: ImapAccount,
	key: string,
	folderId: string,
	delimiter: string
): Promise<string> {
	const path = await account.createFolder(await wantedPath(key, folderId, delimiter));
	await mdb().transaction((tx) =>
		tx.execute(sql`UPDATE inbox_folders SET imap_path = ${path} WHERE id = ${folderId}`)
	);
	return path;
}

interface RunContext {
	box: ImapMailbox;
	account: ImapAccount;
	roles: Roles;
	folders: Map<string, string | null>;
	environment: () => Promise<{
		dir: Awaited<ReturnType<typeof loadDirectory>>;
		spam: SpamEnvironment;
	}>;
	imported: ImportedMail[];
	deadline: number;
	counts: { mails: number; moved: number; skipped: number; failed: number; remaining: number };
	error: string | null;
	/** auf dem Server verschwundene Mails (erst am Ende auswerten – sie können in einem späteren Ordner auftauchen) */
	vanished: { id: string; path: string; uid: number }[];
	/** UIDVALIDITY und UIDs aller abgeglichenen Ordner (vorab geholt: liegt eine bekannte Mail noch an ihrem Ort?) */
	server: Map<string, { uidValidity: number; uids: number[]; set: Set<number> }>;
}

function locationOf(
	run: RunContext,
	path: string,
	uid: number,
	seenBy: string[],
	notify: boolean
): MailLocation {
	return {
		path,
		uid,
		folderId: run.folders.get(path) ?? null,
		spam: path === run.roles.junk,
		trash: path === run.roles.trash,
		archive: path === run.roles.archive,
		seenBy,
		notify
	};
}

/**
 * Einen Server-Ordner abgleichen. Neue Mails (UID über `last_uid`) zuerst, aufsteigend; danach der Bestand
 * rückwärts (unter `low_uid`, neueste zuerst), damit beim Erstimport eines großen Postfachs die aktuellen Mails
 * sofort da sind. Stapelweise (`chunk`): Kopfdaten und Inhalte in wenigen Server-Anfragen. Der Stand wird nach
 * jedem Stapel gespeichert; endet das Zeitbudget, macht der nächste Durchgang dort weiter.
 * Liefert die Zahl der noch nicht übernommenen Mails dieses Ordners.
 */
async function syncFolder(run: RunContext, path: string): Promise<number> {
	const key = run.box.key;
	const { uidValidity, uids } = run.server.get(path)!;
	const state = await mdb().transaction(async (tx) => {
		const [row] = await rowsOf(
			tx,
			sql`SELECT uid_validity, last_uid, low_uid FROM imap_folder_state
				WHERE mailbox_key = ${key} AND path = ${path}`
		);
		let last = row ? Number(row.last_uid) : 0;
		let low: number | null = row?.low_uid == null ? null : Number(row.low_uid);
		if (row && Number(row.uid_validity) !== uidValidity) {
			// UIDs neu vergeben: von vorn, Mails werden über die Message-ID wiedererkannt
			last = 0;
			low = null;
			await tx.execute(
				sql`UPDATE inbox_messages SET imap_uid = NULL WHERE mailbox_key = ${key} AND imap_path = ${path}`
			);
			await tx.execute(
				sql`DELETE FROM imap_skip_uids WHERE mailbox_key = ${key} AND path = ${path}`
			);
		}
		// In der App aufgeräumte Mails (Aufbewahrung, Papierkorb): nicht erneut importieren
		const skipped = await rowsOf(
			tx,
			sql`SELECT uid FROM imap_skip_uids WHERE mailbox_key = ${key} AND path = ${path}`
		);
		const known = await rowsOf(
			tx,
			sql`SELECT id, imap_uid, imap_seen, imap_flagged FROM inbox_messages
				WHERE mailbox_key = ${key} AND imap_path = ${path} AND imap_uid > 0`
		);
		const flag = (v: unknown) => (v == null ? null : v === true || v === 't');
		return {
			last,
			low,
			skipped: skipped.map((r) => Number(r.uid)),
			known: known.map((k) => ({
				id: String(k.id),
				uid: Number(k.imap_uid),
				seen: flag(k.imap_seen),
				flagged: flag(k.imap_flagged)
			}))
		};
	});
	const onServer = new Set(uids);
	for (const k of state.known) {
		if (!onServer.has(k.uid)) run.vanished.push({ id: k.id, path, uid: k.uid });
	}
	const knownUids = new Set([...state.known.map((k) => k.uid), ...state.skipped]);
	const goneSkips = state.skipped.filter((u) => !onServer.has(u));
	if (goneSkips.length) {
		await mdb().transaction((tx) =>
			tx.execute(
				sql`DELETE FROM imap_skip_uids WHERE mailbox_key = ${key} AND path = ${path}
					AND uid IN (${inList(goneSkips)})`
			)
		);
	}
	if (state.known.length) await syncFlags(run, path, state.known);
	// Erstabgleich: alles bis zur höchsten UID ist Bestand (rückwärts, ohne Benachrichtigung)
	const initial = state.low === null;
	let last = initial ? (uids.at(-1) ?? 0) : state.last;
	let low = initial ? last + 1 : state.low!;
	const newer = uids.filter((u) => u > last && !knownUids.has(u));
	const older = uids.filter((u) => u < low && !knownUids.has(u)).reverse();
	const save = () =>
		mdb().transaction((tx) =>
			tx.execute(
				sql`INSERT INTO imap_folder_state (mailbox_key, path, uid_validity, last_uid, low_uid)
					VALUES (${key}, ${path}, ${uidValidity}, ${last}, ${low})
					ON CONFLICT (mailbox_key, path) DO UPDATE
						SET uid_validity = excluded.uid_validity, last_uid = excluded.last_uid,
							low_uid = excluded.low_uid`
			)
		);
	let doneNewer = 0;
	let doneOlder = 0;
	// 1. neue Mails (aufsteigend, mit Benachrichtigung)
	while (doneNewer < newer.length && !run.error) {
		const chunk = newer.slice(doneNewer, doneNewer + limits.chunk);
		const ok = await importChunk(run, path, chunk, { notify: true, backfill: false });
		if (ok > 0) last = chunk[ok - 1]!;
		doneNewer += ok;
		await save();
		if (ok < chunk.length || Date.now() > run.deadline) break;
	}
	// 2. Bestand (absteigend, neueste zuerst)
	// (mindestens ein Stapel je Durchgang, damit es auch bei knappem Budget vorangeht)
	while (doneOlder < older.length && !run.error) {
		const chunk = older.slice(doneOlder, doneOlder + limits.chunk);
		const ok = await importChunk(run, path, chunk, { notify: false, backfill: true });
		if (ok > 0) low = chunk[ok - 1]!;
		doneOlder += ok;
		await save();
		if (ok < chunk.length || Date.now() > run.deadline) break;
	}
	if (doneOlder === older.length) low = Math.min(low, 1);
	await save();
	return newer.length - doneNewer + (older.length - doneOlder);
}

/**
 * Ein Stapel UIDs: Kopfdaten holen; schon bekannte Mails (Message-ID) nur verorten, die übrigen in einer
 * Anfrage laden und importieren. Liefert, wie viele vom Anfang des Stapels erledigt sind (bei einem Fehler weniger).
 */
async function importChunk(
	run: RunContext,
	path: string,
	chunk: number[],
	opts: { notify: boolean; backfill: boolean }
): Promise<number> {
	const key = run.box.key;
	try {
		const envelopes = await run.account.envelopes(path, chunk);
		const byUid = new Map(envelopes.map((e) => [e.uid, e]));
		const ids = new Map(envelopes.map((e) => [e.uid, messageIds(e.messageId)[0] ?? null] as const));
		const wanted = [...new Set([...ids.values()].filter((v): v is string => !!v))];
		const existing = new Map<string, { id: string; stillThere: boolean }>();
		if (wanted.length) {
			const rows = await mdb().transaction((tx) =>
				rowsOf(
					tx,
					sql`SELECT id, dedupe_key, imap_path, imap_uid FROM inbox_messages
						WHERE mailbox_key = ${key} AND dedupe_key IN (${inList(wanted)})`
				)
			);
			for (const r of rows) {
				// liegt die bekannte Mail noch an ihrem Ort, ist diese hier nur eine Kopie (z. B. in „Gesendet“)
				const stillThere =
					r.imap_path != null &&
					Number(r.imap_uid ?? 0) > 0 &&
					!!run.server.get(String(r.imap_path))?.set.has(Number(r.imap_uid));
				existing.set(String(r.dedupe_key), { id: String(r.id), stillThere });
			}
		}
		const download = envelopes.filter((e) => {
			const mid = ids.get(e.uid);
			return !mid || !existing.has(mid);
		});
		const sources = download.length
			? await run.account.sources(
					path,
					download.map((e) => ({ uid: e.uid, size: e.size })),
					INBOX_MAX_BYTES
				)
			: new Map();
		const env = download.length ? await run.environment() : null;
		const readers = env?.dir.entries.find((e) => e.key === key)?.userIds ?? [];
		for (const [i, uid] of chunk.entries()) {
			try {
				const e = byUid.get(uid);
				if (!e) continue; // inzwischen verschwunden
				const mid = ids.get(uid);
				const known = mid ? existing.get(mid) : undefined;
				if (known?.stillThere) {
					run.counts.skipped++;
					continue;
				}
				if (known) {
					await relocate(known.id, locationOf(run, path, uid, [], false));
					run.counts.moved++;
					continue;
				}
				const msg = sources.get(uid);
				// Inhalt fehlt (Server-Aussetzer): als Fehler werten, damit der nächste Durchgang es erneut versucht
				if (!msg || !env) throw new Error('Inhalt nicht geliefert');
				const loc = {
					...locationOf(run, path, uid, e.seen ? readers : [], opts.notify),
					seen: e.seen,
					flagged: e.flagged
				};
				const result = await importOne(msg, env.dir, env.spam, run.imported, {
					key,
					name: run.box.name,
					address: run.box.address,
					location: { ...loc, backfill: opts.backfill }
				});
				if (result === 'skipped') run.counts.skipped++;
				else run.counts.mails++;
			} catch (err) {
				run.counts.failed++;
				run.error = `Mail ${uid} in „${path}“ nicht übernommen: ${shortServerError(err)}`;
				return i;
			}
		}
		return chunk.length;
	} catch (err) {
		run.counts.failed++;
		run.error = `Abruf aus „${path}“ fehlgeschlagen: ${shortServerError(err)}`;
		return 0;
	}
}

/**
 * Gelesen und Markierung aus dem Mailprogramm übernehmen: nur wenn sich das Flag auf dem Server seit dem letzten
 * Abgleich geändert hat (sonst bliebe der Gelesen-Stand je Person in der App nie bestehen). Gelesen gilt dann für
 * alle mit Zugriff, ungelesen ebenso; der Stern folgt `\Flagged`.
 */
async function syncFlags(
	run: RunContext,
	path: string,
	known: { id: string; uid: number; seen: boolean | null; flagged: boolean | null }[]
): Promise<void> {
	const flags = await run.account.flags(path);
	const changes = known.flatMap((k) => {
		const f = flags.get(k.uid);
		return f && (f.seen !== k.seen || f.flagged !== k.flagged) ? [{ k, f }] : [];
	});
	if (!changes.length) return;
	const readers = changes.some(({ k, f }) => f.seen && k.seen !== true)
		? ((await run.environment()).dir.entries.find((e) => e.key === run.box.key)?.userIds ?? [])
		: [];
	await mdb().transaction(async (tx) => {
		for (const { k, f } of changes) {
			if (f.seen && k.seen !== true) {
				for (const userId of readers) {
					await tx.execute(
						sql`INSERT INTO inbox_reads (inbox_message_id, user_id) VALUES (${k.id}, ${userId})
							ON CONFLICT DO NOTHING`
					);
				}
			} else if (!f.seen && k.seen === true) {
				await tx.execute(sql`DELETE FROM inbox_reads WHERE inbox_message_id = ${k.id}`);
			}
			// Altbestand ohne gemerktes Flag: nur einen gesetzten Stern übernehmen
			const starred = k.flagged === null && !f.flagged ? null : f.flagged;
			await tx.execute(
				sql`UPDATE inbox_messages SET imap_seen = ${f.seen}, imap_flagged = ${f.flagged},
						starred = COALESCE(${starred}::boolean, starred)
					WHERE id = ${k.id}`
			);
		}
	});
}

/** Auf dem Server verschwundene Mails (gelöscht oder in nicht abgeglichene Ordner) → Papierkorb der App */
async function settleVanished(run: RunContext): Promise<void> {
	if (!run.vanished.length) return;
	await mdb().transaction(async (tx) => {
		for (const v of run.vanished) {
			await tx.execute(
				sql`UPDATE inbox_messages SET imap_uid = ${VANISHED_UID},
						deleted_at = COALESCE(deleted_at, now())
					WHERE id = ${v.id} AND imap_path = ${v.path} AND imap_uid = ${v.uid}`
			);
		}
	});
}

async function syncMailbox(
	box: ImapMailbox,
	environment: RunContext['environment'],
	imported: ImportedMail[],
	deadline: number
): Promise<RunContext['counts']> {
	const counts = { mails: 0, moved: 0, skipped: 0, failed: 0, remaining: 0 };
	let account: ImapAccount;
	try {
		account = await open(box);
	} catch (e) {
		await saveImapState(box.id, {
			status: 'error',
			message: `Verbindung fehlgeschlagen: ${shortServerError(e)}`
		});
		counts.failed++;
		return counts;
	}
	try {
		await withLock(box.key, async () => {
			const list = await account.listFolders();
			const roles = rolesOf(list);
			const run: RunContext = {
				box,
				account,
				roles,
				folders: await syncFolders(box.key, account, list, roles),
				environment,
				imported,
				deadline,
				counts,
				error: null,
				vanished: [],
				server: new Map()
			};
			const selectable = new Set(list.filter((f) => !f.noselect).map((f) => f.path));
			const paths = [
				roles.inbox,
				...roles.mapped.map((f) => f.path),
				...(roles.junk ? [roles.junk] : []),
				...(roles.archive ? [roles.archive] : []),
				...(roles.trash ? [roles.trash] : [])
			].filter((p) => selectable.has(p));
			// UIDs aller Ordner vorab (eine SEARCH je Ordner): so ist klar, ob eine bekannte Mail noch an ihrem Ort liegt
			for (const path of paths) {
				const r = await account.uids(path);
				run.server.set(path, { ...r, set: new Set(r.uids) });
			}
			let complete = true;
			for (const path of paths) {
				// der Posteingang kommt immer dran, weitere Ordner nur im Zeitbudget
				if (path !== roles.inbox && Date.now() > deadline) {
					complete = false;
					break;
				}
				counts.remaining += await syncFolder(run, path);
				if (run.error) break;
			}
			if (counts.remaining) complete = false;
			// nur nach einem vollständigen Durchlauf, sonst könnte eine verschobene Mail fälschlich im Papierkorb landen
			if (complete && !run.error) await settleVanished(run);
			await saveImapState(box.id, {
				status: run.error ? 'error' : 'ok',
				message:
					run.error ??
					(counts.remaining
						? `Erstimport: ${counts.mails} übernommen, noch ca. ${counts.remaining} Mails`
						: `${counts.mails} neu, ${counts.moved} verschoben${complete ? '' : ' (wird fortgesetzt)'}`),
				trash: roles.trash,
				junk: roles.junk,
				archive: roles.archive
			});
		});
	} catch (e) {
		counts.failed++;
		await saveImapState(box.id, { status: 'error', message: shortServerError(e) });
	} finally {
		await account.close().catch(() => undefined);
	}
	return counts;
}

/** Alle Postfächer mit eigenem IMAP-Server abgleichen (ein Fehler hält die anderen nicht auf) */
export async function syncOwnMailboxes(
	ctx: RequestContext
): Promise<{ boxes: number; mails: number; skipped: number; failed: number; remaining: number }> {
	const boxes = await imapMailboxes();
	const total = { boxes: boxes.length, mails: 0, skipped: 0, failed: 0, remaining: 0 };
	if (!boxes.length) return total;
	let env: Promise<{
		dir: Awaited<ReturnType<typeof loadDirectory>>;
		spam: SpamEnvironment;
	}> | null = null;
	// Verzeichnis und Spam-Umgebung erst laden, wenn wirklich eine Mail importiert wird
	const environment = () =>
		(env ??= loadDirectory().then(async (dir) => ({
			dir,
			spam: await loadSpamEnvironment(dir.ownDomains)
		})));
	const imported: ImportedMail[] = [];
	const deadline = Date.now() + limits.budgetMs;
	for (const box of boxes) {
		const r = await syncMailbox(box, environment, imported, deadline);
		total.mails += r.mails;
		total.skipped += r.skipped;
		total.failed += r.failed;
		total.remaining += r.remaining;
	}
	if (imported.length) await notifyNewMail(imported, (await environment()).dir.entries);
	if (total.mails || total.failed) {
		await core.audit.logFromContext(ctx, 'messages.inbox.received', {
			metadata: {
				mails: total.mails,
				rows: imported.length,
				skipped: total.skipped,
				failed: total.failed,
				ownServers: true
			}
		});
	}
	return total;
}

// --- App → Server ------------------------------------------------------------------------------

/** Postfach mit eigenem IMAP-Server zum Schlüssel (sonst `null` = nichts auf dem Server zu tun) */
async function serverBox(key: string): Promise<ImapMailbox | null> {
	if (!key.startsWith('extra:')) return null;
	return (await imapMailboxes()).find((b) => b.key === key) ?? null;
}

/** Befehl auf dem Server; Fehler → 503, in der App ändert sich dann nichts */
async function onServer<T>(box: ImapMailbox, fn: (account: ImapAccount) => Promise<T>): Promise<T> {
	return withLock(box.key, async () => {
		let account: ImapAccount | null = null;
		try {
			account = await open(box);
			return await fn(account);
		} catch (e) {
			if ((e as { status?: number })?.status) throw e;
			throw errors.unavailable(`Mailserver von „${box.name}“: ${shortServerError(e)}`);
		} finally {
			await account?.close().catch(() => undefined);
		}
	});
}

/** Sonderordner des Servers (Posteingang, Gesendet, Papierkorb …): nie umbenennen, verschieben oder löschen */
function isSystemFolder(f: ImapFolderInfo | undefined): boolean {
	return !!f && (f.path.toUpperCase() === INBOX || !!f.specialUse);
}
const systemFolderError = (what: string) =>
	errors.validation([
		{
			path: ['id'],
			message: `Ordner des Mailservers wie „Gesendet“ oder „Papierkorb“ lassen sich hier nicht ${what}`
		}
	]);

/** Postfach-Schlüssel der Mails (nur solche mit Server-Ort) */
async function keysOf(ids: string[]): Promise<string[]> {
	const rows = await mdb().transaction((tx) =>
		rowsOf(
			tx,
			sql`SELECT DISTINCT mailbox_key FROM inbox_messages
				WHERE id IN (${inList(ids)}) AND imap_path IS NOT NULL AND (imap_uid IS NULL OR imap_uid > 0)`
		)
	);
	return rows.map((r) => String(r.mailbox_key));
}

/** Server-Ort der Mails eines Postfachs – erst unter der Sperre lesen, ein laufender Abgleich kann ihn ändern */
function locatedRows(key: string, ids: string[]) {
	return mdb().transaction((tx) =>
		rowsOf(
			tx,
			sql`SELECT id, folder_id, imap_path, imap_uid, imap_seen, imap_flagged FROM inbox_messages
				WHERE id IN (${inList(ids)}) AND mailbox_key = ${key}
					AND imap_path IS NOT NULL AND (imap_uid IS NULL OR imap_uid > 0)`
		)
	);
}

export type ServerTarget =
	| { folderId: string | null }
	| { trash: true }
	| { restore: true }
	| { junk: true }
	| { unjunk: true }
	| { archive: true }
	| { unarchive: true };

/**
 * Mails auf dem Server verschieben (vor der Änderung in der App). Mails ohne Server-Ort und Postfächer ohne
 * eigenen Server werden übersprungen; fehlt dem Server ein Papierkorb/Spam-Ordner, bleibt die Mail dort liegen.
 */
export async function serverMoveMails(ids: string[], target: ServerTarget): Promise<void> {
	if (!ids.length) return;
	for (const key of await keysOf(ids)) {
		const box = await serverBox(key);
		if (!box) continue;
		await onServer(box, async (account) => {
			const list = await locatedRows(key, ids);
			if (!list.length) return;
			if (list.some((r) => r.imap_uid == null)) {
				// nach einem Verschieben ohne UIDPLUS kennt erst der nächste Abgleich die neue UID
				throw errors.conflict(
					'Der Mailserver gleicht diese Nachricht gerade ab – bitte in einer Minute erneut versuchen'
				);
			}
			const folders = await mdb().transaction((tx) => appFolders(tx, key));
			const delimiter = (await account.listFolders())[0]?.delimiter ?? '/';
			const pathOfFolder = async (folderId: string | null) => {
				if (!folderId) return INBOX;
				const f = folders.find((x) => x.id === folderId);
				if (f?.path) return f.path;
				return createOnServer(account, key, folderId, delimiter);
			};
			const groups = new Map<string, { src: string; dst: string; uids: number[]; ids: string[] }>();
			for (const r of list) {
				const src = String(r.imap_path);
				const own = r.folder_id == null ? null : String(r.folder_id);
				let dst: string | null = null;
				if ('folderId' in target) dst = await pathOfFolder(target.folderId);
				else if ('trash' in target) dst = box.trash;
				else if ('junk' in target) dst = box.junk;
				else if ('restore' in target) dst = src === box.trash ? await pathOfFolder(own) : null;
				else if ('unjunk' in target) dst = src === box.junk ? INBOX : null;
				else if ('archive' in target) dst = box.archive;
				else if ('unarchive' in target) dst = src === box.archive ? await pathOfFolder(own) : null;
				if (!dst || dst === src) continue;
				const g = groups.get(`${src}\n${dst}`) ?? { src, dst, uids: [], ids: [] };
				g.uids.push(Number(r.imap_uid));
				g.ids.push(String(r.id));
				groups.set(`${src}\n${dst}`, g);
			}
			for (const g of groups.values()) {
				const uidMap = await account.move(g.src, g.uids, g.dst);
				await mdb().transaction(async (tx) => {
					for (let i = 0; i < g.ids.length; i++) {
						// ohne UIDPLUS ist die neue UID unbekannt – der nächste Abgleich findet die Mail über die Message-ID
						await tx.execute(
							sql`UPDATE inbox_messages SET imap_path = ${g.dst}, imap_uid = ${uidMap.get(g.uids[i]!) ?? null}
								WHERE id = ${g.ids[i]!}`
						);
					}
				});
			}
		});
	}
}

/** Neu angelegten App-Ordner auf dem Server anlegen (Fehler → 503; der Aufrufer nimmt den Ordner zurück) */
export async function serverCreateFolder(key: string, folderId: string): Promise<void> {
	const box = await serverBox(key);
	if (!box) return;
	await onServer(box, async (account) => {
		// ein Abgleich während des Wartens auf die Sperre kann ihn schon angelegt haben
		const current = (await mdb().transaction((tx) => appFolders(tx, key))).find(
			(f) => f.id === folderId
		);
		if (!current || current.path) return;
		const delimiter = (await account.listFolders())[0]?.delimiter ?? '/';
		await createOnServer(account, key, folderId, delimiter);
	});
}

/**
 * Umbenannten/verschobenen App-Ordner auf dem Server nachziehen; Pfade von Unterordnern, Mails und Abgleich-Stand
 * werden mit umgeschrieben (UIDs bleiben beim Umbenennen erhalten). Sonderordner des Servers → 422.
 */
export async function serverRenameFolder(key: string, folderId: string): Promise<void> {
	const box = await serverBox(key);
	if (!box) return;
	await onServer(box, async (account) => {
		const folders = await mdb().transaction((tx) => appFolders(tx, key));
		const old = folders.find((f) => f.id === folderId)?.path;
		if (!old) return; // noch nicht auf dem Server – der nächste Abgleich legt ihn an
		const list = await account.listFolders();
		if (isSystemFolder(list.find((f) => f.path === old)))
			throw systemFolderError('umbenennen oder verschieben');
		const delimiter = list[0]?.delimiter ?? '/';
		const wanted = await wantedPath(key, folderId, delimiter);
		if (wanted === old) return;
		const path = await account.renameFolder(old, wanted);
		// Zeichen zählen in SQL (Emoji sind in JS zwei Einheiten, in Postgres ein Zeichen)
		const swap = (col: string) => sql`${path} || substr(${sql.raw(col)}, char_length(${old}) + 1)`;
		const under = (col: string) =>
			sql`(${sql.raw(col)} = ${old} OR ${sql.raw(col)} LIKE ${`${old.replace(/[\\%_]/g, '\\$&')}${delimiter}%`})`;
		await mdb().transaction(async (tx) => {
			await tx.execute(
				sql`UPDATE inbox_folders SET imap_path = ${swap('imap_path')}
					WHERE mailbox_key = ${key} AND ${under('imap_path')}`
			);
			await tx.execute(
				sql`UPDATE inbox_messages SET imap_path = ${swap('imap_path')}
					WHERE mailbox_key = ${key} AND ${under('imap_path')}`
			);
			await tx.execute(
				sql`UPDATE imap_folder_state SET path = ${swap('path')}
					WHERE mailbox_key = ${key} AND ${under('path')}`
			);
			await tx.execute(
				sql`UPDATE imap_skip_uids SET path = ${swap('path')}
					WHERE mailbox_key = ${key} AND ${under('path')}`
			);
		});
	});
}

/**
 * Ordner (samt Unterordnern) auf dem Server löschen: vorher alle Mails darin in den Posteingang verschieben –
 * wie in der App geht nichts verloren. Erfasst auch Server-Unterordner ohne eigenen App-Ordner (zu tief).
 * Sonderordner des Servers → 422.
 */
export async function serverDeleteFolders(key: string, folderIds: string[]): Promise<void> {
	const box = await serverBox(key);
	if (!box) return;
	await onServer(box, async (account) => {
		const folders = await mdb().transaction((tx) => appFolders(tx, key));
		const roots = folders.filter((f) => folderIds.includes(f.id) && f.path).map((f) => f.path!);
		if (!roots.length) return;
		const list = await account.listFolders();
		const delimiter = list[0]?.delimiter ?? '/';
		const doomed = list
			.filter((f) => roots.some((r) => f.path === r || f.path.startsWith(`${r}${delimiter}`)))
			.sort((a, b) => b.path.split(delimiter).length - a.path.split(delimiter).length);
		if (doomed.some(isSystemFolder)) throw systemFolderError('löschen');
		for (const f of doomed) {
			const path = f.path;
			const { uids } = f.noselect ? { uids: [] } : await account.uids(path);
			const uidMap = uids.length
				? await account.move(path, uids, INBOX)
				: new Map<number, number>();
			await mdb().transaction(async (tx) => {
				const skipped = await rowsOf(
					tx,
					sql`SELECT uid FROM imap_skip_uids WHERE mailbox_key = ${key} AND path = ${path}`
				);
				for (const r of skipped) {
					const moved = uidMap.get(Number(r.uid));
					if (moved) {
						await tx.execute(
							sql`INSERT INTO imap_skip_uids (mailbox_key, path, uid) VALUES (${key}, ${INBOX}, ${moved})
								ON CONFLICT DO NOTHING`
						);
					}
				}
				const rows = await rowsOf(
					tx,
					sql`SELECT id, imap_uid FROM inbox_messages WHERE mailbox_key = ${key} AND imap_path = ${path}`
				);
				for (const r of rows) {
					await tx.execute(
						sql`UPDATE inbox_messages SET imap_path = ${INBOX},
								imap_uid = ${uidMap.get(Number(r.imap_uid)) ?? null}
							WHERE id = ${String(r.id)}`
					);
				}
				await tx.execute(
					sql`DELETE FROM imap_folder_state WHERE mailbox_key = ${key} AND path = ${path}`
				);
				await tx.execute(
					sql`DELETE FROM imap_skip_uids WHERE mailbox_key = ${key} AND path = ${path}`
				);
			});
			await account.deleteFolder(path);
		}
	});
}

/**
 * Gelesen bzw. Stern aus der App auf den Server übertragen (`\\Seen`, `\\Flagged`), damit das Mailprogramm
 * dasselbe zeigt. Nur Mails, deren gemerktes Flag abweicht; Fehler werden nur protokolliert – in der App bleibt
 * die Änderung. Aufrufer warten nicht darauf (die Sperre kann während eines Abgleichs dauern).
 */
export async function serverSetFlags(
	ids: string[],
	flag: 'seen' | 'flagged',
	on: boolean
): Promise<void> {
	if (!ids.length) return;
	try {
		for (const key of await keysOf(ids)) {
			const box = await serverBox(key);
			if (!box) continue;
			await onServer(box, async (account) => {
				const stored = (r: Record<string, unknown>) => {
					const v = flag === 'seen' ? r.imap_seen : r.imap_flagged;
					return v === true || v === 't';
				};
				const list = (await locatedRows(key, ids)).filter(
					(r) => r.imap_uid != null && stored(r) !== on
				);
				if (!list.length) return;
				const byPath = new Map<string, typeof list>();
				for (const r of list) {
					byPath.set(String(r.imap_path), [...(byPath.get(String(r.imap_path)) ?? []), r]);
				}
				for (const [path, items] of byPath) {
					await account.setFlag(
						path,
						items.map((r) => Number(r.imap_uid)),
						flag,
						on
					);
				}
				const done = list.map((r) => String(r.id));
				await mdb().transaction((tx) =>
					tx.execute(
						flag === 'seen'
							? sql`UPDATE inbox_messages SET imap_seen = ${on} WHERE id IN (${inList(done)})`
							: sql`UPDATE inbox_messages SET imap_flagged = ${on} WHERE id IN (${inList(done)})`
					)
				);
			});
		}
	} catch (e) {
		console.error('[messages] Flag auf dem Mailserver setzen:', shortServerError(e));
	}
}
