/**
 * Translates German server-generated notification titles & bodies (pm_notifications, push_log,
 * web push) into English when the user's locale is 'en'.
 *
 * Unlike errors-en.ts, notification frames contain user-entered task/project/quote names that
 * may themselves be in German (e.g. "Überfällig: Rückruf: Fragen zum Vertrag"), so we always
 * translate the surrounding notification pattern regardless of the inner title's language.
 */

type Rule = [RegExp, (...m: string[]) => string];

const EXACT: Record<string, string> = {
  'Deine Zeiten wurden freigegeben': 'Your timesheet was approved',
  'Deine Zeiten wurden abgelehnt': 'Your timesheet was rejected',
  'Dein Timer wurde automatisch gestoppt': 'Your timer was stopped automatically',
  'Shorts fertig': 'Shorts ready',
  'Test-Benachrichtigung': 'Test notification',
  'So sehen Benachrichtigungen auf diesem Gerät aus.': 'This is how notifications look on this device.',
  'Neu zugewiesen': 'Newly assigned',
  'Benachrichtigung': 'Notification',
  'Ein Fehler, der bei dir aufgetreten ist, wurde behoben.': 'An error you encountered has been fixed.',
  'Jetzt ansehen': 'View now',
};

const RULES: Rule[] = [
  // PM overdue / due / assigned / status / comment / mention
  [/^Überfällig: ([\s\S]+)$/, (_, t) => `Overdue: ${t}`],
  [/^Fällig war (\d{2}\.\d{2}\.\d{4})$/, (_, d) => `Was due ${d}`],
  [/^Heute fällig: ([\s\S]+)$/, (_, t) => `Due today: ${t}`],
  [/^(\d+) Aufgaben heute fällig(.*)$/, (_, n, rest) => `${n} tasks due today${rest}`],
  [/^Neue Aufgabe für dich: ([\s\S]+)$/, (_, t) => `New task for you: ${t}`],
  [/^Neue Aufgabe für dich(.*)$/, (_, rest) => `New task for you${rest}`],
  [/^(.+?) hat dir eine Aufgabe zugewiesen · fällig (\d{2}\.\d{2}\.\d{4})$/, (_, actor, d) => `${actor} assigned you a task · due ${d}`],
  [/^(.+?) hat dir eine Aufgabe zugewiesen$/, (_, actor) => `${actor} assigned you a task`],
  [/^(.+?) · fällig (\d{2}\.\d{2})$/, (_, title, d) => `${title} · due ${d}`],
  [/^(.+?) hat dich erwähnt: ([\s\S]+)$/, (_, actor, title) => `${actor} mentioned you: ${title}`],
  [/^(.+?) hat „([\s\S]+?)“ kommentiert$/, (_, actor, title) => `${actor} commented on “${title}”`],
  [/^(.+?) hat „([\s\S]+?)“ erledigt$/, (_, actor, title) => `${actor} completed “${title}”`],
  [/^(.+?) hat „([\s\S]+?)“ auf „([\s\S]*?)“ gesetzt$/, (_, actor, title, status) => `${actor} moved “${title}” to “${status}”`],
  [/^Automation „([\s\S]+?)“: ([\s\S]+)$/, (_, rule, title) => `Automation “${rule}”: ${title}`],

  // Timesheets & timer
  [/^Zeiten zur Freigabe: ([\s\S]+)$/, (_, who) => `Timesheet for approval: ${who}`],
  [/^Woche ab (\d{2}\.\d{2}\.\d{4})(?: – ([\s\S]+))?$/, (_, d, note) => `Week of ${d}${note ? ` – ${note}` : ''}`],
  [/^([\s\S]+?) lief länger als (\d+) Stunden – bitte die Zeit prüfen\.$/, (_, task, h) => `${task === 'Zeiterfassung' ? 'Time tracking' : task} ran for more than ${h} hours – please review the time.`],

  // Budgets
  [/^Budget „([\s\S]+?)“: ([\d,]+) % der Stunden verbraucht$/, (_, proj, pct) => `Budget “${proj}”: ${pct.replace(',', '.')}% of hours used`],
  [/^Budget „([\s\S]+?)“: ([\d,]+) % des Budgets verbraucht$/, (_, proj, pct) => `Budget “${proj}”: ${pct.replace(',', '.')}% of budget used`],
  [/^(.+?) von (.+?) \(Schwelle (\d+) %\)$/, (_, used, total, th) => `${used} of ${total} (${th}% threshold)`],

  // Quotes & portal files
  [/^Genehmigung angefragt: Angebot ([\s\S]+)$/, (_, q) => `Approval requested: Quote ${q}`],
  [/^Angebot ([\s\S]+?) genehmigt$/, (_, q) => `Quote ${q} approved`],
  [/^Angebot ([\s\S]+?) abgelehnt$/, (_, q) => `Quote ${q} rejected`],
  [/^(.+?) hat eine Datei gesendet$/, (_, who) => `${who} sent a file`],

  // Inbox & messages
  [/^Neue E-Mail von ([\s\S]+)$/, (_, who) => `New email from ${who}`],
  [/^Neue SMS von ([\s\S]+)$/, (_, who) => `New SMS from ${who}`],
  [/^Neue Chat-Nachricht von ([\s\S]+)$/, (_, who) => `New chat message from ${who}`],
  [/^Neue Nachricht von ([\s\S]+)$/, (_, who) => `New message from ${who}`],
  [/^(.+?) hat dir eine Konversation zugewiesen$/, (_, who) => `${who} assigned a conversation to you`],
  [/^(.+?) hat dich in einer Notiz erwähnt$/, (_, who) => `${who} mentioned you in a note`],

  // Uptime & bookings & helpdesk & inventory & dunning & wiki
  [/^⚠️ (.+?) ist nicht erreichbar$/, (_, name) => `⚠️ ${name} is unreachable`],
  [/^✅ (.+?) ist wieder online$/, (_, name) => `✅ ${name} is back online`],
  [/^(.+?) – Status keine Antwort(.*)$/, (_, site, ms) => `${site} – No response${ms}`],
  [/^Neuer Termin: ([\s\S]+)$/, (_, cal) => `New appointment: ${cal}`],
  [/^Termin verschoben: ([\s\S]+)$/, (_, cal) => `Appointment rescheduled: ${cal}`],
  [/^Termin abgesagt: ([\s\S]+)$/, (_, cal) => `Appointment canceled: ${cal}`],
  [/^Antwort zu Ticket #(\d+)$/, (_, nr) => `Reply on ticket #${nr}`],
  [/^Neue Info zu Ticket #(\d+)$/, (_, nr) => `New update on ticket #${nr}`],
  [/^SLA läuft bald ab: #(\d+)$/, (_, nr) => `SLA expiring soon: #${nr}`],
  [/^SLA überschritten: #(\d+)$/, (_, nr) => `SLA breached: #${nr}`],
  [/^Mindestbestand unterschritten: ([\s\S]+)$/, (_, name) => `Low stock alert: ${name}`],
  [/^(.+?) wartet auf Freigabe$/, (_, label) => `${label} awaiting approval`],
  [/^Rechnung ([\s\S]+)$/, (_, nr) => `Invoice ${nr}`],
  [/^(.+?) hat dich (?:in )?„([\s\S]+?)“ erwähnt$/, (_, actor, page) => `${actor} mentioned you in “${page}”`],

  // Feedback
  [/^Neuer Kommentar zu deinem Wunsch „([\s\S]+?)“$/, (_, title) => `New comment on your request “${title}”`],
  [/^Antwort zu deinem Wunsch „([\s\S]+?)“$/, (_, title) => `Reply to your request “${title}”`],
  [/^Antwort auf deine Meldung #(\d+)$/, (_, nr) => `Reply to your report #${nr}`],
  [/^Wunsch umgesetzt: „([\s\S]+?)“( \(Version .+\))?$/, (_, title, v = '') => `Request shipped: “${title}”${v}`],
  [/^Wunsch „([\s\S]+?)“: ([\s\S]+)$/, (_, title, st) => `Request “${title}”: ${st}`],
  [/^Meldung #(\d+): Behoben in Version (.+)$/, (_, nr, v) => `Report #${nr}: Fixed in version ${v}`],
  [/^Meldung #(\d+): ([\s\S]+)$/, (_, nr, st) => `Report #${nr}: ${st}`],
  [/^Begründung: ([\s\S]+)$/, (_, reason) => `Reason: ${reason}`],
  [/^(.+?) #(\d+) wurde mit #(\d+) zusammengeführt$/, (_, what, a, b) => `${what} #${a} was merged into #${b}`],
  [/^Weiter geht es bei „([\s\S]+?)“ – du wirst dort informiert\.$/, (_, title) => `Updates continue on “${title}” – you will be notified there.`],
  [/^Neue (?:Frage|Fehlermeldung) #(\d+) von ([\s\S]+)$/, (_, nr, who) => `New report #${nr} from ${who}`],
];

export function translateNotificationText(text: string): string {
  if (!text) return text;
  const exact = EXACT[text];
  if (exact !== undefined) return exact;
  for (const [re, fn] of RULES) {
    const m = re.exec(text);
    if (m) return fn(...m);
  }
  return text;
}
