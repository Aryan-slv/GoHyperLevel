/** Does this text read as German? Used by german-scan.mjs (sources) and german-crawl.mjs (screens). */
// Words that are not also English ("die", "in", "was", "man" are left out).
const WORDS = /(?<![\p{L}])(und|oder|nicht|kein|keine|keinen|mit|für|von|vom|zum|zur|der|das|den|dem|ein|eine|einen|einem|einer|ist|sind|wird|werden|wurde|auf|aus|bei|nach|noch|schon|alle|alles|jetzt|bitte|dein|deine|deinen|dich|ich|wir|ihr|ohne|gibt|kann|soll|muss|neu|neue|neuer|neues|neuen|wählen|speichern|anlegen|bearbeiten|zurück|weiter|abbrechen|senden|suchen|wenn|dann|aber|auch|nur|wie|mehr|seit|heute|gestern|morgen|Woche|Monat|Jahr|Kontakt|Kontakte|Termin|Termine|Rechnung|Rechnungen|Einstellungen|Nachricht|Nachrichten|Aufgabe|Aufgaben|Konto|Vorlage|Vorlagen|Löschen|Hinzufügen|Übersicht|Anruf|Anrufe|Mein|Meine|Kurs|Kurse|Lektion|Willkommen|abmelden|anmelden|unterschreiben|verbindlich|ablehnen|annehmen|bestätigen)(?![\p{L}])/iu;

export function looksGerman(s) {
  // merge tags, placeholders, URLs and addresses are not words
  const t = s.replace(/\{\{[^}]*\}\}|\{\w+\}|https?:\S+|\S+@\S+|(?<![\p{L}])\/[a-z]+\b/gu, ' ');
  if (!/\p{L}{2}/u.test(t)) return false;
  // code-like values (class lists, keys, SQL) are not UI text
  if (/^[a-z0-9_.:/#=?&%-]+( [a-z0-9_.:/#=?&%-]+)*$/.test(t) || /\b(SELECT|INSERT|UPDATE|DELETE) .*\b(FROM|INTO|SET)\b/.test(t)) return false;
  return /[äöüÄÖÜß]/.test(t) || WORDS.test(t);
}
