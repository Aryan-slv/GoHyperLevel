/**
 * The activity history is stored in German (`activities.summary`, written by logActivity). Requests from the web app in English
 * (header x-pghl-lang: en) get it in English on the way out; nothing stored changes. `{v0}` … are the inserted values: names
 * and other words people typed stay as written.
 */
import type { Ctx } from '../core/http.js';
import { makeTranslator } from './translate.js';

const EN: Record<string, string> = {
  // inserted words
  'aktiv': 'active', 'wartet auf Freigabe': 'waiting for approval', 'KI-Agent': 'AI agent', 'KI': 'AI', 'jährlich': 'yearly', 'monatlich': 'monthly',
  ' (mit Aufzeichnung)': ' (recorded)', ' (Test)': ' (test)', ' (außerhalb der Geschäftszeiten)': ' (outside business hours)', 'Eingehender': 'Incoming', 'Ausgehender': 'Outgoing',
  'weitergeleitet': 'transferred', 'mit Ansage übergeben': 'handed over with announcement', 'fortgesetzt': 'resumed', 'entzogen': 'revoked', 'pausiert': 'paused', 'beendet': 'ended', 'ausgefallen': 'defaulted',
  'bestanden': 'passed', 'nicht bestanden': 'failed', 'bitte überarbeiten': 'please revise', 'erhalten': 'received', 'wieder freigeschaltet': 'unlocked again', 'gesendet': 'sent', 'freigegeben': 'released', 'geschlossen': 'closed', 'gelöst': 'resolved',
  'widerrufen': 'revoked', 'gesperrt': 'blocked', 'an': 'on', 'aus': 'off', 'Chat-Antwort': 'Chat reply', 'E-Mail': 'Email', 'Rechnung': 'Invoice', 'Gutschrift': 'Credit note', 'Stornorechnung': 'Cancellation invoice', 'Anzahlung': 'Deposit',
  'Beitrag': 'Post', 'Kommentar': 'Comment', 'Instant-Formular': 'instant form', 'Anzeige': 'ad', 'Instant-Formular „{v0}“': 'instant form “{v0}”', 'Anzeige „{v0}“': 'ad “{v0}”', 'Formular: {v0}': 'Form: {v0}', 'Buchung: {v0}': 'Booking: {v0}', 'manuell': 'manual', 'Manuell': 'Manual', 'CSV-Import': 'CSV import', 'Import': 'Import', 'Anruf': 'Call',
  // duplicate reasons (services/contact-dedupe.ts)
  'Gleiche E-Mail-Adresse': 'Same email address', 'Gleiche Telefonnummer': 'Same phone number', 'Gleicher Name und gleiche Firma': 'Same name and company', 'Sehr ähnlicher Name bei derselben Firma': 'Very similar name at the same company',

  // contacts, tags, deals
  'Kontakt angelegt ({v0})': 'Contact created ({v0})',
  'Gleiche Telefonnummer wie ein bestehender Kontakt mit anderer E-Mail-Adresse – nicht zusammengeführt (öffentliche Eingabe). Ist es dieselbe Person, in den Dubletten zusammenführen.': 'Same phone number as an existing contact with a different email address – not merged (public input). If it is the same person, merge them under Duplicates.',
  'Abweichende {v0} aus „{v1}“ nicht übernommen (unbestätigt): {v2}': 'Different {v0} from “{v1}” not applied (unconfirmed): {v2}',
  'Tag „{v0}“ hinzugefügt': 'Tag “{v0}” added', 'Tag „{v0}“ entfernt': 'Tag “{v0}” removed', '„{v0}“ zusammengeführt': '“{v0}” merged', 'Zugewiesen an {v0}': 'Assigned to {v0}', 'Notiz hinzugefügt': 'Note added',
  'Formular „{v0}“ ausgefüllt': 'Form “{v0}” submitted', 'Formular-Bestellung bezahlt: {v0}': 'Form order paid: {v0}', 'E-Mails importiert': 'Emails imported', 'Workflow „{v0}“ gestartet': 'Workflow “{v0}” started', 'Trigger-Link „{v0}“ geklickt': 'Trigger link “{v0}” clicked',
  'Opportunity „{v0}“ in {v1} / {v2}': 'Opportunity “{v0}” in {v1} / {v2}', '„{v0}“: Hauptkontakt': '“{v0}”: primary contact', '„{v0}“ → {v1}': '“{v0}” → {v1}', '„{v0}“ ist jetzt {v1} (Grund: {v2})': '“{v0}” is now {v1} (reason: {v2})', '„{v0}“ ist jetzt {v1}': '“{v0}” is now {v1}',
  '„{v0}“: {v1} Position, Wert {v2} (netto)': '“{v0}”: {v1} line item, value {v2} (net)', '„{v0}“: {v1} Positionen, Wert {v2} (netto)': '“{v0}”: {v1} line items, value {v2} (net)', '„{v0}“: Positionen entfernt': '“{v0}”: line items removed',
  'Lead aus Google-Lead-Formular{v0}': 'Lead from Google lead form{v0}', 'Lead aus {v0}': 'Lead from {v0}', 'GitHub-Issue für Codex angelegt: {v0}#{v1} {v2}': 'GitHub issue for Codex created: {v0}#{v1} {v2}',

  // do not disturb, consent, blocking
  'Über die Einstellungsseite von allem abgemeldet': 'Unsubscribed from everything through the preference page', 'Vom E-Mail-Versand abgemeldet': 'Unsubscribed from email', '„Nicht stören“ nach Hard Bounce': '“Do not disturb” after a hard bounce', '„Nicht stören“: {v0}': '“Do not disturb”: {v0}',
  'Nicht stören {v0}: {v1}': 'Do not disturb {v0}: {v1}', '{v0} als Spam gemeldet – „Nicht stören“ an': '{v0} reported as spam – “Do not disturb” on', 'Beim {v0}-Anbieter abgemeldet – „Nicht stören“ an': 'Unsubscribed at the {v0} provider – “Do not disturb” on',
  'Als {v0} markiert und blockiert': 'Marked as {v0} and blocked', 'Blockierung aufgehoben': 'Block removed', 'Nicht stören aufgehoben (neue Einwilligung der Person)': 'Do not disturb removed (new consent from the person)', 'Sperre aufgehoben (ohne Nachweis, Status „unbekannt“)': 'Block removed (no proof, status “unknown”)',
  'Einwilligung angefragt (Double-Opt-in): {v0} · {v1} – {v2}': 'Consent requested (double opt-in): {v0} · {v1} – {v2}', 'Einwilligung erteilt: {v0} · {v1} – {v2}': 'Consent given: {v0} · {v1} – {v2}', 'Einwilligung widerrufen: {v0} · {v1} – {v2}': 'Consent withdrawn: {v0} · {v1} – {v2}',
  'Einwilligung bestätigt (Double-Opt-in): {v0} · {v1}': 'Consent confirmed (double opt-in): {v0} · {v1}', 'Erinnerung an die Bestätigung gesendet ({v0} · {v1})': 'Confirmation reminder sent ({v0} · {v1})', 'Bestätigung abgelaufen ({v0} · {v1}) – keine Werbung ohne neue Einwilligung': 'Confirmation expired ({v0} · {v1}) – no marketing without new consent',
  'Einwilligung aus {v0} übernommen: {v1}': 'Consent taken over from {v0}: {v1}', 'alle Kanäle': 'all channels',

  // messages
  'Chat-Nachricht': 'Chat message', '{v0}-Nachricht empfangen': '{v0} message received', '{v0}-Nachricht nicht zugestellt{v1}': '{v0} message not delivered{v1}', '{v0}-Nachricht gesendet{v1}': '{v0} message sent{v1}', '{v0} nicht zugestellt{v1}': '{v0} not delivered{v1}',
  'E-Mail gesendet': 'Email sent', 'E-Mail gesendet: {v0}': 'Email sent: {v0}', 'SMS gesendet': 'SMS sent', 'Chat-Antwort gesendet': 'Chat reply sent', 'E-Mail empfangen': 'Email received', 'SMS empfangen': 'SMS received',
  'E-Mail geöffnet': 'Email opened', 'Link geklickt: {v0}': 'Link clicked: {v0}', 'E-Mail über Postfach gesendet: {v0}': 'Email sent through mailbox: {v0}', '{v0}-Kommentar „{v1}“ traf {v2}': '{v0} comment “{v1}” matched {v2}', 'Kontakt hat den Telegram-Bot blockiert': 'Contact blocked the Telegram bot', 'Öffentlich auf {v0} geantwortet': 'Replied publicly on {v0}',
  'In Sequenz „{v0}“ aufgenommen': 'Enrolled in sequence “{v0}”', 'Sequenz „{v0}“: Aufgabe „{v1}“': 'Sequence “{v0}”: task “{v1}”', 'Sequenz „{v0}“: {v1}': 'Sequence “{v0}”: {v1}',

  // calls and AI
  'Anruf aus dem Browser von {v0}{v1}': 'Call from the browser by {v0}{v1}', 'Anruf im Browser angenommen von {v0}': 'Call answered in the browser by {v0}', 'Anruf gehalten': 'Call put on hold', 'Anruf gestartet von {v0}': 'Call started by {v0}', 'Anruf gestartet': 'Call started', 'Anruf gestartet{v0}': 'Call started{v0}',
  'Notiz zum Anruf: {v0}': 'Call note: {v0}', 'Anruf {v0} an {v1}': 'Call {v0} to {v1}', 'Verpasster Anruf{v0}': 'Missed call{v0}', 'Verpasster Anruf': 'Missed call', '{v0} Anruf ({v1})': '{v0} call ({v1})', 'Voicemail erhalten ({v0})': 'Voicemail received ({v0})', 'Voicemail transkribiert: {v0}': 'Voicemail transcribed: {v0}', 'Nachricht auf der Mailbox hinterlassen („{v0}“)': 'Message left on voicemail (“{v0}”)',
  'KI-Telefonagent ruft an – Kontakt hat abgenommen': 'AI phone agent is calling – contact answered', 'KI-Telefonagent hat den Anruf angenommen': 'AI phone agent took the call', 'KI-Anruf: {v0} – {v1}': 'AI call: {v0} – {v1}', 'KI-Anruf nicht gestartet: {v0}': 'AI call not started: {v0}', 'KI-Anruf gestartet ({v0}) von {v1}': 'AI call started ({v0}) by {v1}', 'KI-Anruf ({v0}): {v1}': 'AI call ({v0}): {v1}',
  'Gesprächsauswertung: {v0} – {v1}': 'Call analysis: {v0} – {v1}', 'Power-Dialer: {v0}': 'Power dialer: {v0}',
  'KI-Assistent hat an das Team übergeben: {v0}': 'AI assistant handed over to the team: {v0}', 'KI-Assistent hat Kontaktdaten ergänzt: {v0}': 'AI assistant added contact details: {v0}', 'KI-Assistent hat Kaufinteresse erkannt: {v0}': 'AI assistant detected buying interest: {v0}', 'KI-Assistent hat im Website-Chat einen Termin gebucht: {v0}': 'AI assistant booked an appointment in the website chat: {v0}', '{v0} hat einen Termin gebucht: {v1}': '{v0} booked an appointment: {v1}',

  // appointments
  'Termin über die Termin-Auswahl im Website-Chat gebucht: {v0}': 'Appointment booked through the picker in the website chat: {v0}', 'Termin gebucht: {v0}': 'Appointment booked: {v0}', 'Termin: {v0}': 'Appointment: {v0}', 'Termin verschoben': 'Appointment moved', 'Termin verschoben: {v0}': 'Appointment moved: {v0}', 'Termin verschoben auf {v0}': 'Appointment moved to {v0}',
  'Termin in {v0} gelöscht – abgesagt': 'Appointment in {v0} deleted – cancelled', 'Termin in {v0} verschoben: {v1}': 'Appointment in {v0} moved: {v1}', 'Termin vom Kontakt abgesagt': 'Appointment cancelled by the contact', 'Buchung vom Kontakt abgesagt': 'Booking cancelled by the contact', 'Termin abgesagt': 'Appointment cancelled', 'Termin abgesagt: {v0}': 'Appointment cancelled: {v0}',
  'Terminserie gebucht: {v0}, ab {v1}': 'Appointment series booked: {v0}, from {v1}', 'Terminserie geändert: {v0} um {v1}': 'Appointment series changed: {v0} at {v1}', 'Terminserie abgesagt ({v0} Termine){v1}': 'Appointment series cancelled ({v0} appointments){v1}',

  // quotes, invoices, payments
  'Angebot „{v0}“ für „{v1}“ angelegt': 'Quote “{v0}” created for “{v1}”', 'Angebot „{v0}“: Version {v1} angelegt': 'Quote “{v0}”: version {v1} created', 'Angebot {v0} „{v1}“ {v2} ({v3})': 'Quote {v0} “{v1}” {v2} ({v3})', 'Angebot {v0} geöffnet': 'Quote {v0} opened', 'Angebot {v0} zurückgezogen': 'Quote {v0} withdrawn', 'Angebot {v0} abgelehnt{v1}': 'Quote {v0} declined{v1}',
  'Angebot {v0} angenommen und unterschrieben ({v1})': 'Quote {v0} accepted and signed ({v1})', 'Angebot {v0} angenommen': 'Quote {v0} accepted', 'Angebot {v0} ist abgelaufen': 'Quote {v0} has expired', '{v0} zu Angebot {v1} bezahlt': '{v0} for quote {v1} paid',
  'Rechnung {v0} bezahlt ({v1}){v2}': 'Invoice {v0} paid ({v1}){v2}', 'Rechnung {v0} vollständig gutgeschrieben – geschlossen': 'Invoice {v0} fully credited – closed', '{v0} {v1} festgeschrieben ({v2})': '{v0} {v1} finalised ({v2})', 'Rechnung {v0} storniert (Stornorechnung {v1})': 'Invoice {v0} cancelled (cancellation invoice {v1})', 'Teilzahlung auf Rechnung {v0}': 'Part payment on invoice {v0}', 'Zahlung für Rechnung {v0} fehlgeschlagen (Stripe)': 'Payment for invoice {v0} failed (Stripe)',
  '{v0} zu Rechnung {v1} gesendet (Forderung {v2}, fällig bis {v3})': '{v0} for invoice {v1} sent (claim {v2}, due by {v3})', 'Zahlung für „{v0}“ fehlgeschlagen ({v1}) – Mahnwesen gestartet': 'Payment for “{v0}” failed ({v1}) – dunning started', 'Zugang pausiert (Zahlung für „{v0}“ fehlgeschlagen){v1}': 'Access paused (payment for “{v0}” failed){v1}', 'Zahlung für „{v0}“ ist eingegangen{v1}': 'Payment for “{v0}” received{v1}',
  'Ratenzahlung abgeschlossen: {v0} ({v1})': 'Instalment plan completed: {v0} ({v1})', 'Ratenzahlung {v0}: {v1}/{v2} Raten bezahlt, {v3} offen': 'Instalment plan {v0}: {v1}/{v2} instalments paid, {v3} open', 'Zugang {v0} ({v1}){v2}': 'Access {v0} ({v1}){v2}', 'Zahlungsmethode über die Abo-Verwaltung aktualisiert': 'Payment method updated through subscription management',
  'Stripe-Abo beendet': 'Stripe subscription ended', 'Stripe-Erstattung über {v0}': 'Stripe refund of {v0}', 'Abo-Zahlung fehlgeschlagen ({v0})': 'Subscription payment failed ({v0})',
  'SEPA-Mandat {v0} erfasst ({v1}, {v2})': 'SEPA mandate {v0} recorded ({v1}, {v2})', 'Online-SEPA-Mandat {v0} angefordert': 'Online SEPA mandate {v0} requested', 'SEPA-Mandat {v0} online erteilt ({v1})': 'SEPA mandate {v0} granted online ({v1})', 'SEPA-Mandat {v0} {v1}': 'SEPA mandate {v0} {v1}', 'SEPA-Lastschrift über {v0} eingereicht ({v1}, fällig {v2})': 'SEPA direct debit of {v0} submitted ({v1}, due {v2})', '{v0} – Rechnung {v1} ist wieder offen': '{v0} – invoice {v1} is open again',

  // shop, coupons, loyalty, events
  'Gekauft (Order-Bump): {v0} ({v1})': 'Bought (order bump): {v0} ({v1})', 'Gekauft: {v0} ({v1}) über {v2}': 'Bought: {v0} ({v1}) through {v2}', 'Bei der Bestellung bestätigt: {v0}': 'Confirmed with the order: {v0}', 'Checkout abgebrochen: {v0}': 'Checkout abandoned: {v0}', 'Warenkorb im Online-Shop abgebrochen{v0}': 'Cart abandoned in the online shop{v0}',
  'Bestellung {v0} versendet{v1}': 'Order {v0} shipped{v1}', 'Bestellung {v0}: {v1} erstattet': 'Order {v0}: {v1} refunded', 'Bestellung {v0} bezahlt ({v1}, {v2})': 'Order {v0} paid ({v1}, {v2})', 'Einmal-Rabattcode {v0} für „{v1}“ erstellt': 'One-time discount code {v0} created for “{v1}”', 'Gutschein {v0} an {v1} geschickt': 'Gift card {v0} sent to {v1}', 'Gutschein {v0} über {v1}': 'Gift card {v0} of {v1}', '{v0}{v1} Treuepunkte – {v2}': '{v0}{v1} loyalty points – {v2}', '{v0} Ticket(s) für „{v1}“{v2}': '{v0} ticket(s) for “{v1}”{v2}',

  // contracts, tickets, surveys, reviews, affiliates
  'Vertrag „{v0}“ zum Unterschreiben gesendet{v1}': 'Contract “{v0}” sent for signing{v1}', 'Vertrag „{v0}“ an {v1} Unterzeichner gesendet': 'Contract “{v0}” sent to {v1} signers', 'Vertrag „{v0}“ geöffnet von {v1}': 'Contract “{v0}” opened by {v1}', 'Vertrag „{v0}“: {v1} hat unterschrieben': 'Contract “{v0}”: {v1} signed', 'Vertrag „{v0}“ abgelehnt von {v1}': 'Contract “{v0}” declined by {v1}',
  'Vertrag „{v0}“ von allen unterschrieben': 'Contract “{v0}” signed by everyone', 'Vertrag „{v0}“ unterschrieben': 'Contract “{v0}” signed', 'Vertrag „{v0}“ gesendet': 'Contract “{v0}” sent', 'Vertrag „{v0}“ geöffnet': 'Contract “{v0}” opened', 'Vertrag „{v0}“ abgelehnt': 'Contract “{v0}” declined',
  'Ticket #{v0} „{v1}“ angelegt': 'Ticket #{v0} “{v1}” created', 'Ticket #{v0} {v1}': 'Ticket #{v0} {v1}', 'Zufriedenheit zu Ticket #{v0}: {v1}/5': 'Satisfaction for ticket #{v0}: {v1}/5', 'NPS „{v0}“: {v1}/10': 'NPS “{v0}”: {v1}/10',
  'Google-Bewertung: {v0}': 'Google review: {v0}', 'Bewertung: {v0}': 'Review: {v0}', '{v0}-Bewertung: {v1}': '{v0} review: {v1}',
  'Affiliate im Programm „{v0}“ (Code {v1}, {v2})': 'Affiliate in program “{v0}” (code {v1}, {v2})', 'Eigenempfehlung von Affiliate {v0} nicht gezählt': 'Self-referral by affiliate {v0} not counted', 'Geworben von Affiliate {v0} ({v1})': 'Referred by affiliate {v0} ({v1})', 'Provision {v0} für {v1}': 'Commission {v0} for {v1}', 'Affiliate freigeschaltet': 'Affiliate approved',

  // portal, courses, community, webinars
  'Datei im Kundenportal freigegeben': 'File shared in the client portal', 'Datei im Kundenportal geöffnet: {v0}': 'File opened in the client portal: {v0}', 'Datei im Kundenportal hochgeladen: {v0}': 'File uploaded in the client portal: {v0}', 'Login-Link für den Mitgliederbereich gesendet': 'Login link for the member area sent', 'Im Mitgliederbereich angemeldet': 'Signed in to the member area',
  'Kommentar in „{v0}“ ({v1})': 'Comment in “{v0}” ({v1})', 'Kurs „{v0}“ mit {v1} Sternen bewertet': 'Course “{v0}” rated with {v1} stars', 'Lernpfad „{v0}“ freigeschaltet ({v1})': 'Learning path “{v0}” unlocked ({v1})', 'Lernpfad „{v0}“ abgeschlossen': 'Learning path “{v0}” completed', 'Kurs „{v0}“ begonnen': 'Course “{v0}” started', 'Kurs „{v0}“ abgeschlossen': 'Course “{v0}” completed', 'Lektion „{v0}“ abgeschlossen ({v1}, {v2} %)': 'Lesson “{v0}” completed ({v1}, {v2} %)',
  'Kurszugang „{v0}“ {v1} ({v2})': 'Course access “{v0}” {v1} ({v2})', 'Kurszugang „{v0}“ entzogen{v1}': 'Course access “{v0}” revoked{v1}', 'Aufgabe „{v0}“ abgegeben ({v1}, Abgabe {v2})': 'Assignment “{v0}” submitted ({v1}, attempt {v2})', 'Aufgabe „{v0}“: {v1}': 'Assignment “{v0}”: {v1}', 'Zertifikat {v0} für „{v1}“ ausgestellt': 'Certificate {v0} issued for “{v1}”', 'Zertifikat {v0} widerrufen': 'Certificate {v0} revoked',
  'Quiz „{v0}“ bestanden ({v1} %, Versuch {v2})': 'Quiz “{v0}” passed ({v1} %, attempt {v2})', 'Quiz „{v0}“ nicht bestanden ({v1} %, Versuch {v2})': 'Quiz “{v0}” failed ({v1} %, attempt {v2})', 'Quiz „{v0}“ abgegeben – wartet auf Prüfung': 'Quiz “{v0}” submitted – waiting for grading',
  'Wegen einer gemeldeten Nachricht gesperrt': 'Blocked because of a reported message', 'Community-Gruppe „{v0}“ beigetreten': 'Joined community group “{v0}”', 'Community „{v0}“: {v1} erreicht': 'Community “{v0}”: reached {v1}', 'Community-Beitrag „{v0}“ in „{v1}“': 'Community post “{v0}” in “{v1}”', '{v0} in „{v1}“ gemeldet': '{v0} reported in “{v1}”', 'Aus Community-Gruppe „{v0}“ ausgeschlossen{v1}': 'Removed from community group “{v0}”{v1}', 'Sperre in Community-Gruppe „{v0}“ aufgehoben': 'Ban in community group “{v0}” lifted',
  'Challenge „{v0}“ gestartet': 'Challenge “{v0}” started', 'Challenge „{v0}“ geschafft': 'Challenge “{v0}” completed', 'Check-in „{v0}“ ({v1}/{v2})': 'Check-in “{v0}” ({v1}/{v2})', 'Nachricht an {v0} geschrieben': 'Wrote a message to {v0}', 'Nachricht an das Community-Team: {v0}': 'Message to the community team: {v0}', 'Eine Nachricht an das Team gemeldet': 'Reported a message to the team', 'Abzeichen „{v0}“ erhalten ({v1})': 'Badge “{v0}” received ({v1})', 'Willkommen in „{v0}“ ({v1})': 'Welcome to “{v0}” ({v1})',
  'In die Community „{v0}“ übernommen (Import, Mitglied seit {v1})': 'Added to community “{v0}” (import, member since {v1})', 'Beitritt zu „{v0}“ angefragt (Stufe {v1})': 'Asked to join “{v0}” (tier {v1})', 'Live-Call „{v0}“ besucht': 'Attended live call “{v0}”',
  'Für Webinar „{v0}“ angemeldet ({v1})': 'Registered for webinar “{v0}” ({v1})', 'Webinar-Anmeldung „{v0}“ abgesagt ({v1})': 'Webinar registration “{v0}” cancelled ({v1})', 'Frage im Webinar „{v0}“: {v1}': 'Question in webinar “{v0}”: {v1}', 'Umfrage im Webinar „{v0}“: {v1} → {v2}': 'Poll in webinar “{v0}”: {v1} → {v2}',
  'A/B-Test „{v0}“: Variante {v1} ({v2}) – {v3}': 'A/B test “{v0}”: variant {v1} ({v2}) – {v3}', 'Cloud: {v0} – {v1}, {v2}{v3}': 'Cloud: {v0} – {v1}, {v2}{v3}',
};

const translate = makeTranslator(EN, { mixed: true });

/** Field changes (modules/field-history.ts): "Stadt: Berlin → Hamburg · Ann", "Deal „x“ – Stufe: Angebot → Gewonnen · Ann". */
const FIELDS: Record<string, string> = {
  'Stufe': 'Stage', 'Währung': 'Currency', 'Wert': 'Value', 'Status': 'Status', 'Name': 'Name', 'Vorname': 'First name', 'Nachname': 'Last name', 'E-Mail': 'Email', 'Telefon': 'Phone', 'Firma': 'Company', 'Quelle': 'Source',
  'Stadt': 'City', 'Straße': 'Street', 'PLZ': 'ZIP', 'Land': 'Country', 'Zuständig': 'Owner', 'Erwarteter Abschluss': 'Expected close', 'Verlustgrund': 'Lost reason', 'Pipeline': 'Pipeline', 'Tags': 'Tags', 'Titel': 'Title',
};
const WORDS: Record<string, string> = { Gewonnen: 'Won', Verloren: 'Lost', Offen: 'Open' };
const word = (s: string) => WORDS[s] ?? s;

export function activityText(de: string): string {
  const m = /^(Deal „[\s\S]*?“ – )?([^:·]+?)(?:: ([\s\S]*?) → ([\s\S]*?)| (geändert)) · ([^·]*)$/.exec(de);
  const label = m && FIELDS[m[2]!];
  if (!m || !label) return translate(de);
  const deal = m[1] ? `Deal “${m[1].slice(6, -4)}” – ` : '';
  return `${deal}${label}${m[5] ? ' changed' : `: ${word(m[3]!)} → ${word(m[4]!)}`} · ${m[6]}`;
}

/** The activity texts of a list in the language of the request. */
export const localizedActivities = <T extends Record<string, any>>(ctx: Pick<Ctx, 'req'>, rows: T[]): T[] =>
  ctx.req?.headers?.['x-pghl-lang'] === 'en' ? rows.map((r) => ({ ...r, summary: activityText(String(r.summary ?? '')) })) : rows;
