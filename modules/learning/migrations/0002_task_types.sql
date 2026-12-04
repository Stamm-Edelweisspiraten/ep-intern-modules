-- v1.1.0: neue Aufgabentypen (Info, Multiple Choice, Wahr/Falsch, Reihenfolge, Kategorien)
ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_type_check;
ALTER TABLE tasks ADD CONSTRAINT tasks_type_check
	CHECK (type IN ('info', 'text', 'cloze', 'math', 'choice', 'truefalse', 'match', 'order', 'categorize'));
