/**
 * Dünne Hülle um `imapflow` für den Abruf des Catch-all-Postfachs: Nachrichten des Eingangsordners lesen
 * (zu große nur angeschnitten) und nach erfolgreichem Import in den Ablageordner verschieben.
 * Tests ersetzen die Verbindung über `setImapConnectorForTests`.
 */
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';

export interface ImapConfig {
	host: string;
	port: number;
	secure: boolean;
	user: string;
	password: string;
	/** Ordner mit neuen Mails (Standard `INBOX`) */
	folder: string;
	/** Ablage nach dem Import (wird bei Bedarf angelegt) */
	processedFolder: string;
}

export interface ImapMessage {
	uid: number;
	/** Größe laut Server (Bytes) */
	size: number;
	/** Rohtext; bei zu großen Mails nur der Anfang (`truncated`) */
	source: Buffer;
	truncated: boolean;
}

export interface ImapSession {
	/** Höchstens `limit` Nachrichten des Eingangsordners (älteste zuerst) */
	fetch(limit: number, maxBytes: number): Promise<ImapMessage[]>;
	/** Nachrichten (UIDs) in den Ablageordner verschieben */
	move(uids: number[]): Promise<void>;
	close(): Promise<void>;
}

export type ImapConnector = (config: ImapConfig) => Promise<ImapSession>;

/** Bei zu großen Mails nur so viel lesen (Kopfzeilen und Anfang des Textes) */
const HEAD_BYTES = 256 * 1024;
/** Höchstens so viele Bytes je Abruf mehrerer Mails (Speicher) */
const BATCH_BYTES = 40 * 1024 * 1024;

async function connectImapFlow(config: ImapConfig): Promise<ImapSession> {
	const client = new ImapFlow({
		host: config.host,
		port: config.port,
		secure: config.secure,
		auth: { user: config.user, pass: config.password },
		logger: false,
		connectionTimeout: 15_000,
		greetingTimeout: 15_000,
		socketTimeout: 120_000
	});
	// Ohne Listener beendet ein Socket-Fehler den Prozess
	client.on('error', (e: unknown) =>
		console.error('[messages] IMAP-Verbindung:', (e as Error)?.message ?? e)
	);
	await client.connect();
	let lock: { release(): void } | null = null;
	try {
		lock = await client.getMailboxLock(config.folder);
	} catch (e) {
		await client.logout().catch(() => client.close());
		throw e;
	}
	let folderReady = false;
	async function load(uids: number[], maxBytes: number): Promise<ImapMessage[]> {
		const out: ImapMessage[] = [];
		for (const uid of uids) {
			const meta = await client.fetchOne(String(uid), { uid: true, size: true }, { uid: true });
			if (!meta) continue;
			const size = meta.size ?? 0;
			const truncated = size > maxBytes;
			const msg = await client.fetchOne(
				String(uid),
				{ uid: true, source: truncated ? { start: 0, maxLength: HEAD_BYTES } : true },
				{ uid: true }
			);
			// fetchOne liefert `false`/`undefined`, wenn die Nachricht fehlt
			const source = msg ? msg.source : undefined;
			if (!source) continue;
			out.push({ uid, size, source, truncated });
		}
		return out;
	}
	return {
		async fetch(limit, maxBytes) {
			const found = await client.search({ all: true }, { uid: true });
			const uids = (Array.isArray(found) ? found : []).sort((a, b) => a - b).slice(0, limit);
			return load(uids, maxBytes);
		},
		async move(uids) {
			if (!uids.length) return;
			if (!folderReady) {
				// Ordner anlegen, falls er fehlt (Fehler „existiert schon“ ist harmlos)
				await client.mailboxCreate(config.processedFolder).catch(() => undefined);
				folderReady = true;
			}
			const moved = await client.messageMove(uids.join(','), config.processedFolder, {
				uid: true
			});
			if (moved === false) throw new Error('Verschieben in den Ablageordner fehlgeschlagen');
		},
		async close() {
			lock?.release();
			await client.logout().catch(() => client.close());
		}
	};
}

let testConnector: ImapConnector | undefined;
/** Nur für Tests: IMAP durch einen Ersatz austauschen (`undefined` = echt) */
export function setImapConnectorForTests(fn: ImapConnector | undefined): void {
	testConnector = fn;
}

export function openImap(config: ImapConfig): Promise<ImapSession> {
	return (testConnector ?? connectImapFlow)(config);
}

/** SMTP-Zugangsdaten eines Postfachs (wie `core.mail.sendMessage({ smtp })`) */
export interface SmtpConfig {
	host: string;
	port: number;
	secure: boolean;
	user: string;
	password: string;
}

export type SmtpVerifier = (config: SmtpConfig) => Promise<void>;

/** Anmeldung am SMTP-Server prüfen, ohne etwas zu senden (gleiche TLS-Regeln wie der Core) */
async function verifyNodemailer(config: SmtpConfig): Promise<void> {
	const secure = config.secure || config.port === 465;
	const t = nodemailer.createTransport({
		host: config.host,
		port: config.port,
		secure,
		requireTLS: !secure && !!config.user,
		auth: config.user ? { user: config.user, pass: config.password } : undefined,
		connectionTimeout: 15_000,
		greetingTimeout: 15_000,
		socketTimeout: 20_000
	});
	try {
		await t.verify();
	} finally {
		t.close();
	}
}

let testVerifier: SmtpVerifier | undefined;
/** Nur für Tests: SMTP-Prüfung ersetzen (`undefined` = echt) */
export function setSmtpVerifierForTests(fn: SmtpVerifier | undefined): void {
	testVerifier = fn;
}

export function verifySmtp(config: SmtpConfig): Promise<void> {
	return (testVerifier ?? verifyNodemailer)(config);
}

// --- Ganzes Postfach (Abgleich in beide Richtungen) --------------------------------------------

/** Zugangsdaten eines Postfachs mit eigenem Server (alle Ordner) */
export interface ImapAccountConfig {
	host: string;
	port: number;
	secure: boolean;
	user: string;
	password: string;
}

/** Ordner auf dem Server */
export interface ImapFolderInfo {
	path: string;
	name: string;
	/** Pfad des Elternordners (`''` = oberste Ebene) */
	parentPath: string;
	delimiter: string;
	/** `\Inbox`, `\Trash`, `\Junk`, `\Sent`, `\Drafts`, `\All`, `\Flagged`, `\Archive` … (auch am Namen erkannt) */
	specialUse: string | null;
	/** nur Container, keine Mails (`\Noselect`) */
	noselect: boolean;
}

/** Kopfdaten einer Mail (ohne Inhalt) */
export interface ImapEnvelope {
	uid: number;
	size: number;
	messageId: string | null;
	seen: boolean;
	flagged: boolean;
}

export interface ImapAccount {
	listFolders(): Promise<ImapFolderInfo[]>;
	/** UIDVALIDITY und alle UIDs eines Ordners */
	uids(path: string): Promise<{ uidValidity: number; uids: number[] }>;
	envelopes(path: string, uids: number[]): Promise<ImapEnvelope[]>;
	/** Gelesen/markiert aller Mails eines Ordners (eine Anfrage) */
	flags(path: string): Promise<Map<number, { seen: boolean; flagged: boolean }>>;
	/** `\Seen` bzw. `\Flagged` setzen oder entfernen */
	setFlag(path: string, uids: number[], flag: 'seen' | 'flagged', on: boolean): Promise<void>;
	/**
	 * Rohtexte mehrerer Mails in wenigen Server-Anfragen (Gruppen bis `BATCH_BYTES`); zu große nur
	 * angeschnitten. Fehlende Mails fehlen in der Antwort.
	 */
	sources(
		path: string,
		items: { uid: number; size: number }[],
		maxBytes: number
	): Promise<Map<number, ImapMessage>>;
	/** Verschieben; liefert alte → neue UID (leer, wenn der Server kein UIDPLUS kann) */
	move(path: string, uids: number[], destination: string): Promise<Map<number, number>>;
	/** Ordner anlegen; liefert den tatsächlichen Pfad (Namensraum, z. B. `INBOX.`) */
	createFolder(path: string): Promise<string>;
	/** Ordner umbenennen/verschieben; liefert den neuen Pfad */
	renameFolder(path: string, newPath: string): Promise<string>;
	deleteFolder(path: string): Promise<void>;
	close(): Promise<void>;
}

export type ImapAccountConnector = (config: ImapAccountConfig) => Promise<ImapAccount>;

async function connectAccount(config: ImapAccountConfig): Promise<ImapAccount> {
	const client = new ImapFlow({
		host: config.host,
		port: config.port,
		secure: config.secure,
		auth: { user: config.user, pass: config.password },
		logger: false,
		connectionTimeout: 15_000,
		greetingTimeout: 15_000,
		socketTimeout: 120_000
	});
	client.on('error', (e: unknown) =>
		console.error('[messages] IMAP-Verbindung:', (e as Error)?.message ?? e)
	);
	await client.connect();
	/** Ordner sperren, `fn` ausführen, wieder freigeben */
	async function inFolder<T>(path: string, fn: () => Promise<T>): Promise<T> {
		const lock = await client.getMailboxLock(path);
		try {
			return await fn();
		} finally {
			lock.release();
		}
	}
	const range = (uids: number[]) => uids.join(',');
	return {
		async listFolders() {
			return (await client.list()).map((f) => ({
				path: f.path,
				name: f.name,
				parentPath: f.parentPath ?? '',
				delimiter: f.delimiter || '/',
				specialUse: f.specialUse ?? (f.path.toUpperCase() === 'INBOX' ? '\\Inbox' : null),
				noselect: f.flags.has('\\Noselect') || f.flags.has('\\NonExistent')
			}));
		},
		uids: (path) =>
			inFolder(path, async () => {
				const box = client.mailbox;
				// als gelöscht markierte (noch nicht entfernte) Mails zählen nicht – manche Programme verschieben per
				// COPY und \\Deleted
				const found = await client.search({ deleted: false }, { uid: true });
				return {
					uidValidity: Number(box ? box.uidValidity : 0),
					uids: (Array.isArray(found) ? found : []).sort((a, b) => a - b)
				};
			}),
		envelopes: (path, uids) =>
			inFolder(path, async () => {
				if (!uids.length) return [];
				const out: ImapEnvelope[] = [];
				for await (const m of client.fetch(
					range(uids),
					{ uid: true, size: true, flags: true, envelope: true },
					{ uid: true }
				)) {
					out.push({
						uid: m.uid,
						size: m.size ?? 0,
						messageId: m.envelope?.messageId ?? null,
						seen: m.flags?.has('\\Seen') ?? false,
						flagged: m.flags?.has('\\Flagged') ?? false
					});
				}
				return out;
			}),
		flags: (path) =>
			inFolder(path, async () => {
				const out = new Map<number, { seen: boolean; flagged: boolean }>();
				// `mailbox` ist `false`, solange kein Ordner offen ist
				const box = client.mailbox;
				const exists = box ? box.exists : 0;
				if (!exists) return out;
				for await (const m of client.fetch('1:*', { uid: true, flags: true }, { uid: true })) {
					out.set(m.uid, {
						seen: m.flags?.has('\\Seen') ?? false,
						flagged: m.flags?.has('\\Flagged') ?? false
					});
				}
				return out;
			}),
		setFlag: (path, uids, flag, on) =>
			inFolder(path, async () => {
				if (!uids.length) return;
				const name = flag === 'seen' ? '\\Seen' : '\\Flagged';
				if (on) await client.messageFlagsAdd(range(uids), [name], { uid: true });
				else await client.messageFlagsRemove(range(uids), [name], { uid: true });
			}),
		sources: (path, items, maxBytes) =>
			inFolder(path, async () => {
				const out = new Map<number, ImapMessage>();
				let group: number[] = [];
				let bytes = 0;
				const flush = async () => {
					if (!group.length) return;
					for await (const m of client.fetch(
						range(group),
						{ uid: true, source: true },
						{ uid: true }
					)) {
						if (m.source) {
							out.set(m.uid, {
								uid: m.uid,
								size: m.source.length,
								source: m.source,
								truncated: false
							});
						}
					}
					group = [];
					bytes = 0;
				};
				for (const i of items.filter((x) => x.size <= maxBytes)) {
					if (group.length && bytes + i.size > BATCH_BYTES) await flush();
					group.push(i.uid);
					bytes += i.size;
				}
				await flush();
				// zu große Mails nur angeschnitten (Kopfzeilen und Anfang des Textes)
				for (const i of items.filter((x) => x.size > maxBytes)) {
					const msg = await client.fetchOne(
						String(i.uid),
						{ uid: true, source: { start: 0, maxLength: HEAD_BYTES } },
						{ uid: true }
					);
					const source = msg ? msg.source : undefined;
					if (source) out.set(i.uid, { uid: i.uid, size: i.size, source, truncated: true });
				}
				return out;
			}),
		move: (path, uids, destination) =>
			inFolder(path, async () => {
				if (!uids.length) return new Map();
				const res = await client.messageMove(range(uids), destination, { uid: true });
				if (res === false) throw new Error('Verschieben auf dem Mailserver fehlgeschlagen');
				return res.uidMap ?? new Map();
			}),
		async createFolder(path) {
			return (await client.mailboxCreate(path)).path;
		},
		async renameFolder(path, newPath) {
			return (await client.mailboxRename(path, newPath)).newPath;
		},
		async deleteFolder(path) {
			await client.mailboxDelete(path);
		},
		async close() {
			await client.logout().catch(() => client.close());
		}
	};
}

let testAccount: ImapAccountConnector | undefined;
/** Nur für Tests: Postfach-Verbindung ersetzen (`undefined` = echt) */
export function setImapAccountForTests(fn: ImapAccountConnector | undefined): void {
	testAccount = fn;
}

export function openImapAccount(config: ImapAccountConfig): Promise<ImapAccount> {
	return (testAccount ?? connectAccount)(config);
}
