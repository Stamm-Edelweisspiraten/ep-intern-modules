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
CREATE INDEX IF NOT EXISTS inbox_messages_imap_idx ON inbox_messages (mailbox_key, imap_path, imap_uid);

-- Server-Ordner zum App-Ordner (eindeutig je Postfach)
ALTER TABLE inbox_folders ADD COLUMN IF NOT EXISTS imap_path text;
CREATE UNIQUE INDEX IF NOT EXISTS inbox_folders_imap_unique
	ON inbox_folders (mailbox_key, imap_path) WHERE imap_path IS NOT NULL;

-- Stand je Server-Ordner: UIDVALIDITY und höchste übernommene UID
CREATE TABLE IF NOT EXISTS imap_folder_state (
	mailbox_key text NOT NULL,
	path text NOT NULL,
	uid_validity bigint NOT NULL,
	last_uid bigint NOT NULL DEFAULT 0,
	PRIMARY KEY (mailbox_key, path)
);
