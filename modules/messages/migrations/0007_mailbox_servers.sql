-- Zusätzliche Postfächer mit eigenem Mailserver: IMAP-Abruf (Mails bleiben auf dem Server, Fortschritt über UID)
-- und SMTP-Versand. Alle Spalten leer = wie bisher (Catch-all, Stamm-SMTP). Passwörter mit core.crypto verschlüsselt.

ALTER TABLE extra_mailboxes ADD COLUMN IF NOT EXISTS imap_host text;
ALTER TABLE extra_mailboxes ADD COLUMN IF NOT EXISTS imap_port integer;
ALTER TABLE extra_mailboxes ADD COLUMN IF NOT EXISTS imap_secure boolean;
ALTER TABLE extra_mailboxes ADD COLUMN IF NOT EXISTS imap_user text;
ALTER TABLE extra_mailboxes ADD COLUMN IF NOT EXISTS imap_password_enc text;
ALTER TABLE extra_mailboxes ADD COLUMN IF NOT EXISTS imap_folder text;
ALTER TABLE extra_mailboxes ADD COLUMN IF NOT EXISTS imap_uid_validity bigint;
ALTER TABLE extra_mailboxes ADD COLUMN IF NOT EXISTS imap_last_uid bigint;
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
