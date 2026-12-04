-- Lernen: Gruppe (members, ohne FK) → Einheiten → Lernpfade → Aufgaben; Antworten je Mitglied
CREATE TABLE IF NOT EXISTS units (
	id text PRIMARY KEY,
	group_id text NOT NULL,
	title text NOT NULL,
	description text,
	position integer NOT NULL DEFAULT 0,
	created_by text,
	created_at timestamptz NOT NULL DEFAULT now(),
	updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS units_group_idx ON units (group_id, position);

CREATE TABLE IF NOT EXISTS paths (
	id text PRIMARY KEY,
	unit_id text NOT NULL REFERENCES units (id) ON DELETE CASCADE,
	title text NOT NULL,
	description text,
	position integer NOT NULL DEFAULT 0,
	published boolean NOT NULL DEFAULT false,
	created_by text,
	created_at timestamptz NOT NULL DEFAULT now(),
	updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS paths_unit_idx ON paths (unit_id, position);

-- `solution` wird nie an Lernende ausgeliefert
CREATE TABLE IF NOT EXISTS tasks (
	id text PRIMARY KEY,
	path_id text NOT NULL REFERENCES paths (id) ON DELETE CASCADE,
	position integer NOT NULL DEFAULT 0,
	type text NOT NULL CHECK (type IN ('text', 'cloze', 'math', 'match')),
	prompt_html text NOT NULL DEFAULT '',
	content jsonb NOT NULL DEFAULT '{}'::jsonb,
	solution jsonb NOT NULL DEFAULT '{}'::jsonb,
	created_at timestamptz NOT NULL DEFAULT now(),
	updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tasks_path_idx ON tasks (path_id, position);

CREATE TABLE IF NOT EXISTS images (
	id text PRIMARY KEY,
	path_id text NOT NULL REFERENCES paths (id) ON DELETE CASCADE,
	uploaded_by text,
	created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS images_path_idx ON images (path_id);

CREATE TABLE IF NOT EXISTS answers (
	member_id text NOT NULL,
	task_id text NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
	answer jsonb NOT NULL,
	correct boolean NOT NULL,
	tries integer NOT NULL DEFAULT 1,
	updated_at timestamptz NOT NULL DEFAULT now(),
	PRIMARY KEY (member_id, task_id)
);
CREATE INDEX IF NOT EXISTS answers_task_idx ON answers (task_id);
