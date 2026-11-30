-- Abgleich in beide Richtungen mit allen IMAP-Ordnern (Postfach bleibt in normalen Mailprogrammen nutzbar),
-- schneller Erstimport (neueste zuerst), Gelesen/Stern als Server-Flags und Mailprogramm-Funktionen
-- (Archiv, Stern, Wiedervorlage, Kategorien, Entwürfe). Die Spalten imap_folder, imap_uid_validity und
-- imap_last_uid aus 0007 werden nicht mehr genutzt (Stand je Ordner jetzt in imap_folder_state).

-- Sonderordner des Servers (beim Abgleich erkannt): Papierkorb, Spam
ALTER TABLE extra_mailboxes ADD COLUMN IF NOT EXISTS imap_trash text;
ALTER TABLE extra_mailboxes ADD COLUMN IF NOT EXISTS imap_junk text;

-- Ort einer abgeglichenen Mail auf dem Server (Ordnerpfad + UID); NULL = nicht (mehr) auf dem Server
ALTER TABLE inbox_messages ADD COLUMN IF NOT EXISTS imap_path text;
ALTER TABLE inbox_messages ADD COLUMN IF NOT EXISTS imap_uid bigint;
-- Zuletzt bekannte Flags auf dem Server (\Seen, \Flagged): Änderungen im Mailprogramm erkennen
ALTER TABLE inbox_messages ADD COLUMN IF NOT EXISTS imap_seen boolean;
ALTER TABLE inbox_messages ADD COLUMN IF NOT EXISTS imap_flagged boolean;
CREATE INDEX IF NOT EXISTS inbox_messages_imap_idx ON inbox_messages (mailbox_key, imap_path, imap_uid);

-- Server-Ordner zum App-Ordner (eindeutig je Postfach)
ALTER TABLE inbox_folders ADD COLUMN IF NOT EXISTS imap_path text;
CREATE UNIQUE INDEX IF NOT EXISTS inbox_folders_imap_unique
	ON inbox_folders (mailbox_key, imap_path) WHERE imap_path IS NOT NULL;

-- Stand je Server-Ordner: UIDVALIDITY, höchste übernommene UID (neue Mails) und niedrigste beim Nachladen
-- des Bestands (neueste zuerst; NULL = Erstabgleich noch nicht begonnen, 1 = Bestand vollständig)
CREATE TABLE IF NOT EXISTS imap_folder_state (
	mailbox_key text NOT NULL,
	path text NOT NULL,
	uid_validity bigint NOT NULL,
	last_uid bigint NOT NULL DEFAULT 0,
	low_uid bigint,
	PRIMARY KEY (mailbox_key, path)
);

-- Mailprogramm-Funktionen: Archiv, Markierung (Stern), Wiedervorlage, Kategorie – gemeinsam für alle mit Zugriff
ALTER TABLE inbox_messages ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE inbox_messages ADD COLUMN IF NOT EXISTS starred boolean NOT NULL DEFAULT false;
ALTER TABLE inbox_messages ADD COLUMN IF NOT EXISTS snoozed_until timestamptz;
ALTER TABLE inbox_messages ADD COLUMN IF NOT EXISTS category_id text;
CREATE INDEX IF NOT EXISTS inbox_messages_category_idx ON inbox_messages (category_id) WHERE category_id IS NOT NULL;

-- Archiv-Ordner des Servers (beim Abgleich erkannt)
ALTER TABLE extra_mailboxes ADD COLUMN IF NOT EXISTS imap_archive text;

-- Kategorien (für alle Postfächer gleich), mit Farbe; Löschen nimmt die Kategorie von den Mails
CREATE TABLE IF NOT EXISTS inbox_categories (
	id text PRIMARY KEY,
	name text NOT NULL,
	color text NOT NULL,
	position integer NOT NULL DEFAULT 0,
	CONSTRAINT inbox_categories_name_check CHECK (char_length(name) BETWEEN 1 AND 40),
	CONSTRAINT inbox_categories_color_check CHECK (color ~ '^#[0-9a-f]{6}$')
);
INSERT INTO inbox_categories (id, name, color, position) VALUES
	('in-progress', 'In Bearbeitung', '#3b82f6', 1),
	('waiting', 'Wartet auf Antwort', '#eab308', 2),
	('done', 'Erledigt', '#22c55e', 3)
ON CONFLICT (id) DO NOTHING;

-- Entwürfe je Person (Formularstand als JSON, ohne neu hochgeladene Anhänge)
CREATE TABLE IF NOT EXISTS message_drafts (
	id text PRIMARY KEY,
	user_id text NOT NULL,
	subject text NOT NULL DEFAULT '',
	data jsonb NOT NULL,
	updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS message_drafts_user_idx ON message_drafts (user_id, updated_at DESC);

-- In der App aufgeräumte Mails, die noch auf dem Server liegen (Aufbewahrung, Papierkorb): nicht erneut importieren
CREATE TABLE IF NOT EXISTS imap_skip_uids (
	mailbox_key text NOT NULL,
	path text NOT NULL,
	uid bigint NOT NULL,
	PRIMARY KEY (mailbox_key, path, uid)
);
