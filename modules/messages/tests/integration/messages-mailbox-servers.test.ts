/**
 * Zusatzpostfächer mit eigenem Mailserver (Migr. 0007), Abgleich in beide Richtungen mit einem IMAP-Ersatz:
 * - Server → App: alle Ordner (Unterordner, Gesendet; Entwürfe nicht), Spam/Papierkorb, Gelesen beim ersten Import,
 *   kein Doppelimport, auf dem Server verschoben (ohne neues Herunterladen) / gelöscht, Ordner neu/gelöscht
 * - App → Server: Verschieben, Papierkorb/Wiederherstellen, Spam/Kein Spam, Ordner anlegen/umbenennen/löschen;
 *   Server nicht erreichbar → 503 und in der App ändert sich nichts
 * - Passwort nie in Antworten, verworfen bei neuem Server; Versand über das Postfach-SMTP; Verbindungstest;
 *   Freigabe an eine Rolle; ein kaputter Server hält andere nicht auf
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'bun:test';
import { eq, sql } from 'drizzle-orm';
import { core, moduleDb, rowsOf } from '$lib/sdk/server';
import type { RequestContext } from '$lib/sdk/types';
import membersModule from '$modules/members/module';
import { deliveriesIdleForTests } from '$modules/messages/delivery.service';
import {
	type ImapAccount,
	type ImapFolderInfo,
	setImapAccountForTests,
	setImapConnectorForTests,
	setSmtpVerifierForTests
} from '$modules/messages/imap.client';
import { setSyncLimitsForTests } from '$modules/messages/imap-sync.service';
import { cleanupInbox, setContinueDelayForTests } from '$modules/messages/inbound.service';
import messagesModule from '$modules/messages/module';
import type {
	ExtraMailbox,
	InboxListResponse,
	InboxSummary,
	MailboxesResponse,
	MailboxServerTest,
	PollResult
} from '$modules/messages/schemas';
import {
	bootstrapAdmin,
	contextForUser,
	createApiKey,
	createRole,
	createUser,
	enableModule,
	getDb,
	handleApiRequest,
	installFakeStorage,
	registerCoreApi,
	registerModule,
	resetAllForTests,
	schema,
	setMailTransportForTests,
	setSettings,
	syncModules,
	uninstallFakeStorage,
	useTestDatabase
} from '$testing';

let close: () => Promise<void>;
let admin: RequestContext;
const keys: Record<string, string> = {};
let teamRoleId = '';

// --- IMAP-Ersatz: je Host ein Postfach mit Ordnern ---------------------------------------------

interface FakeMail {
	source: Buffer;
	seen: boolean;
	flagged?: boolean;
	messageId: string;
}
interface FakeFolder {
	uidValidity: number;
	next: number;
	mails: Map<number, FakeMail>;
	specialUse: string | null;
}
interface FakeServer {
	folders: Map<string, FakeFolder>;
	fail?: boolean;
	/** Server ohne UIDPLUS: Verschieben liefert keine neuen UIDs */
	noUidplus?: boolean;
	sourceCalls: number;
	/** Betreff, dessen Inhalt der Server (einmalig) nicht liefert */
	dropSource?: string;
}
const servers: Record<string, FakeServer> = {};
let counter = 0;

function server(host: string, extra: [string, string | null][] = []): FakeServer {
	const s: FakeServer = { folders: new Map(), sourceCalls: 0 };
	for (const [path, use] of [['INBOX', '\\Inbox'], ...extra] as [string, string | null][]) {
		s.folders.set(path, { uidValidity: 1, next: 1, mails: new Map(), specialUse: use });
	}
	servers[host] = s;
	return s;
}
function mail(s: FakeServer, path: string, subject: string, seen = false): string {
	const messageId = `<srv${++counter}.${Date.now()}@extern.example>`;
	const source = Buffer.from(
		[
			'From: Petra Extern <petra@extern.example>',
			'To: lager@lager.test',
			`Subject: ${subject}`,
			`Date: ${new Date(Date.now() - 60_000).toUTCString()}`,
			`Message-ID: ${messageId}`,
			'MIME-Version: 1.0',
			'Content-Type: text/plain; charset=utf-8',
			'',
			'Hallo!',
			''
		].join('\r\n'),
		'utf8'
	);
	const f = s.folders.get(path)!;
	f.mails.set(f.next++, { source, seen, messageId });
	return messageId;
}
/** Mail auf dem Server (wie im Mailprogramm) */
function serverMail(s: FakeServer, subject: string): FakeMail {
	for (const f of s.folders.values()) {
		for (const m of f.mails.values())
			if (m.source.toString().includes(`Subject: ${subject}\r`)) return m;
	}
	throw new Error(`${subject} fehlt`);
}

/** Bedingung abwarten (App → Server läuft für Gelesen/Stern im Hintergrund) */
async function until(check: () => boolean): Promise<void> {
	for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
}

/** Kopie einer Mail (gleiche Message-ID) in einen anderen Ordner legen */
function copyMail(s: FakeServer, subject: string, to: string) {
	const m = serverMail(s, subject);
	const dst = s.folders.get(to)!;
	dst.mails.set(dst.next++, { ...m });
}

/** Wo liegt die Mail auf dem Server? */
function whereIs(s: FakeServer, subject: string): string | null {
	for (const [path, f] of s.folders) {
		for (const m of f.mails.values())
			if (m.source.toString().includes(`Subject: ${subject}\r`)) return path;
	}
	return null;
}
/** Wie ein Mailprogramm: Mail auf dem Server verschieben */
function serverMove(s: FakeServer, subject: string, to: string) {
	for (const f of s.folders.values()) {
		for (const [uid, m] of f.mails) {
			if (m.source.toString().includes(`Subject: ${subject}\r`)) {
				f.mails.delete(uid);
				const dst = s.folders.get(to)!;
				dst.mails.set(dst.next++, m);
				return;
			}
		}
	}
}

function fakeAccount(s: FakeServer): ImapAccount {
	const folder = (path: string) => {
		const f = s.folders.get(path);
		if (!f) throw new Error(`Ordner ${path} fehlt`);
		return f;
	};
	return {
		async listFolders() {
			return [...s.folders.entries()].map(([path, f]): ImapFolderInfo => {
				const parts = path.split('/');
				return {
					path,
					name: parts.at(-1)!,
					parentPath: parts.slice(0, -1).join('/'),
					delimiter: '/',
					specialUse: f.specialUse,
					noselect: false
				};
			});
		},
		async uids(path) {
			const f = folder(path);
			return { uidValidity: f.uidValidity, uids: [...f.mails.keys()].sort((a, b) => a - b) };
		},
		async envelopes(path, uids) {
			const f = folder(path);
			return uids
				.filter((u) => f.mails.has(u))
				.map((u) => {
					const m = f.mails.get(u)!;
					return {
						uid: u,
						size: m.source.length,
						messageId: m.messageId,
						seen: m.seen,
						flagged: m.flagged ?? false
					};
				});
		},
		async flags(path) {
			const f = folder(path);
			return new Map(
				[...f.mails].map(([uid, m]) => [uid, { seen: m.seen, flagged: m.flagged ?? false }])
			);
		},
		async setFlag(path, uids, flag, on) {
			const f = folder(path);
			for (const u of uids) {
				const m = f.mails.get(u);
				if (!m) continue;
				if (flag === 'seen') m.seen = on;
				else m.flagged = on;
			}
		},
		async sources(path, items) {
			const out = new Map<
				number,
				{ uid: number; size: number; source: Buffer; truncated: boolean }
			>();
			for (const { uid } of items) {
				s.sourceCalls++;
				const m = folder(path).mails.get(uid);
				if (m && s.dropSource && m.source.toString().includes(`Subject: ${s.dropSource}\r`))
					continue;
				if (m) out.set(uid, { uid, size: m.source.length, source: m.source, truncated: false });
			}
			return out;
		},
		async move(path, uids, destination) {
			const src = folder(path);
			const dst = folder(destination);
			const map = new Map<number, number>();
			for (const u of uids) {
				const m = src.mails.get(u);
				if (!m) continue;
				src.mails.delete(u);
				map.set(u, dst.next);
				dst.mails.set(dst.next++, m);
			}
			return s.noUidplus ? new Map() : map;
		},
		async createFolder(path) {
			s.folders.set(path, { uidValidity: 1, next: 1, mails: new Map(), specialUse: null });
			return path;
		},
		async renameFolder(path, newPath) {
			for (const [p, f] of [...s.folders]) {
				if (p === path || p.startsWith(`${path}/`)) {
					s.folders.delete(p);
					s.folders.set(newPath + p.slice(path.length), f);
				}
			}
			return newPath;
		},
		async deleteFolder(path) {
			s.folders.delete(path);
		},
		async close() {}
	};
}

// --- API-Helfer ----------------------------------------------------------------------------------

function api(path: string, init: RequestInit & { token?: string; json?: unknown } = {}) {
	const { token, json, ...rest } = init;
	const headers = new Headers(rest.headers);
	if (token) headers.set('authorization', `Bearer ${token}`);
	if (json !== undefined) {
		rest.body = JSON.stringify(json);
		headers.set('content-type', 'application/json');
	}
	const url = new URL(`http://localhost:5173/api/v1${path}`);
	return handleApiRequest({
		request: new Request(url, { ...rest, headers }),
		url,
		ip: '127.0.0.1'
	});
}
async function data<T>(res: Response, status = 200): Promise<T> {
	const body = await res.json();
	expect(res.status, JSON.stringify(body)).toBe(status);
	return body.data as T;
}
const ctxOf = async (userId: string) => (await contextForUser(userId))!.ctx;
const M = (who: string, path: string, init: Parameters<typeof api>[1] = {}) =>
	api(`/modules/messages${path}`, { token: keys[who], ...init });
const poll = () => M('admin', '/inbox/poll', { method: 'POST' }).then((r) => data(r, 201));
const list = async (key: string, folder = 'inbox', filter = 'all') =>
	(
		await data<InboxListResponse>(
			await M('rita', `/inbox?mailbox=${encodeURIComponent(key)}&folder=${folder}&filter=${filter}`)
		)
	).items;
const subjects = (items: InboxSummary[]) => items.map((i) => i.subject).sort();
const box = async (key: string) =>
	(await data<MailboxesResponse>(await M('rita', '/mailboxes'))).mailboxes.find(
		(b) => b.key === key
	)!;
const folderId = async (key: string, name: string) =>
	(await box(key)).folders.find((f) => f.name === name)?.id ?? null;
const idOf = async (key: string, subject: string, folder = 'inbox', filter = 'all') =>
	(await list(key, folder, filter)).find((i) => i.subject === subject)!.id;

async function mkUser(name: string, roleId: string) {
	const id = await createUser(admin, {
		name: `${name} Test`,
		email: `${name}@example.test`,
		password: 'servers-password-1234',
		roleIds: [roleId]
	});
	const ctx = await ctxOf(id);
	keys[name] = (await createApiKey(ctx, { name: `k-${name}`, scopes: [...ctx.permissions] })).key;
}

const imap = (host: string, extra: Record<string, unknown> = {}) => ({
	host,
	port: 993,
	secure: true,
	user: 'lager@lager.test',
	password: 'imap-geheim',
	...extra
});
const smtp = {
	host: 'smtp.lager.test',
	port: 587,
	secure: false,
	user: 'lager@lager.test',
	password: 'smtp-geheim'
};

let lager: ExtraMailbox;
let srv: FakeServer;
const logins: string[] = [];

beforeAll(async () => {
	// Erstimport nicht im Hintergrund fortsetzen (die Tests rufen selbst ab)
	setContinueDelayForTests(null);
	setMailTransportForTests({ sendMail: async () => undefined });
	setImapAccountForTests(async (cfg) => {
		const s = servers[cfg.host];
		if (!s || s.fail) throw new Error(`Anmeldung an ${cfg.host} abgelehnt`);
		logins.push(`${cfg.host}:${cfg.password}`);
		return fakeAccount(s);
	});
	// Verbindungstest nutzt die Catch-all-Hülle
	setImapConnectorForTests(async (cfg) => {
		if (!servers[cfg.host] || servers[cfg.host]!.fail) throw new Error('abgelehnt');
		return { fetch: async () => [], move: async () => undefined, close: async () => undefined };
	});
	({ close } = await useTestDatabase());
	registerCoreApi();
	registerModule(membersModule);
	registerModule(messagesModule);
	await syncModules();
	await bootstrapAdmin('admin@example.test', 'correct-horse-battery');
	const [u] = await getDb()
		.select()
		.from(schema.user)
		.where(eq(schema.user.email, 'admin@example.test'));
	admin = await ctxOf(u!.id);
	for (const id of ['members', 'messages']) await enableModule(admin, id);
	admin = await ctxOf(u!.id);
	keys.admin = (await createApiKey(admin, { name: 'a', scopes: [...admin.permissions] })).key;
	await installFakeStorage(admin);
	await setSettings(admin, { 'core.organization.email': 'stamm@pfadfinder.test' });
	const perms = ['core.api.manage', 'messages.message.send'];
	teamRoleId = await createRole(admin, { name: 'Lagerteam', permissions: perms });
	await mkUser('rita', teamRoleId);
	await mkUser('fred', await createRole(admin, { name: 'Andere', permissions: perms }));

	srv = server('imap.lager.test', [
		['Lager', null],
		['Lager/Zelte', null],
		['Junk', '\\Junk'],
		['Trash', '\\Trash'],
		['Sent', '\\Sent'],
		['Archive', '\\Archive'],
		['Drafts', '\\Drafts']
	]);
	mail(srv, 'INBOX', 'Anmeldung Herbstlager');
	mail(srv, 'INBOX', 'Schon gelesen', true);
	mail(srv, 'Lager', 'Packliste');
	mail(srv, 'Lager/Zelte', 'Zeltplan');
	mail(srv, 'Junk', 'Gewinnspiel');
	mail(srv, 'Trash', 'Alt');
	mail(srv, 'Sent', 'Unsere Antwort');
	mail(srv, 'Drafts', 'Entwurf');
});
afterAll(async () => {
	setMailTransportForTests(undefined);
	setImapAccountForTests(undefined);
	setImapConnectorForTests(undefined);
	setSmtpVerifierForTests(undefined);
	uninstallFakeStorage();
	await close();
});

describe('Server → App', () => {
	it('anlegen: Passwörter verschlüsselt, nie in der Antwort; Freigabe an eine Rolle', async () => {
		lager = await data<ExtraMailbox>(
			await M('admin', '/admin/mailboxes', {
				method: 'POST',
				json: {
					name: 'Lager',
					address: 'lager@lager.test',
					shares: [{ type: 'role', id: teamRoleId, level: 'edit' }],
					imap: imap('imap.lager.test'),
					smtp
				}
			}),
			201
		);
		expect(lager.imap).toMatchObject({ host: 'imap.lager.test', hasPassword: true });
		expect(lager.smtp).toMatchObject({ host: 'smtp.lager.test', hasPassword: true });
		expect(JSON.stringify(lager)).not.toContain('geheim');
		expect(lager.shares[0]).toMatchObject({ type: 'role', name: 'Lagerteam' });
		const [row] = await moduleDb('messages').transaction((tx) =>
			rowsOf(tx, sql`SELECT imap_password_enc FROM extra_mailboxes WHERE id = ${lager.id}`)
		);
		expect(String(row!.imap_password_enc)).not.toContain('imap-geheim');
	});

	it('erster Abgleich: alle Ordner, Sonderordner zugeordnet, Gelesen übernommen', async () => {
		await poll();
		expect(logins.at(-1)).toBe('imap.lager.test:imap-geheim');
		const b = await box(lager.key);
		const names = b.folders.map((f) => f.name).sort();
		expect(names).toEqual(['Gesendet (Server)', 'Lager', 'Zelte']);
		const zelte = b.folders.find((f) => f.name === 'Zelte')!;
		expect(zelte.parentId).toBe(b.folders.find((f) => f.name === 'Lager')!.id);
		const inbox = await list(lager.key);
		expect(subjects(inbox)).toEqual(['Anmeldung Herbstlager', 'Schon gelesen']);
		expect(inbox.find((i) => i.subject === 'Schon gelesen')!.read).toBe(true);
		expect(inbox.find((i) => i.subject === 'Anmeldung Herbstlager')!.read).toBe(false);
		expect(subjects(await list(lager.key, zelte.id))).toEqual(['Zeltplan']);
		expect(subjects(await list(lager.key, 'inbox', 'spam'))).toEqual(['Gewinnspiel']);
		expect(subjects(await list(lager.key, 'inbox', 'trash'))).toEqual(['Alt']);
		expect(
			subjects(await list(lager.key, (await folderId(lager.key, 'Gesendet (Server)'))!))
		).toEqual(['Unsere Antwort']);
		// Entwürfe bleiben draußen, fremde Person sieht nichts
		expect(JSON.stringify(await list(lager.key, 'inbox', 'all'))).not.toContain('Entwurf');
		expect((await M('fred', `/inbox?mailbox=${encodeURIComponent(lager.key)}`)).status).toBe(404);
	});

	it('zweiter Abgleich: nichts doppelt, nichts neu heruntergeladen', async () => {
		const calls = srv.sourceCalls;
		await poll();
		expect(srv.sourceCalls).toBe(calls);
		expect(await list(lager.key)).toHaveLength(2);
		// Server vergibt die UIDs neu: Mails werden über die Message-ID wiedererkannt, nichts doppelt
		srv.folders.get('INBOX')!.uidValidity = 2;
		await poll();
		expect(srv.sourceCalls).toBe(calls);
		expect(await list(lager.key)).toHaveLength(2);
	});

	it('im Mailprogramm verschoben/gelöscht/neuer Ordner → App zieht nach, ohne neu zu laden', async () => {
		serverMove(srv, 'Anmeldung Herbstlager', 'Lager');
		const old = [...srv.folders.get('INBOX')!.mails.entries()].find(([, m]) =>
			m.source.toString().includes('Schon gelesen')
		)!;
		srv.folders.get('INBOX')!.mails.delete(old[0]);
		srv.folders.set('Archiv', { uidValidity: 1, next: 1, mails: new Map(), specialUse: null });
		mail(srv, 'Archiv', 'Archivierte Mail');
		const calls = srv.sourceCalls;
		await poll();
		expect(srv.sourceCalls).toBe(calls + 1); // nur die neue Mail
		const lagerId = (await folderId(lager.key, 'Lager'))!;
		expect(subjects(await list(lager.key, lagerId))).toEqual([
			'Anmeldung Herbstlager',
			'Packliste'
		]);
		expect(subjects(await list(lager.key, 'inbox', 'trash'))).toEqual(['Alt', 'Schon gelesen']);
		expect(subjects(await list(lager.key, (await folderId(lager.key, 'Archiv'))!))).toEqual([
			'Archivierte Mail'
		]);
		// Ordner auf dem Server gelöscht → in der App weg
		srv.folders.delete('Archiv');
		await poll();
		expect(await folderId(lager.key, 'Archiv')).toBeNull();
	});
});

describe('App → Server', () => {
	it('verschieben, Papierkorb, wiederherstellen, Spam, kein Spam', async () => {
		const lagerId = (await folderId(lager.key, 'Lager'))!;
		const id = await idOf(lager.key, 'Packliste', lagerId);
		await data(
			await M('rita', '/inbox/move', { method: 'POST', json: { ids: [id], folderId: null } }),
			201
		);
		expect(whereIs(srv, 'Packliste')).toBe('INBOX');
		await data(
			await M('rita', '/inbox/bulk', { method: 'POST', json: { ids: [id], action: 'delete' } }),
			201
		);
		expect(whereIs(srv, 'Packliste')).toBe('Trash');
		await data(
			await M('rita', '/inbox/bulk', { method: 'POST', json: { ids: [id], action: 'restore' } }),
			201
		);
		expect(whereIs(srv, 'Packliste')).toBe('INBOX');
		await data(
			await M('rita', '/inbox/spam', {
				method: 'POST',
				json: { ids: [id], spam: true, remember: false }
			}),
			201
		);
		expect(whereIs(srv, 'Packliste')).toBe('Junk');
		await data(
			await M('rita', '/inbox/spam', {
				method: 'POST',
				json: { ids: [id], spam: false, remember: false }
			}),
			201
		);
		expect(whereIs(srv, 'Packliste')).toBe('INBOX');
		// der nächste Abgleich lädt nichts neu und lässt alles, wo es ist
		const calls = srv.sourceCalls;
		await poll();
		expect(srv.sourceCalls).toBe(calls);
		expect(subjects(await list(lager.key))).toContain('Packliste');
	});

	it('Ordner anlegen, umbenennen, löschen (Mails landen im Posteingang)', async () => {
		const created = await data<{ id: string }>(
			await M('rita', '/folders', {
				method: 'POST',
				json: { mailbox: lager.key, parentId: null, name: 'Fotos' }
			}),
			201
		);
		expect(srv.folders.has('Fotos')).toBe(true);
		const sub = await data<{ id: string }>(
			await M('rita', '/folders', {
				method: 'POST',
				json: { mailbox: lager.key, parentId: created.id, name: 'Tag 1' }
			}),
			201
		);
		expect(srv.folders.has('Fotos/Tag 1')).toBe(true);
		const id = await idOf(lager.key, 'Packliste');
		await data(
			await M('rita', '/inbox/move', { method: 'POST', json: { ids: [id], folderId: sub.id } }),
			201
		);
		expect(whereIs(srv, 'Packliste')).toBe('Fotos/Tag 1');
		await data(
			await M('rita', `/folders/${created.id}`, { method: 'PATCH', json: { name: 'Bilder' } })
		);
		expect(srv.folders.has('Bilder/Tag 1')).toBe(true);
		expect(srv.folders.has('Fotos')).toBe(false);
		await poll(); // Umbenennen ändert UIDs nicht – nichts verschwindet
		expect(subjects(await list(lager.key, sub.id))).toEqual(['Packliste']);
		await data(await M('rita', `/folders/${created.id}`, { method: 'DELETE' }));
		expect(srv.folders.has('Bilder')).toBe(false);
		expect(whereIs(srv, 'Packliste')).toBe('INBOX');
		await poll();
		expect(subjects(await list(lager.key))).toContain('Packliste');
	});

	it('Server nicht erreichbar: 503, in der App ändert sich nichts', async () => {
		const id = await idOf(lager.key, 'Packliste');
		srv.fail = true;
		const res = await M('rita', '/inbox/bulk', {
			method: 'POST',
			json: { ids: [id], action: 'delete' }
		});
		expect(res.status).toBe(503);
		srv.fail = false;
		expect(subjects(await list(lager.key))).toContain('Packliste');
		expect(whereIs(srv, 'Packliste')).toBe('INBOX');
	});
});

describe('Gelesen und Markierung in beide Richtungen', () => {
	it('im Mailprogramm gelesen/ungelesen/markiert → App; in der App gelesen/ungelesen/Stern → Server', async () => {
		resetAllForTests();
		const m = serverMail(srv, 'Packliste');
		const item = async () => (await list(lager.key)).find((i) => i.subject === 'Packliste')!;
		// Thunderbird: gelesen + markiert
		m.seen = true;
		m.flagged = true;
		await poll();
		expect((await item()).read).toBe(true);
		expect((await item()).starred).toBe(true);
		// Thunderbird: wieder ungelesen, Markierung weg
		m.seen = false;
		m.flagged = false;
		await poll();
		expect((await item()).read).toBe(false);
		expect((await item()).starred).toBe(false);
		// ohne Änderung auf dem Server bleibt der eigene Stand in der App
		const id = (await item()).id;
		await data(
			await M('fred', '/inbox/bulk', { method: 'POST', json: { ids: [id], action: 'read' } }),
			404
		);
		await data(
			await M('rita', '/inbox/bulk', { method: 'POST', json: { ids: [id], action: 'read' } }),
			201
		);
		await until(() => m.seen);
		expect(m.seen).toBe(true); // App → Server
		await poll();
		expect((await item()).read).toBe(true);
		await data(
			await M('rita', '/inbox/bulk', { method: 'POST', json: { ids: [id], action: 'unread' } }),
			201
		);
		await until(() => !m.seen);
		expect(m.seen).toBe(false);
		await data(
			await M('rita', '/inbox/bulk', { method: 'POST', json: { ids: [id], action: 'star' } }),
			201
		);
		await until(() => !!m.flagged);
		expect(m.flagged).toBe(true);
		await data(
			await M('rita', '/inbox/bulk', { method: 'POST', json: { ids: [id], action: 'unstar' } }),
			201
		);
		await until(() => !m.flagged);
		expect(m.flagged).toBe(false);
		// Öffnen markiert auch auf dem Server als gelesen (im Hintergrund)
		await data(await M('rita', `/inbox/${id}`));
		for (let i = 0; i < 50 && !m.seen; i++) await new Promise((r) => setTimeout(r, 20));
		expect(m.seen).toBe(true);
	});
});

describe('Robustheit des Abgleichs (Review)', () => {
	beforeEach(() => resetAllForTests());

	it('neue UIDs (UIDVALIDITY): in der App gelöschte Mail kommt nicht zurück', async () => {
		mail(srv, 'INBOX', 'Bleibt gelöscht');
		await poll();
		const id = await idOf(lager.key, 'Bleibt gelöscht');
		// wie nach dem Update von 1.8: in der App gelöscht, Server-Ort unbekannt, Mail liegt noch im Server-INBOX
		await moduleDb('messages').transaction((tx) =>
			tx.execute(
				sql`UPDATE inbox_messages SET deleted_at = now(), imap_path = NULL, imap_uid = NULL WHERE id = ${id}`
			)
		);
		srv.folders.get('INBOX')!.uidValidity = 99;
		await poll();
		expect(subjects(await list(lager.key))).not.toContain('Bleibt gelöscht');
		expect(subjects(await list(lager.key, 'inbox', 'trash'))).toContain('Bleibt gelöscht');
	});

	it('Kopie derselben Mail in einem anderen Ordner verschiebt die Mail in der App nicht', async () => {
		mail(srv, 'INBOX', 'Mit Kopie');
		await poll();
		copyMail(srv, 'Mit Kopie', 'Trash');
		await poll();
		expect(subjects(await list(lager.key))).toContain('Mit Kopie');
		expect(subjects(await list(lager.key, 'inbox', 'trash'))).not.toContain('Mit Kopie');
	});

	it('aufgeräumte Mails (Papierkorb nach 30 Tagen) kommen nicht wieder', async () => {
		mail(srv, 'INBOX', 'Wird aufgeräumt');
		await poll();
		const id = await idOf(lager.key, 'Wird aufgeräumt');
		await data(
			await M('rita', '/inbox/bulk', { method: 'POST', json: { ids: [id], action: 'delete' } }),
			201
		);
		expect(whereIs(srv, 'Wird aufgeräumt')).toBe('Trash');
		await moduleDb('messages').transaction((tx) =>
			tx.execute(
				sql`UPDATE inbox_messages SET deleted_at = now() - interval '40 days' WHERE id = ${id}`
			)
		);
		await cleanupInbox();
		await poll();
		expect(subjects(await list(lager.key, 'inbox', 'trash'))).not.toContain('Wird aufgeräumt');
		expect(whereIs(srv, 'Wird aufgeräumt')).toBe('Trash'); // auf dem Server bleibt sie
	});

	it('fehlender Inhalt (Server-Aussetzer) wird beim nächsten Durchgang nachgeholt', async () => {
		mail(srv, 'INBOX', 'Kam erst später');
		srv.dropSource = 'Kam erst später';
		await poll();
		expect(subjects(await list(lager.key))).not.toContain('Kam erst später');
		srv.dropSource = undefined;
		await poll();
		expect(subjects(await list(lager.key))).toContain('Kam erst später');
	});

	it('auf dem Server verschwunden (Papierkorb der App) und wieder aufgetaucht → wieder im Posteingang', async () => {
		mail(srv, 'INBOX', 'Kommt zurück');
		await poll();
		serverMove(srv, 'Kommt zurück', 'Drafts'); // nicht abgeglichener Ordner (wie „Alle Nachrichten“ bei Gmail)
		await poll();
		expect(subjects(await list(lager.key, 'inbox', 'trash'))).toContain('Kommt zurück');
		serverMove(srv, 'Kommt zurück', 'INBOX');
		await poll();
		expect(subjects(await list(lager.key))).toContain('Kommt zurück');
		expect(subjects(await list(lager.key, 'inbox', 'trash'))).not.toContain('Kommt zurück');
	});

	it('Ordner löschen holt in der App aufgeräumte Mails nicht als neu zurück', async () => {
		const f = await data<{ id: string }>(
			await M('rita', '/folders', {
				method: 'POST',
				json: { mailbox: lager.key, parentId: null, name: 'Altlasten' }
			}),
			201
		);
		mail(srv, 'Altlasten', 'Längst aufgeräumt');
		await poll();
		const id = await idOf(lager.key, 'Längst aufgeräumt', f.id);
		await moduleDb('messages').transaction((tx) =>
			tx.execute(
				sql`UPDATE inbox_messages SET received_at = now() - interval '800 days' WHERE id = ${id}`
			)
		);
		await cleanupInbox();
		await data(await M('rita', `/folders/${f.id}`, { method: 'DELETE' }));
		expect(whereIs(srv, 'Längst aufgeräumt')).toBe('INBOX');
		await poll();
		expect(subjects(await list(lager.key))).not.toContain('Längst aufgeräumt');
	});

	it('gleichnamiger Ordner neu auf dem Server: alte Aufräum-Liste blockiert keine neuen Mails', async () => {
		srv.folders.set('Wieder', { uidValidity: 1, next: 1, mails: new Map(), specialUse: null });
		mail(srv, 'Wieder', 'Alt im Ordner');
		await poll();
		const id = await idOf(lager.key, 'Alt im Ordner', (await folderId(lager.key, 'Wieder'))!);
		await moduleDb('messages').transaction((tx) =>
			tx.execute(
				sql`UPDATE inbox_messages SET received_at = now() - interval '800 days' WHERE id = ${id}`
			)
		);
		await cleanupInbox();
		srv.folders.delete('Wieder'); // im Mailprogramm gelöscht …
		await poll();
		srv.folders.set('Wieder', { uidValidity: 1, next: 1, mails: new Map(), specialUse: null }); // … und neu angelegt
		mail(srv, 'Wieder', 'Neu im Ordner'); // bekommt wieder UID 1
		await poll();
		expect(subjects(await list(lager.key, (await folderId(lager.key, 'Wieder'))!))).toEqual([
			'Neu im Ordner'
		]);
	});

	it('Server ohne UIDPLUS: zweites Verschieben vor dem Abgleich → 409 statt stiller Abweichung', async () => {
		mail(srv, 'INBOX', 'Ohne UIDPLUS');
		await poll();
		const id = await idOf(lager.key, 'Ohne UIDPLUS');
		const lagerId = (await folderId(lager.key, 'Lager'))!;
		srv.noUidplus = true;
		try {
			await data(
				await M('rita', '/inbox/move', { method: 'POST', json: { ids: [id], folderId: lagerId } }),
				201
			);
			expect(whereIs(srv, 'Ohne UIDPLUS')).toBe('Lager');
			const again = await M('rita', '/inbox/move', {
				method: 'POST',
				json: { ids: [id], folderId: null }
			});
			expect(again.status).toBe(409);
			await poll(); // findet die neue UID über die Message-ID
			await data(
				await M('rita', '/inbox/move', { method: 'POST', json: { ids: [id], folderId: null } }),
				201
			);
			expect(whereIs(srv, 'Ohne UIDPLUS')).toBe('INBOX');
		} finally {
			srv.noUidplus = false;
		}
	});

	it('Sonderordner des Servers („Gesendet (Server)“) lassen sich nicht löschen oder umbenennen', async () => {
		const sent = (await folderId(lager.key, 'Gesendet (Server)'))!;
		expect((await M('rita', `/folders/${sent}`, { method: 'DELETE' })).status).toBe(422);
		expect(
			(await M('rita', `/folders/${sent}`, { method: 'PATCH', json: { name: 'Weg' } })).status
		).toBe(422);
		expect(srv.folders.has('Sent')).toBe(true);
		expect(await folderId(lager.key, 'Gesendet (Server)')).toBe(sent);
	});

	it('Umbenennen mit Emoji schreibt die Pfade richtig um', async () => {
		const top = await data<{ id: string }>(
			await M('rita', '/folders', {
				method: 'POST',
				json: { mailbox: lager.key, parentId: null, name: '📁 Projekte' }
			}),
			201
		);
		const sub = await data<{ id: string }>(
			await M('rita', '/folders', {
				method: 'POST',
				json: { mailbox: lager.key, parentId: top.id, name: 'Sub' }
			}),
			201
		);
		mail(srv, 'INBOX', 'Projektmail');
		await poll();
		const id = await idOf(lager.key, 'Projektmail');
		await data(
			await M('rita', '/inbox/move', { method: 'POST', json: { ids: [id], folderId: sub.id } }),
			201
		);
		await data(
			await M('rita', `/folders/${top.id}`, { method: 'PATCH', json: { name: '🗂 Projekte' } })
		);
		expect(srv.folders.has('🗂 Projekte/Sub')).toBe(true);
		expect(whereIs(srv, 'Projektmail')).toBe('🗂 Projekte/Sub');
		await poll();
		expect(subjects(await list(lager.key, sub.id))).toEqual(['Projektmail']);
	});

	it('Löschen nimmt auch zu tiefe Server-Unterordner mit, deren Mails landen im Posteingang', async () => {
		for (const f of ['Tief', 'Tief/a', 'Tief/a/b', 'Tief/a/b/c']) {
			srv.folders.set(f, { uidValidity: 1, next: 1, mails: new Map(), specialUse: null });
		}
		mail(srv, 'Tief/a/b/c', 'Ganz unten');
		await poll();
		const tief = (await folderId(lager.key, 'Tief'))!;
		await data(await M('rita', `/folders/${tief}`, { method: 'DELETE' }));
		expect([...srv.folders.keys()].some((p) => p.startsWith('Tief'))).toBe(false);
		expect(whereIs(srv, 'Ganz unten')).toBe('INBOX');
		await poll();
		expect(subjects(await list(lager.key))).toContain('Ganz unten');
	});
});

describe('Mailprogramm-Funktionen', () => {
	it('Archiv (auch auf dem Server), Stern, Wiedervorlage, Kategorie, Extern, alle Posteingänge', async () => {
		const id = await idOf(lager.key, 'Packliste');
		// Archivieren: aus dem Posteingang, in „Archiv“, auf dem Server in den Archiv-Ordner
		await data(
			await M('rita', '/inbox/bulk', { method: 'POST', json: { ids: [id], action: 'archive' } }),
			201
		);
		expect(subjects(await list(lager.key))).not.toContain('Packliste');
		expect(subjects(await list(lager.key, 'inbox', 'archive'))).toEqual(['Packliste']);
		expect(whereIs(srv, 'Packliste')).toBe('Archive');
		await poll(); // der Abgleich lässt sie im Archiv
		expect(subjects(await list(lager.key, 'inbox', 'archive'))).toEqual(['Packliste']);
		await data(
			await M('rita', '/inbox/bulk', { method: 'POST', json: { ids: [id], action: 'unarchive' } }),
			201
		);
		expect(whereIs(srv, 'Packliste')).toBe('INBOX');
		// Stern
		await data(
			await M('rita', '/inbox/bulk', { method: 'POST', json: { ids: [id], action: 'star' } }),
			201
		);
		let item = (await list(lager.key)).find((i) => i.id === id)!;
		expect(item.starred).toBe(true);
		expect(item.external).toBe(true); // extern.example ist keine eigene Domain
		// Wiedervorlage: weg aus dem Posteingang; Zeitpunkt in der Vergangenheit → 422
		const later = new Date(Date.now() + 3600_000).toISOString();
		await data(
			await M('rita', '/inbox/snooze', { method: 'POST', json: { ids: [id], until: later } }),
			201
		);
		expect(subjects(await list(lager.key))).not.toContain('Packliste');
		const past = await M('rita', '/inbox/snooze', {
			method: 'POST',
			json: { ids: [id], until: '2020-01-01T00:00:00Z' }
		});
		expect(past.status).toBe(422);
		await data(
			await M('rita', '/inbox/snooze', { method: 'POST', json: { ids: [id], until: null } }),
			201
		);
		expect(subjects(await list(lager.key))).toContain('Packliste');
		// Kategorie setzen und danach filtern
		const b = await data<MailboxesResponse>(await M('rita', '/mailboxes'));
		expect(b.categories.map((c) => c.name)).toEqual([
			'In Bearbeitung',
			'Wartet auf Antwort',
			'Erledigt'
		]);
		await data(
			await M('rita', '/inbox/category', {
				method: 'POST',
				json: { ids: [id], categoryId: 'waiting' }
			}),
			201
		);
		const waiting = await data<InboxListResponse>(
			await M('rita', `/inbox?mailbox=${encodeURIComponent(lager.key)}&category=waiting`)
		);
		expect(waiting.items.map((i) => i.id)).toEqual([id]);
		// Alle Posteingänge
		const all = await data<InboxListResponse>(await M('rita', '/inbox?mailbox=all'));
		expect(all.items.some((i) => i.id === id)).toBe(true);
		// Kategorien ändern nur mit messages.inbox.manage; entfernte verschwinden von den Mails
		expect(
			(await M('rita', '/categories', { method: 'PUT', json: { categories: [] } })).status
		).toBe(403);
		await data(
			await M('admin', '/categories', {
				method: 'PUT',
				json: { categories: [{ id: 'done', name: 'Erledigt', color: '#22c55e' }] }
			})
		);
		item = (await list(lager.key)).find((i) => i.id === id)!;
		expect(item.categoryId).toBeNull();
		// Kontaktspalte
		const sender = await data<{ address: string; recent: InboxSummary[] }>(
			await M('rita', `/inbox/${id}/sender`)
		);
		expect(sender.address).toBe('petra@extern.example');
		expect(sender.recent.length).toBeGreaterThan(0);
	});

	it('Entwürfe: speichern, laden, nur eigene, löschen', async () => {
		const d = await data<{ id: string }>(
			await M('rita', '/drafts', {
				method: 'POST',
				json: { subject: 'Halb fertig', data: { subject: 'Halb fertig', bodyHtml: '<p>Hallo</p>' } }
			}),
			201
		);
		await data(
			await M('rita', `/drafts/${d.id}`, {
				method: 'PUT',
				json: { subject: 'Fast fertig', data: { subject: 'Fast fertig' } }
			})
		);
		expect((await data<{ subject: string }>(await M('rita', `/drafts/${d.id}`))).subject).toBe(
			'Fast fertig'
		);
		expect((await data<MailboxesResponse>(await M('rita', '/mailboxes'))).drafts).toBe(1);
		expect((await M('fred', `/drafts/${d.id}`)).status).toBe(404);
		await data(await M('rita', `/drafts/${d.id}`, { method: 'DELETE' }));
		expect(await data<unknown[]>(await M('rita', '/drafts'))).toEqual([]);
	});
});

describe('Erstimport eines großen Postfachs', () => {
	it('neueste zuerst, stapelweise, Fortschritt, ohne Spam-Fehlalarm, am Ende vollständig', async () => {
		const big = server('imap.gross.test');
		// 250 Mails desselben Absenders: die Regel „viele Mails in einer Stunde“ darf beim Bestand nicht greifen
		for (let i = 1; i <= 250; i++)
			mail(big, 'INBOX', `Altmail ${String(i).padStart(3, '0')}`, i % 2 === 0);
		const box = await data<ExtraMailbox>(
			await M('admin', '/admin/mailboxes', {
				method: 'POST',
				json: {
					name: 'Archivpostfach',
					address: 'archiv@lager.test',
					shares: [{ type: 'role', id: teamRoleId, level: 'read' }],
					imap: imap('imap.gross.test')
				}
			}),
			201
		);
		resetAllForTests(); // Ratenbegrenzung von „Jetzt abrufen“
		setSyncLimitsForTests({ chunk: 100, budgetMs: 1 });
		try {
			const first = await data<PollResult>(
				await M('admin', '/inbox/poll', { method: 'POST' }),
				201
			);
			expect(first.pending).toBe(true);
			expect(first.message).toContain('noch ca. 150');
			const page = await data<InboxListResponse>(
				await M('rita', `/inbox?mailbox=${encodeURIComponent(box.key)}&limit=100`)
			);
			expect(page.total).toBe(100);
			// die neuesten 100 (151–250) sind zuerst da
			expect(page.items.map((i) => i.subject).sort()[0]).toBe('Altmail 151');
			expect(page.items.some((i) => i.subject === 'Altmail 250')).toBe(true);
			// Gelesen vom Server übernommen
			expect(page.items.find((i) => i.subject === 'Altmail 250')!.read).toBe(true);
			expect(page.items.find((i) => i.subject === 'Altmail 249')!.read).toBe(false);
			// eine neue Mail während des Erstimports kommt sofort mit
			mail(big, 'INBOX', 'Ganz neu');
			const second = await data<PollResult>(
				await M('admin', '/inbox/poll', { method: 'POST' }),
				201
			);
			expect(second.pending).toBe(true);
			const neu = await data<InboxListResponse>(
				await M(
					'rita',
					`/inbox?mailbox=${encodeURIComponent(box.key)}&search=${encodeURIComponent('Ganz neu')}`
				)
			);
			expect(neu.total).toBe(1);
			const third = await data<PollResult>(
				await M('admin', '/inbox/poll', { method: 'POST' }),
				201
			);
			expect(third.pending).toBe(false);
			const all = await data<InboxListResponse>(
				await M('rita', `/inbox?mailbox=${encodeURIComponent(box.key)}&limit=1`)
			);
			expect(all.total).toBe(251);
			const spam = await data<InboxListResponse>(
				await M('rita', `/inbox?mailbox=${encodeURIComponent(box.key)}&filter=spam`)
			);
			expect(spam.total).toBe(0);
		} finally {
			setSyncLimitsForTests(null);
		}
	});
});

describe('Verwaltung und Versand', () => {
	beforeEach(() => resetAllForTests());
	it('kaputter Server: Status „error“, andere Postfächer laufen weiter', async () => {
		server('imap.kaputt.test').fail = true;
		const kaputt = await data<ExtraMailbox>(
			await M('admin', '/admin/mailboxes', {
				method: 'POST',
				json: { name: 'Kaputt', address: 'kaputt@lager.test', imap: imap('imap.kaputt.test') }
			}),
			201
		);
		mail(srv, 'INBOX', 'Trotzdem da');
		await poll();
		expect(subjects(await list(lager.key))).toContain('Trotzdem da');
		const k = (await data<ExtraMailbox[]>(await M('admin', '/admin/mailboxes'))).find(
			(m) => m.id === kaputt.id
		)!;
		expect(k.imap).toMatchObject({ status: 'error' });
		expect(k.imap!.message).toContain('abgelehnt');
		expect(k.imap!.message).not.toContain('imap-geheim');
	});

	it('Versand mit dem Postfach als Absender nutzt dessen SMTP-Server', async () => {
		const spy = vi.spyOn(core.mail, 'sendMessage');
		const form = new FormData();
		form.set(
			'data',
			JSON.stringify({
				senderKey: lager.key,
				subject: 'Infos zum Lager',
				bodyHtml: '<p>Hallo</p>',
				addresses: ['eltern@extern.example']
			})
		);
		await data(await M('rita', '/messages', { method: 'POST', body: form }), 201);
		await deliveriesIdleForTests();
		const call = spy.mock.calls.at(-1)![0] as { from: string; smtp?: Record<string, unknown> };
		expect(call.from).toBe('lager@lager.test');
		expect(call.smtp).toMatchObject({
			host: 'smtp.lager.test',
			port: 587,
			password: 'smtp-geheim'
		});
		spy.mockRestore();
	});

	it('Verbindungstest meldet IMAP und SMTP getrennt, ohne Zugangsdaten', async () => {
		setSmtpVerifierForTests(async () => {
			throw new Error('535 Authentication failed');
		});
		const result = await data<MailboxServerTest>(
			await M('admin', `/admin/mailboxes/${lager.id}/test`, { method: 'POST' }),
			201
		);
		expect(result.imap).toMatchObject({ ok: true });
		expect(result.smtp).toMatchObject({ ok: false, message: '535 Authentication failed' });
		expect((await M('rita', `/admin/mailboxes/${lager.id}/test`, { method: 'POST' })).status).toBe(
			403
		);
	});

	it('ändern: leeres Passwort behält es, neuer Server verwirft es; null entfernt', async () => {
		const same = await data<ExtraMailbox>(
			await M('admin', `/admin/mailboxes/${lager.id}`, {
				method: 'PATCH',
				json: { imap: imap('imap.lager.test', { password: '' }) }
			})
		);
		expect(same.imap!.hasPassword).toBe(true);
		const moved = await data<ExtraMailbox>(
			await M('admin', `/admin/mailboxes/${lager.id}`, {
				method: 'PATCH',
				json: { imap: imap('imap.neu.test', { password: undefined }) }
			})
		);
		expect(moved.imap).toMatchObject({ host: 'imap.neu.test', hasPassword: false, status: null });
		const removed = await data<ExtraMailbox>(
			await M('admin', `/admin/mailboxes/${lager.id}`, { method: 'PATCH', json: { smtp: null } })
		);
		expect(removed.smtp).toBeNull();
		expect(removed.imap).not.toBeNull();
	});
});
