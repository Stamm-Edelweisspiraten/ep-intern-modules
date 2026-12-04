---
paths: ["modules/learning/**"]
---

# Modul `learning` (Lernen / Lernpfade)

Selbstlernen für Gruppen: Gruppenleitungen legen je Gruppe **Einheiten** (Ordner) an, darin **Lernpfade** aus aneinandergereihten
**Aufgaben**, und veröffentlichen sie. Mitglieder (eigenes Konto) und Eltern (für verknüpfte Kinder) bearbeiten veröffentlichte Pfade;
die Leitung sieht den Fortschritt je Pfad. Schema `mod_learning`, Version 1.0.0 (2026-12-04), Abhängigkeit `members ^1.15.0`.
Navigation „Lernen“ (Icon `presentation`, `order` 55).

Nutzerentscheidungen (2026-12-04): Gruppe → Einheiten → Lernpfade → Aufgaben; alle Typen werden **automatisch** gegen die
Musterlösung geprüft (Freitext normalisiert: trim, Kleinschreibung, Leerraum); Lernende = eigenes Konto + Eltern; Fortschritt pro Pfad.

## Aufgabentypen
`text` (erlaubte Antworten), `cloze` (`[[Antwort|Alternative]]` im Text), `math` (Zahl + Toleranz, Komma erlaubt, Einheit),
`match` (2–12 Paare, je Seite Text oder Bild; rechte Seite gemischt, Slot-IDs neutral). Bilder im Aufgabentext (Rich-Text) und in
Zuordnungen gehören zum Pfad (`images`). **`tasks.solution` geht nie an Lernende**; sie bekommen `tasks.content` und `AnswerResult`.
Beim Ändern einer Aufgabe werden ihre Antworten gelöscht (Slot-IDs ändern sich).

## Dateien (`modules/learning/`)
| Datei | Inhalt |
|---|---|
| `module.ts` | Manifest, Rechte, `defaultRoleGrants` (Gruppenleitung: write+learn, Mitglied: learn), Migration, `resetAreas`, `onMemberDeleted`, Endpoints |
| `schemas.ts` | `MODULE_ID`, `PERM`, Limits, Zod (`unitInput`, `pathInput`, `taskInput`, `answerInput`, …), DTOs, reine Helfer `parseCloze`, `normalizeAnswer`, `parseNumber`, `imageUrl` |
| `grading.ts` | `buildTask` (Eingabe → `content` + `solution`), `grade` (rein, Unit-Test) |
| `files.ts` | Storage mit Systemkontext `learning-files`, Varianten `thumb`/`web` WebP, Pfad `paths/<pathId>/<imageId>-<variant>.webp` |
| `access.ts` | Scopes: verwaltbare Gruppen (`listLedGroups` bzw. alle mit `learning.content.all`), Lern-Scope über `listLinkedMembers` |
| `manage.endpoints.ts` | Einheiten, Pfade, Aufgaben, Reihenfolge, Fortschritt (`learning.content.write`) |
| `learn.endpoints.ts` | Übersicht, Pfad ohne Lösung, Antwort prüfen (`learning.path.learn`) |
| `images.endpoints.ts` | Bilder hochladen/ausliefern/löschen (Ausliefern für Leitung **oder** Lernende der Gruppe) |
| `privacy.ts` | `onMemberDeleted` (Antworten), `resetAreas` |
| `ui.ts`, `pages/` | `''` LearnPage, `manage` ManagePage, `manage/paths/:id` PathEditorPage, `…/progress` ProgressPage, `paths/:id` PlayerPage (`?member=`); `editor/`, `player/` (MatchBoard: Drag & Drop + Tippen) |

## Rechte
| Schlüssel | Bedeutung |
|---|---|
| `learning.content.write` | Inhalte der **geleiteten** Gruppen verwalten, Fortschritt sehen |
| `learning.content.all` | alle Gruppen (nur Administrator) |
| `learning.path.learn` | veröffentlichte Pfade der Gruppen eigener/verknüpfter Mitglieder bearbeiten |

Fremde Objekte → 404. Gruppen-IDs ohne FK: gelöschte Gruppen hinterlassen Einheiten (wie in anderen Modulen, siehe `module-members.md`).
Bewusst weggelassen (v1): Suche, KI-Hilfe, Benachrichtigungen, Datenauskunft.
