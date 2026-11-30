-- Zusätzliche Postfächer mit eigenem Mailserver: Abgleich in beide Richtungen mit allen IMAP-Ordnern
-- (das Postfach bleibt in normalen Mailprogrammen nutzbar) und SMTP-Versand. Alle Spalten leer = wie bisher (Catch-all, Stamm-SMTP). Passwörter mit core.crypto verschlüsselt.

ALTER TABLE extra_mailboxes ADD COLUMN IF NOT EXISTS imap_host text;
ALTER TABLE extra_mailboxes ADD COLUMN IF NOT EXISTS imap_port integer;
ALTER TABLE extra_mailboxes ADD COLUMN IF NOT EXISTS imap_secure boolean;
ALTER TABLE extra_mailboxes ADD COLUMN IF NOT EXISTS imap_user text;
ALTER TABLE extra_mailboxes ADD COLUMN IF NOT EXISTS imap_password_enc text;
-- Sonderordner des Servers (beim Abgleich erkannt): Papierkorb, Spam
ALTER TABLE extra_mailboxes ADD COLUMN IF NOT EXISTS imap_trash text;
ALTER TABLE extra_mailboxes ADD COLUMN IF NOT EXISTS imap_junk text;
ALTER TABLE extra_mailboxes ADD COLUMN IF NOT EXISTS imap_last_at timestamptz;
ALTER TABLE extra_mailboxes ADD COLUMN IF NOT EXISTS imap_status text;
ALTER TABLE extra_mailboxes ADD COLUMN IF NOT EXISTS imap_message text;
ALTER TABLE extra_mailboxes ADD COLUMN IF NOT EXISTS smtp_host text;
ALTER TABLE extra_mailboxes ADD COLUMN IF NOT EXISTS smtp_port integer;
ALTER TABLE extra_mailboxes ADD COLUMN IF NOT EXISTS smtp_secure boolean;
ALTER TABLE extra_mailboxes ADD COLUMN IF NOT EXISTS smtp_user text;
ALTER TABLE extra_mailboxes ADD COLUMN IF NOT EXISTS smtp_password_enc text;

-- Freigabe zusätzlich an Berechtigungsrollen
ALTER TABLE extra_mailbox_shares DROP CONSTRAINT IF EXISTS extra_mailbox_shares_principal_type_check;
ALTER TABLE extra_mailbox_shares ADD CONSTRAINT extra_mailbox_shares_principal_type_check
	CHECK (principal_type IN ('group', 'member', 'user', 'role'));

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
