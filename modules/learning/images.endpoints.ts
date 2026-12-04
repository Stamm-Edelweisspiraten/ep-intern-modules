/**
 * Bilder der Lernpfade (Aufgabentext und Zuordnungen): Hochladen/Löschen durch die Leitung, Ausliefern an Leitung
 * oder Lernende der Gruppe (veröffentlichter Pfad). Varianten `thumb`/`web` ohne Metadaten; Dateipfade folgen aus
 * Pfad-ID und Bild-ID (`files.ts`), die Tabelle speichert sie nicht. Core-Dienste nie in der Transaktion.
 */
import { sql } from 'drizzle-orm';
import {
	core,
	defineEndpoint,
	errors,
	IMAGE_RATE_LIMIT,
	num,
	readUpload,
	rowsOf,
	type AnyApiEndpoint,
	type Tx
} from '$lib/sdk/server';
import { manageableGroups, membersService, notFound, requireManaged } from './access';
import { VARIANT_SPECS, db, fileResponse, filesCtx, removeFiles, variantPath } from './files';
import {
	IMAGE_CONTENT_TYPES,
	IMAGE_VARIANTS,
	MAX_IMAGE_BYTES,
	MAX_PATH_IMAGES,
	MODULE_ID,
	PERM,
	idParams,
	imageParams,
	imageUrl,
	type ImageVariant
} from './schemas';

const tags = ['Modul: learning'];
const MAX_MB = Math.round(MAX_IMAGE_BYTES / (1024 * 1024));

/** Endung je Variante (alle Varianten werden als WebP gespeichert) */
const extensionOf = (variant: ImageVariant) =>
	VARIANT_SPECS.find((s) => s.name === variant)?.format ?? 'webp';

/** Alle Storage-Pfade der Bilder (für das Entfernen nach dem Löschen) */
export const imageFilePaths = (images: { id: string; pathId: string }[]): string[] =>
	images.flatMap((i) => IMAGE_VARIANTS.map((v) => variantPath(i.pathId, i.id, v, extensionOf(v))));

export const imagesEndpoints: AnyApiEndpoint[] = [
	defineEndpoint({
		method: 'POST',
		path: '/paths/:id/images',
		summary: 'Bild zu einem Lernpfad hochladen (multipart, Feld "file")',
		description: `Erlaubt: JPEG, PNG, WebP, AVIF, GIF bis ${MAX_MB} MB, höchstens ${MAX_PATH_IMAGES} Bilder je Pfad. Metadaten werden entfernt. Antwort \`{ id, src }\` für den Rich-Text-Editor.`,
		tags,
		permission: PERM.contentWrite,
		params: idParams,
		handler: async ({ ctx, params, request }): Promise<{ id: string; src: string }> => {
			const groups = await manageableGroups(ctx);
			await db().transaction(async (tx) => {
				await requireManaged(tx, groups, 'path', params.id);
				await assertRoom(tx, params.id);
			});
			const file = await readUpload(request, {
				maxBytes: MAX_IMAGE_BYTES,
				allowedTypes: IMAGE_CONTENT_TYPES,
				typesLabel: 'JPEG, PNG, WebP, AVIF oder GIF',
				detectMissingType: true,
				sniff: false
			});
			const processed = await core.images.process(file.bytes, {
				variants: VARIANT_SPECS,
				maxInputBytes: MAX_IMAGE_BYTES
			});
			const imageId = crypto.randomUUID();
			const uploaded: string[] = [];
			try {
				for (const name of IMAGE_VARIANTS) {
					const variant = processed.variants.find((v) => v.name === name);
					if (!variant) throw errors.unavailable('Bildverarbeitung unvollständig');
					const path = variantPath(params.id, imageId, name, extensionOf(name));
					await core.storage.upload(filesCtx(), {
						module: MODULE_ID,
						path,
						file: variant.bytes,
						contentType: variant.contentType,
						name: path.split('/').pop()!
					});
					uploaded.push(path);
				}
				await db().transaction(async (tx) => {
					await tx.execute(
						sql`SELECT pg_advisory_xact_lock(hashtext(${`learning:images:${params.id}`}))`
					);
					await assertRoom(tx, params.id);
					await tx.execute(
						sql`INSERT INTO images (id, path_id, uploaded_by)
							VALUES (${imageId}, ${params.id}, ${ctx.userId ?? null})`
					);
				});
			} catch (e) {
				await removeFiles(uploaded);
				throw e;
			}
			await core.audit.logFromContext(ctx, 'learning.image.uploaded', {
				target: params.id,
				metadata: { imageId }
			});
			return { id: imageId, src: imageUrl(imageId) };
		}
	}),
	defineEndpoint({
		method: 'GET',
		path: '/images/:id/:variant',
		summary:
			'Bild abrufen (thumb, web) – Leitung der Gruppe oder Lernende eines veröffentlichten Pfads',
		tags,
		permission: PERM.pathLearn,
		params: imageParams,
		rateLimit: IMAGE_RATE_LIMIT,
		handler: async ({ ctx, params }) => {
			const [img] = await db().transaction((tx) =>
				rowsOf(
					tx,
					sql`SELECT i.path_id, p.published, u.group_id FROM images i
						JOIN paths p ON p.id = i.path_id JOIN units u ON u.id = p.unit_id
						WHERE i.id = ${params.id}`
				)
			);
			if (!img) throw notFound();
			const groupId = String(img.group_id);
			let allowed = (await manageableGroups(ctx)).some((g) => g.id === groupId);
			if (!allowed && img.published === true && ctx.userId) {
				const linked = await (await membersService()).listLinkedMembers(ctx);
				allowed = linked.some((m) => m.groups.some((g) => g.id === groupId));
			}
			if (!allowed) throw notFound();
			const path = variantPath(
				String(img.path_id),
				params.id,
				params.variant,
				extensionOf(params.variant)
			);
			return fileResponse(path, 'private, max-age=3600');
		}
	}),
	defineEndpoint({
		method: 'DELETE',
		path: '/images/:id',
		summary: 'Bild löschen (inkl. Dateien)',
		tags,
		permission: PERM.contentWrite,
		params: idParams,
		handler: async ({ ctx, params }) => {
			const groups = await manageableGroups(ctx);
			const pathId = await db().transaction(async (tx) => {
				await requireManaged(tx, groups, 'image', params.id);
				// UUID als Teilstring reicht: kommt nur als data-image-id bzw. imageId vor
				const like = `%${params.id}%`;
				const [used] = await rowsOf(
					tx,
					sql`SELECT 1 AS x FROM tasks t JOIN images i ON i.path_id = t.path_id
						WHERE i.id = ${params.id} AND (t.prompt_html LIKE ${like} OR t.solution::text LIKE ${like})
						LIMIT 1`
				);
				if (used) throw errors.conflict('Das Bild wird noch in einer Aufgabe verwendet');
				const [r] = await rowsOf(
					tx,
					sql`DELETE FROM images WHERE id = ${params.id} RETURNING path_id`
				);
				return String(r!.path_id);
			});
			await removeFiles(imageFilePaths([{ id: params.id, pathId }]));
			await core.audit.logFromContext(ctx, 'learning.image.deleted', {
				target: pathId,
				metadata: { imageId: params.id }
			});
			return { id: params.id, deleted: true };
		}
	})
];

/** Pfad vorhanden (zwischenzeitlich gelöscht → 404 statt FK-Fehler) und noch Platz */
async function assertRoom(tx: Tx, pathId: string) {
	const [r] = await rowsOf(
		tx,
		sql`SELECT count(*)::int AS n FROM images WHERE path_id = ${pathId}`
	);
	const [p] = await rowsOf(tx, sql`SELECT 1 AS x FROM paths WHERE id = ${pathId}`);
	if (!p) throw notFound();
	if (num(r?.n) >= MAX_PATH_IMAGES) {
		throw errors.conflict(`Höchstens ${MAX_PATH_IMAGES} Bilder je Lernpfad`);
	}
}
