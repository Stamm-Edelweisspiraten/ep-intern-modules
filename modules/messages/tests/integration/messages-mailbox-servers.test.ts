/**
 * Zusatzpostfächer mit eigenem Mailserver (Migr. 0007): IMAP-Abruf direkt ins Postfach (ohne MOVE, Fortschritt
 * über UID, UIDVALIDITY-Wechsel), Passwort nie in Antworten und verworfen bei neuem Server, Versand über das
 * Postfach-SMTP, Verbindungstest, Freigabe an eine Rolle, ein kaputter Server hält andere nicht auf.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'bun:test';
import { eq, sql } from 'drizzle-orm';
import { core, moduleDb, rowsOf } from '$lib/sdk/server';
import type { RequestContext } from '$lib/sdk/types';
import membersModule from '$modules/members/module';
import { deliveriesIdleForTests } from '$modules/messages/delivery.service';
import {
	type ImapConfig,
	setImapConnectorForTests,
	setSmtpVerifierForTests
} from '$modules/messages/imap.client';
import messagesModule from '$modules/messages/module';
import type {
	ExtraMailbox,
	InboxListResponse,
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
let lesenRoleId = '';

// --- IMAP-Ersatz: je Host ein Postfach --------------------------------------------------------

interface FakeBox {
	uidValidity: number;
	mails: { uid: number; source: Buffer }[];
	fail?: boolean;
}
const servers: Record<string, FakeBox> = {};
const logins: ImapConfig[] = [];
let moves = 0;
let counter = 0;

function mail(host: string, to: string, subject: string): void {
	const box = (servers[host] ??= { uidValidity: 1, mails: [] });
	const source = [
		'From: Petra Extern <petra@extern.example>',
		`To: ${to}`,
		`Subject: ${subject}`,
		`Date: ${new Date(Date.now() - 60_000).toUTCString()}`,
		`Message-ID: <s${++counter}.${Date.now()}@extern.example>`,
		'MIME-Version: 1.0',
		'Content-Type: text/plain; charset=utf-8',
		'',
		'Hallo!',
		''
	].join('\r\n');
	const uid = (box.mails.at(-1)?.uid ?? 0) + 1;
	box.mails.push({ uid, source: Buffer.from(source, 'utf8') });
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
const poll = async () => data<PollResult>(await M('admin', '/inbox/poll', { method: 'POST' }), 201);
const list = async (who: string, mailbox: string) =>
	data<InboxListResponse>(await M(who, `/inbox?mailbox=${encodeURIComponent(mailbox)}`));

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
	folder: 'INBOX',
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

beforeAll(async () => {
	setMailTransportForTests({ sendMail: async () => undefined });
	setImapConnectorForTests(async (cfg) => {
		const box = servers[cfg.host];
		if (!box || box.fail) throw new Error(`Anmeldung an ${cfg.host} abgelehnt`);
		logins.push(cfg);
		return {
			fetch: async () => [],
			fetchNew: async (since, limit) => ({
				uidValidity: box.uidValidity,
				messages: box.mails
					.filter((m) => m.uid > since)
					.slice(0, limit)
					.map((m) => ({ uid: m.uid, size: m.source.length, source: m.source, truncated: false }))
			}),
			move: async () => void moves++,
			close: async () => undefined
		};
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
	lesenRoleId = await createRole(admin, { name: 'Lagerteam', permissions: perms });
	await mkUser('rita', lesenRoleId);
	await mkUser('fred', await createRole(admin, { name: 'Andere', permissions: perms }));
	servers['imap.lager.test'] = { uidValidity: 7, mails: [] };
});
afterAll(async () => {
	setMailTransportForTests(undefined);
	setImapConnectorForTests(undefined);
	setSmtpVerifierForTests(undefined);
	uninstallFakeStorage();
	await close();
});

describe('Eigener Mailserver', () => {
	it('anlegen: Passwörter verschlüsselt, nie in der Antwort; Freigabe an eine Rolle', async () => {
		lager = await data<ExtraMailbox>(
			await M('admin', '/admin/mailboxes', {
				method: 'POST',
				json: {
					name: 'Lager',
					address: 'lager@lager.test',
					shares: [{ type: 'role', id: lesenRoleId, level: 'edit' }],
					imap: imap('imap.lager.test'),
					smtp
				}
			}),
			201
		);
		expect(lager.imap).toMatchObject({
			host: 'imap.lager.test',
			hasPassword: true,
			folder: 'INBOX'
		});
		expect(lager.smtp).toMatchObject({ host: 'smtp.lager.test', hasPassword: true });
		expect(JSON.stringify(lager)).not.toContain('geheim');
		expect(lager.shares[0]).toMatchObject({ type: 'role', name: 'Lagerteam' });
		const [row] = await moduleDb('messages').transaction((tx) =>
			rowsOf(tx, sql`SELECT imap_password_enc FROM extra_mailboxes WHERE id = ${lager.id}`)
		);
		expect(String(row!.imap_password_enc)).not.toContain('imap-geheim');
	});

	it('Abruf: direkt ins Postfach, kein MOVE, zweiter Lauf importiert nichts doppelt', async () => {
		mail('imap.lager.test', 'irgendwer@ganz-anders.test', 'Anmeldung Herbstlager');
		mail('imap.lager.test', 'lager@lager.test', 'Frage zur Packliste');
		await poll();
		expect(logins.at(-1)).toMatchObject({ host: 'imap.lager.test', password: 'imap-geheim' });
		const inbox = await list('rita', lager.key);
		expect(inbox.items.map((i) => i.subject).sort()).toEqual([
			'Anmeldung Herbstlager',
			'Frage zur Packliste'
		]);
		await poll();
		expect((await list('rita', lager.key)).items).toHaveLength(2);
		expect(moves).toBe(0);
		// fremde Person ohne Freigabe → 404
		expect((await M('fred', `/inbox?mailbox=${encodeURIComponent(lager.key)}`)).status).toBe(404);
		const [after] = await data<ExtraMailbox[]>(await M('admin', '/admin/mailboxes'));
		expect(after!.imap).toMatchObject({ status: 'ok' });
	});

	it('UIDVALIDITY-Wechsel: von vorn lesen, Doppelimport-Schutz greift', async () => {
		const box = servers['imap.lager.test']!;
		box.uidValidity = 8;
		mail('imap.lager.test', 'lager@lager.test', 'Nach dem Umzug');
		await poll();
		expect((await list('rita', lager.key)).items).toHaveLength(3);
	});

	it('kaputter Server: Status „error“, andere Postfächer laufen weiter', async () => {
		servers['imap.kaputt.test'] = { uidValidity: 1, mails: [], fail: true };
		const kaputt = await data<ExtraMailbox>(
			await M('admin', '/admin/mailboxes', {
				method: 'POST',
				json: { name: 'Kaputt', address: 'kaputt@lager.test', imap: imap('imap.kaputt.test') }
			}),
			201
		);
		mail('imap.lager.test', 'lager@lager.test', 'Trotzdem da');
		await poll();
		expect((await list('rita', lager.key)).items).toHaveLength(4);
		const all = await data<ExtraMailbox[]>(await M('admin', '/admin/mailboxes'));
		const k = all.find((m) => m.id === kaputt.id)!;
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
			await M('admin', `/admin/mailboxes/${lager.id}`, {
				method: 'PATCH',
				json: { smtp: null }
			})
		);
		expect(removed.smtp).toBeNull();
		expect(removed.imap).not.toBeNull();
	});

	it('Verbindungstest meldet IMAP und SMTP getrennt, ohne Zugangsdaten', async () => {
		const box = await data<ExtraMailbox>(
			await M('admin', `/admin/mailboxes/${lager.id}`, {
				method: 'PATCH',
				json: { imap: imap('imap.lager.test'), smtp }
			})
		);
		setSmtpVerifierForTests(async () => {
			throw new Error('535 Authentication failed');
		});
		const result = await data<MailboxServerTest>(
			await M('admin', `/admin/mailboxes/${box.id}/test`, { method: 'POST' }),
			201
		);
		expect(result.imap).toMatchObject({ ok: true });
		expect(result.smtp).toMatchObject({ ok: false, message: '535 Authentication failed' });
		expect((await M('rita', `/admin/mailboxes/${box.id}/test`, { method: 'POST' })).status).toBe(
			403
		);
	});
});
