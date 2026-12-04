---
paths: ["modules/learning/**"]
---

# Modul `learning` (Lernen / Lernpfade)

Selbstlernen für Gruppen: Gruppenleitungen legen je Gruppe **Einheiten** (Ordner) an, darin **Lernpfade** aus aneinandergereihten
**Aufgaben**, und veröffentlichen sie. Mitglieder (eigenes Konto) und Eltern (für verknüpfte Kinder) bearbeiten veröffentlichte Pfade;
die Leitung sieht den Fortschritt je Pfad. Schema `mod_learning`, Version 1.1.0 (2026-12-04), Abhängigkeit `members ^1.15.0`.
Navigation „Lernen“ (Icon `presentation`, `order` 55).

Nutzerentscheidungen (2026-12-04): Gruppe → Einheiten → Lernpfade → Aufgaben; alle Typen werden **automatisch** gegen die
Musterlösung geprüft (Freitext normalisiert: trim, Kleinschreibung, Leerraum); Lernende = eigenes Konto + Eltern; Fortschritt pro Pfad.

## Aufgabentypen
`info` (nur Text/Bild, „Weiter“ = Antwort `{type:'info'}`, zählt als richtig), `text` (erlaubte Antworten), `cloze`
(`[[Antwort|Alternative]]` im Text), `math` (Zahl + Toleranz, Komma erlaubt, Einheit), `choice` (2–10 Optionen Text/Bild, Einfach-
oder Mehrfachauswahl), `truefalse` (1–20 Aussagen), `match` (2–12 Paare, je Seite Text oder Bild; rechte Seite gemischt),
`order` (2–12 Elemente, gemischt), `categorize` (2–6 Kategorien, insgesamt 2–24 Elemente, gemischt). Slot-IDs sind neutral, die
Zuordnung steht nur in `tasks.solution.key`. Bilder im Aufgabentext (Rich-Text) und in allen Items (`itemImageIds`) gehören zum Pfad
(`images`, sonst 422). **`tasks.solution` geht nie an Lernende**; sie bekommen `tasks.content` und `AnswerResult`.
Beim Ändern einer Aufgabe werden ihre Antworten gelöscht (Slot-IDs ändern sich). Migration `0002_task_types` erweitert den
`CHECK` auf `tasks.type` (v1.1.0).

**Vorschau (Leitung, `learning.content.write`, Scope wie Verwaltung, fremd 404):** `GET /paths/:id/preview` → `PreviewPath` (auch
Entwürfe; Mitglied `{ id: '', name: 'Vorschau' }`, je Aufgabe `solution` = richtige Antwort aus `solutionAnswer`);
`POST /preview/tasks/:id/answer` (`{ answer }`) → `AnswerResult` mit `tries: 1`, speichert nichts.

## Dateien (`modules/learning/`)
| Datei | Inhalt |
|---|---|
| `module.ts` | Manifest, Rechte, `defaultRoleGrants` (Gruppenleitung: write+learn, Mitglied: learn), Migrationen `0001_init`, `0002_task_types`, `resetAreas`, `onMemberDeleted`, Endpoints |
| `schemas.ts` | `MODULE_ID`, `PERM`, Limits, Zod (`unitInput`, `pathInput`, `taskInput`, `answerInput`, …), DTOs (u. a. `PreviewPath`, `previewAnswerInput`), reine Helfer `parseCloze`, `normalizeAnswer`, `parseNumber`, `imageUrl` |
| `grading.ts` | `buildTask` (Eingabe → `content` + `solution`), `grade`, `solutionAnswer` (Vorschau), `itemImageIds` (rein, Unit-Test) |
| `files.ts` | Storage mit Systemkontext `learning-files`, Varianten `thumb`/`web` WebP, Pfad `paths/<pathId>/<imageId>-<variant>.webp` |
| `access.ts` | Scopes: verwaltbare Gruppen (`listLedGroups` bzw. alle mit `learning.content.all`), Lern-Scope über `listLinkedMembers` |
| `manage.endpoints.ts` | Einheiten, Pfade, Aufgaben, Reihenfolge, Fortschritt, Vorschau (`learning.content.write`) |
| `learn.endpoints.ts` | Übersicht, Pfad ohne Lösung, Antwort prüfen (`learning.path.learn`) |
| `images.endpoints.ts` | Bilder hochladen/ausliefern/löschen (Ausliefern für Leitung **oder** Lernende der Gruppe) |
| `privacy.ts` | `onMemberDeleted` (Antworten), `resetAreas` |
| `ui.ts`, `pages/` | `''` LearnPage, `manage` ManagePage, `manage/paths/:id` PathEditorPage, `…/progress` ProgressPage, `…/preview` PreviewPage (= PlayerPage mit `preview`: lädt/prüft über die Vorschau-Endpunkte, „Lösung zeigen“), `paths/:id` PlayerPage (`?member=`, grauer Fortschrittsbalken); `editor/` (TaskEditor, ItemInput Text/Bild, Editor je Typ), `player/` (je Typ; MatchBoard, OrderTask, CategoryBoard: Drag & Drop + Tippen/Knöpfe) |

## Rechte
| Schlüssel | Bedeutung |
|---|---|
| `learning.content.write` | Inhalte der **geleiteten** Gruppen verwalten, Fortschritt sehen |
| `learning.content.all` | alle Gruppen (nur Administrator) |
| `learning.path.learn` | veröffentlichte Pfade der Gruppen eigener/verknüpfter Mitglieder bearbeiten |

Fremde Objekte → 404. Gruppen-IDs ohne FK: gelöschte Gruppen hinterlassen Einheiten (wie in anderen Modulen, siehe `module-members.md`).
Bewusst weggelassen (v1): Suche, KI-Hilfe, Benachrichtigungen, Datenauskunft.
