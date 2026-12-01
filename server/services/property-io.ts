import { inflateRawSync } from 'node:zlib';
import type { Db } from '../core/db.js';
import { parseCsv, toCsv } from '../core/csv.js';
import { HttpError, bad } from '../core/http.js';
import { id, now } from '../core/util.js';
import {
  CONTACT_FIELD_TYPES,
  CUSTOM_OBJECT_RE,
  KEY_RE,
  STANDARD_PROPS,
  ValueError,
  cleanPropertyDef,
  keyFromLabel,
  type ObjectInfo,
  type PropertyDef,
  type PropertyType,
} from './objects.js';

/**
 * Import and export of object property schemas (folders/groups + fields):
 * - Structured JSON (single object or all objects, preserving types, options, flags and groups)
 * - Flat CSV schema (export + import)
 * - Column-folder spreadsheets (.xlsx workbooks or CSV where headers = groups and rows = fields)
 *
 * Keeps zero external npm dependencies by decoding XLSX ZIP/XML directly via node:zlib.
 */

export const RESERVED_PROPERTY_KEYS = new Set(['id', 'created_at', 'updated_at', 'owner_id', 'display', 'object', 'type', 'properties']);

const DIVIDER_RE = /^\s*(?:[-_=*]{3,}.*[-_=*]{3,}|[-_=*]{5,})\s*$/;

export const isDividerLabel = (label: string): boolean => DIVIDER_RE.test(label);

export interface ExportedGroup {
  key: string;
  label: string;
  position: number;
}

export interface ExportedProperty {
  key: string;
  label: string;
  type: PropertyType;
  options: string[];
  group_key: string;
  description: string;
  required: boolean;
  unique: boolean;
  position: number;
}

export interface ObjectSchemaBundle {
  groups: ExportedGroup[];
  properties: ExportedProperty[];
}

export interface PropertyExportPayload {
  format: 'hyperlevel-properties';
  version: 1;
  exported_at: string;
  objects: Record<string, ObjectSchemaBundle>;
}

export interface XlsxColumn {
  header: string;
  items: string[];
}

export interface XlsxSheet {
  name: string;
  columns: XlsxColumn[];
}

export interface ImportGroupInput {
  key?: string;
  label: string;
  position?: number;
}

export interface ImportPropertyInput {
  key?: string;
  label: string;
  type?: string;
  options?: unknown;
  group_key?: string;
  group_label?: string;
  description?: string;
  required?: boolean;
  unique?: boolean;
  position?: number;
  generatedKey?: boolean;
}

export interface ImportObjectBundle {
  groups: ImportGroupInput[];
  properties: ImportPropertyInput[];
}

export interface ImportSummary {
  objects: string[];
  created_groups: number;
  updated_groups: number;
  created_properties: number;
  updated_properties: number;
  skipped_existing: number;
  skipped_standard: number;
  skipped_dividers: number;
  errors: { object: string; label: string; error: string }[];
}

// --- minimal zero-dep ZIP + XLSX reader ----------------------------------------------------

function decodeXmlEntities(s: string): string {
  return s.replace(/&(#x?[0-9a-fA-F]+|amp|lt|gt|quot|apos);/g, (_, ent: string) => {
    switch (ent) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default: {
        const code = ent.startsWith('#x') || ent.startsWith('#X') ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : `&${ent};`;
      }
    }
  });
}

function parseAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const m of raw.matchAll(/([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"/g)) attrs[m[1]] = decodeXmlEntities(m[2]);
  return attrs;
}

/** Reads ZIP entries from a Buffer (store=0 or deflate=8 via Central Directory). */
export function parseZipEntries(buf: Buffer): Map<string, Buffer> {
  if (buf.length < 22) throw bad('Ungültige XLSX-Datei (zu klein)');
  let eocd = -1;
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw bad('Ungültige XLSX-Datei (kein ZIP-Archiv)');
  const totalEntries = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset >= buf.length) throw bad('Ungültige XLSX-Datei (defektes Inhaltsverzeichnis)');

  const out = new Map<string, Buffer>();
  let pos = cdOffset;
  for (let n = 0; n < totalEntries; n++) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) throw bad('Ungültige XLSX-Datei (defekter ZIP-Eintrag)');
    const method = buf.readUInt16LE(pos + 10);
    const compressedSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;

    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) continue;
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compressedSize > buf.length) throw bad('Ungültige XLSX-Datei (abgeschnittene Daten)');
    const raw = buf.subarray(dataStart, dataStart + compressedSize);
    if (method === 0) out.set(name, raw);
    else if (method === 8) out.set(name, inflateRawSync(raw));
    else throw bad(`Nicht unterstützte XLSX-Kompression (Methode ${method})`);
  }
  return out;
}

function colIndexFromRef(ref: string): number {
  let col = 0;
  for (const ch of ref) {
    const code = ch.charCodeAt(0);
    if (code >= 65 && code <= 90) col = col * 26 + (code - 64);
    else if (code >= 97 && code <= 122) col = col * 26 + (code - 96);
    else break;
  }
  return Math.max(0, col - 1);
}

function extractTextNodes(xml: string): string {
  const parts: string[] = [];
  for (const m of xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) parts.push(decodeXmlEntities(m[1]));
  return parts.join('');
}

/** Parses sheets from an XLSX file into column headers (folders) and column values (fields). */
export function parseXlsxSheets(buf: Buffer): XlsxSheet[] {
  const entries = parseZipEntries(buf);
  const workbookXml = entries.get('xl/workbook.xml')?.toString('utf8');
  if (!workbookXml) throw bad('Ungültige XLSX-Datei (workbook.xml fehlt)');

  const rels = new Map<string, string>();
  const relsXml = entries.get('xl/_rels/workbook.xml.rels')?.toString('utf8');
  if (relsXml) {
    for (const m of relsXml.matchAll(/<Relationship\s+([^>]*?)\/>/g)) {
      const a = parseAttrs(m[1]);
      if (a.Id && a.Target) {
        const target = a.Target.replace(/^\/+/, '');
        rels.set(a.Id, target.startsWith('xl/') ? target : `xl/${target}`);
      }
    }
  }

  const sharedStrings: string[] = [];
  const ssXml = entries.get('xl/sharedStrings.xml')?.toString('utf8');
  if (ssXml) {
    for (const m of ssXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) sharedStrings.push(extractTextNodes(m[1]));
  }

  const sheetsMeta: { name: string; path: string }[] = [];
  let sheetSeq = 1;
  for (const m of workbookXml.matchAll(/<sheet\s+([^>]*?)\/?\s*>/g)) {
    const a = parseAttrs(m[1]);
    const rid = a['r:id'];
    const path = (rid && rels.get(rid)) || `xl/worksheets/sheet${sheetSeq}.xml`;
    sheetsMeta.push({ name: a.name || `Sheet${sheetSeq}`, path });
    sheetSeq++;
  }
  if (!sheetsMeta.length) throw bad('XLSX-Datei enthält keine Tabellenblätter');

  const out: XlsxSheet[] = [];
  for (const meta of sheetsMeta) {
    const xml = entries.get(meta.path)?.toString('utf8');
    if (!xml) continue;
    const rows: Map<number, string>[] = [];
    for (const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = new Map<number, string>();
      let nextCol = 0;
      for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const a = parseAttrs(cm[1]);
        const inner = cm[2] ?? '';
        const col = a.r ? colIndexFromRef(a.r) : nextCol;
        nextCol = col + 1;
        let val = '';
        if (a.t === 's') {
          const vm = inner.match(/<v[^>]*>([\s\S]*?)<\/v>/);
          const idx = vm ? Number(vm[1]) : NaN;
          val = Number.isInteger(idx) && sharedStrings[idx] !== undefined ? sharedStrings[idx] : '';
        } else if (a.t === 'inlineStr') {
          val = extractTextNodes(inner);
        } else {
          const vm = inner.match(/<v[^>]*>([\s\S]*?)<\/v>/);
          val = vm ? decodeXmlEntities(vm[1]) : '';
        }
        const trimmed = val.trim();
        if (trimmed) cells.set(col, trimmed);
      }
      if (cells.size) rows.push(cells);
    }
    if (!rows.length) continue;
    const headerRow = rows[0];
    const columns: XlsxColumn[] = [];
    for (const [colIdx, header] of [...headerRow.entries()].sort((a, b) => a[0] - b[0])) {
      const items: string[] = [];
      for (let r = 1; r < rows.length; r++) {
        const cell = rows[r].get(colIdx);
        if (cell) items.push(cell);
      }
      columns.push({ header, items });
    }
    out.push({ name: meta.name, columns });
  }
  return out;
}

// --- sheet / CSV / JSON mapping -------------------------------------------------------------

const SHEET_OBJECT_ALIASES: Record<string, string> = {
  contact: 'contact',
  contacts: 'contact',
  kontakt: 'contact',
  kontakte: 'contact',
  opportunity: 'opportunity',
  opportunities: 'opportunity',
  deal: 'opportunity',
  deals: 'opportunity',
  company: 'company',
  companies: 'company',
  firma: 'company',
  firmen: 'company',
};

export function resolveImportObjectKey(name: string, fallback?: string): string | undefined {
  const norm = name.trim().toLowerCase();
  if (SHEET_OBJECT_ALIASES[norm]) return SHEET_OBJECT_ALIASES[norm];
  if (CUSTOM_OBJECT_RE.test(norm)) return norm;
  return fallback;
}

function bundleFromColumns(columns: XlsxColumn[]): ImportObjectBundle {
  const groups: ImportGroupInput[] = [];
  const properties: ImportPropertyInput[] = [];
  const seenGroupKeys = new Set<string>();
  let propPos = 1;

  columns.forEach((col, gi) => {
    const header = col.header.trim().slice(0, 80);
    if (!header) return;
    let gKey = keyFromLabel(header).slice(0, 60);
    while (seenGroupKeys.has(gKey)) gKey = `${gKey.slice(0, 56)}_${gi + 1}`;
    seenGroupKeys.add(gKey);
    groups.push({ key: gKey, label: header, position: gi + 1 });

    for (const rawItem of col.items) {
      const label = rawItem.trim();
      if (!label) continue;
      properties.push({
        label,
        type: 'text',
        group_key: gKey,
        position: propPos++,
        generatedKey: true,
      });
    }
  });

  return { groups, properties };
}

function parseBool(v: unknown): boolean {
  if (typeof v === 'boolean') return v;
  const s = String(v ?? '').trim().toLowerCase();
  return ['1', 'true', 'ja', 'yes', 'y', 'wahr'].includes(s);
}

function parseOptions(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  const s = String(v ?? '').trim();
  if (!s) return [];
  if (s.startsWith('[')) {
    try {
      const arr = JSON.parse(s);
      if (Array.isArray(arr)) return arr.map((x) => String(x).trim()).filter(Boolean);
    } catch {
      /* fall through to delimiter split */
    }
  }
  const sep = s.includes('|') ? '|' : s.includes('\n') ? '\n' : ',';
  return s.split(sep).map((x) => x.trim()).filter(Boolean);
}

/** Parses flat schema CSV OR column-folder matrix CSV into per-object bundles. */
export function parsePropertiesCsv(csvText: string, defaultObject = 'contact'): Record<string, ImportObjectBundle> {
  const rows = parseCsv(csvText);
  if (!rows.length) throw bad('CSV ist leer');
  const headers = rows[0].map((h) => h.trim());
  const norm = headers.map((h) => h.toLowerCase().replace(/[\s-]+/g, '_'));
  const hasLabel = norm.some((h) => ['label', 'bezeichnung', 'name', 'field', 'feld'].includes(h));
  const hasSchemaCols = norm.some((h) => ['key', 'internal_name', 'type', 'typ', 'object', 'object_key', 'group_key', 'group_label', 'group', 'gruppe'].includes(h));

  if (hasLabel && hasSchemaCols && rows.length >= 2) {
    const idx = (names: string[]) => norm.findIndex((h) => names.includes(h));
    const cObj = idx(['object', 'object_key', 'objekt']);
    const cGroupKey = idx(['group_key', 'gruppe_key', 'folder_key']);
    const cGroupLabel = idx(['group_label', 'group', 'gruppe', 'folder', 'ordner']);
    const cKey = idx(['key', 'internal_name', 'interner_name']);
    const cLabel = idx(['label', 'bezeichnung', 'name', 'field', 'feld']);
    const cType = idx(['type', 'typ']);
    const cOpts = idx(['options', 'optionen']);
    const cDesc = idx(['description', 'beschreibung']);
    const cReq = idx(['required', 'pflicht', 'pflichtfeld']);
    const cUniq = idx(['unique', 'eindeutig']);
    const cPos = idx(['position', 'pos']);

    const out: Record<string, ImportObjectBundle> = {};
    const groupPosByObj = new Map<string, number>();
    const groupKeysByObj = new Map<string, Set<string>>();

    for (let r = 1; r < rows.length; r++) {
      const row = rows[r];
      const label = (row[cLabel] ?? '').trim();
      if (!label) continue;
      const objRaw = cObj >= 0 ? (row[cObj] ?? '').trim() : '';
      const objKey = (objRaw ? resolveImportObjectKey(objRaw, objRaw) : undefined) || defaultObject;
      const bundle = (out[objKey] ??= { groups: [], properties: [] });
      const seenG = groupKeysByObj.get(objKey) ?? new Set<string>();
      groupKeysByObj.set(objKey, seenG);

      const gLabel = cGroupLabel >= 0 ? (row[cGroupLabel] ?? '').trim() : '';
      let gKey = cGroupKey >= 0 ? (row[cGroupKey] ?? '').trim() : '';
      if (!gKey && gLabel) gKey = keyFromLabel(gLabel).slice(0, 60);
      if (gKey && !seenG.has(gKey)) {
        seenG.add(gKey);
        const pos = (groupPosByObj.get(objKey) ?? 0) + 1;
        groupPosByObj.set(objKey, pos);
        bundle.groups.push({ key: gKey, label: (gLabel || gKey).slice(0, 80), position: pos });
      }

      const rawKey = cKey >= 0 ? (row[cKey] ?? '').trim() : '';
      bundle.properties.push({
        ...(rawKey ? { key: rawKey } : { generatedKey: true }),
        label,
        type: cType >= 0 && row[cType]?.trim() ? row[cType].trim().toLowerCase() : 'text',
        options: cOpts >= 0 ? parseOptions(row[cOpts]) : [],
        group_key: gKey,
        description: cDesc >= 0 ? (row[cDesc] ?? '').trim() : '',
        required: cReq >= 0 ? parseBool(row[cReq]) : false,
        unique: cUniq >= 0 ? parseBool(row[cUniq]) : false,
        position: cPos >= 0 && Number.isFinite(Number(row[cPos])) ? Number(row[cPos]) : bundle.properties.length + 1,
      });
    }
    if (!Object.keys(out).length) throw bad('Keine gültigen Eigenschaften in der CSV gefunden');
    return out;
  }

  // Column-folder matrix CSV: row 0 = group headings, rows below = field labels.
  const columns: XlsxColumn[] = headers.map((header, ci) => ({
    header,
    items: rows.slice(1).map((r) => (r[ci] ?? '').trim()).filter(Boolean),
  }));
  return { [defaultObject]: bundleFromColumns(columns) };
}

function normalizeJsonImport(data: any, fallbackObject = 'contact'): Record<string, ImportObjectBundle> {
  if (!data || typeof data !== 'object') throw bad('Ungültiges JSON-Format für Eigenschaften');
  if (data.objects && typeof data.objects === 'object' && !Array.isArray(data.objects)) {
    const out: Record<string, ImportObjectBundle> = {};
    for (const [k, v] of Object.entries<any>(data.objects)) {
      if (!v || typeof v !== 'object') continue;
      const objKey = resolveImportObjectKey(k, k) || fallbackObject;
      out[objKey] = {
        groups: Array.isArray(v.groups) ? v.groups : [],
        properties: Array.isArray(v.properties) ? v.properties : [],
      };
    }
    if (Object.keys(out).length) return out;
  }
  if (Array.isArray(data.properties) || Array.isArray(data.groups)) {
    const objKey = typeof data.object === 'string' && data.object.trim() ? resolveImportObjectKey(data.object, data.object.trim())! : fallbackObject;
    return {
      [objKey]: {
        groups: Array.isArray(data.groups) ? data.groups : [],
        properties: Array.isArray(data.properties) ? data.properties : [],
      },
    };
  }
  throw bad('JSON muss { objects } oder { groups, properties } enthalten');
}

export function parsePropertyImportInput(input: {
  object?: string;
  format?: string;
  data?: unknown;
  content?: string;
  fileBase64?: string;
}): Record<string, ImportObjectBundle> {
  const defaultObject = String(input.object || 'contact').trim() || 'contact';
  const fmt = String(input.format || 'auto').toLowerCase();

  if (input.data && typeof input.data === 'object') return normalizeJsonImport(input.data, defaultObject);

  let buf: Buffer | undefined;
  let textContent = typeof input.content === 'string' ? input.content : '';
  if (input.fileBase64) {
    const rawB64 = String(input.fileBase64).replace(/^data:[^;]+;base64,/, '');
    buf = Buffer.from(rawB64, 'base64');
  }

  const looksLikeZip = buf && buf.length >= 2 && buf[0] === 0x50 && buf[1] === 0x4b;
  if (fmt === 'xlsx' || looksLikeZip) {
    if (!buf) throw bad('XLSX-Datei fehlt (fileBase64)');
    const sheets = parseXlsxSheets(buf);
    const out: Record<string, ImportObjectBundle> = {};
    for (const sheet of sheets) {
      const target = resolveImportObjectKey(sheet.name, sheets.length === 1 ? defaultObject : undefined);
      if (!target) continue;
      const parsed = bundleFromColumns(sheet.columns);
      const cur = (out[target] ??= { groups: [], properties: [] });
      cur.groups.push(...parsed.groups);
      cur.properties.push(...parsed.properties);
    }
    if (!Object.keys(out).length) throw bad('Keine passenden Tabellenblätter in der XLSX-Datei gefunden');
    return out;
  }

  if (!textContent && buf) textContent = buf.toString('utf8');
  textContent = textContent.replace(/^﻿/, '').trim();
  if (!textContent) throw bad('Import-Daten fehlen');

  if (fmt === 'json' || (fmt === 'auto' && (textContent.startsWith('{') || textContent.startsWith('[')))) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(textContent);
    } catch {
      if (fmt === 'json') throw bad('Ungültiges JSON');
      return parsePropertiesCsv(textContent, defaultObject);
    }
    if (Array.isArray(parsed)) return normalizeJsonImport({ object: defaultObject, properties: parsed }, defaultObject);
    return normalizeJsonImport(parsed, defaultObject);
  }

  return parsePropertiesCsv(textContent, defaultObject);
}

// --- database export & import ---------------------------------------------------------------

export function exportPropertiesPayload(
  db: Db,
  locationId: string,
  allObjects: ObjectInfo[],
  onlyObject?: string,
): PropertyExportPayload {
  const targets = onlyObject && onlyObject !== 'all' ? allObjects.filter((o) => o.key === onlyObject) : allObjects;
  if (onlyObject && onlyObject !== 'all' && !targets.length) throw bad('Unbekanntes Objekt');

  const objects: Record<string, ObjectSchemaBundle> = {};
  for (const obj of targets) {
    const groups = db
      .all<any>('SELECT key, label, position FROM property_groups WHERE location_id = ? AND object_key = ? ORDER BY position, label', locationId, obj.key)
      .map((g) => ({ key: String(g.key), label: String(g.label), position: Number(g.position) || 0 }));

    const properties: ExportedProperty[] =
      obj.key === 'contact'
        ? db
            .all<any>('SELECT * FROM custom_fields WHERE location_id = ? ORDER BY position, label', locationId)
            .map((f) => ({
              key: String(f.key),
              label: String(f.label),
              type: ((CONTACT_FIELD_TYPES as string[]).includes(f.type) ? f.type : 'text') as PropertyType,
              options: parseOptions(f.options),
              group_key: String(f.group_key ?? ''),
              description: String(f.description ?? ''),
              required: !!f.is_required,
              unique: !!f.is_unique,
              position: Number(f.position) || 0,
            }))
        : db
            .all<any>('SELECT * FROM object_properties WHERE location_id = ? AND object_key = ? ORDER BY position, created_at', locationId, obj.key)
            .map((p) => ({
              key: String(p.key),
              label: String(p.label),
              type: String(p.type) as PropertyType,
              options: parseOptions(p.options),
              group_key: String(p.group_key ?? ''),
              description: String(p.description ?? ''),
              required: !!p.is_required,
              unique: !!p.is_unique,
              position: Number(p.position) || 0,
            }));

    if (groups.length || properties.length || onlyObject === obj.key) {
      objects[obj.key] = { groups, properties };
    }
  }

  return {
    format: 'hyperlevel-properties',
    version: 1,
    exported_at: now(),
    objects,
  };
}

export function formatPropertiesCsv(payload: PropertyExportPayload): string {
  const header = ['object', 'group_key', 'group_label', 'key', 'label', 'type', 'options', 'description', 'required', 'unique', 'position'];
  const rows: (string | number | null | undefined)[][] = [header];
  for (const [objKey, bundle] of Object.entries(payload.objects)) {
    const groupMap = new Map(bundle.groups.map((g) => [g.key, g.label]));
    for (const p of bundle.properties) {
      rows.push([
        objKey,
        p.group_key,
        groupMap.get(p.group_key) ?? '',
        p.key,
        p.label,
        p.type,
        p.options.join(' | '),
        p.description,
        p.required ? '1' : '0',
        p.unique ? '1' : '0',
        p.position,
      ]);
    }
  }
  return '﻿' + toCsv(rows);
}

/** Imports property groups and definitions transactionally with collision and duplicate handling. */
export function importPropertyBundles(
  db: Db,
  locationId: string,
  allObjects: ObjectInfo[],
  bundles: Record<string, ImportObjectBundle>,
  opts: { mode?: 'skip' | 'upsert' } = {},
): ImportSummary {
  const mode = opts.mode === 'upsert' ? 'upsert' : 'skip';
  const validObjectKeys = new Set(allObjects.map((o) => o.key));
  for (const objKey of Object.keys(bundles)) {
    if (!validObjectKeys.has(objKey)) throw bad(`Unbekanntes Objekt: ${objKey}`);
  }

  const summary: ImportSummary = {
    objects: Object.keys(bundles),
    created_groups: 0,
    updated_groups: 0,
    created_properties: 0,
    updated_properties: 0,
    skipped_existing: 0,
    skipped_standard: 0,
    skipped_dividers: 0,
    errors: [],
  };

  db.tx(() => {
    for (const [objKey, bundle] of Object.entries(bundles)) {
      const stdKeys = new Set((STANDARD_PROPS[objKey] ?? []).map((s) => s.key));

      // 1. Groups
      const existingGroups = new Map<string, any>(
        db.all<any>('SELECT * FROM property_groups WHERE location_id = ? AND object_key = ?', locationId, objKey).map((g) => [String(g.key), g]),
      );
      let nextGroupPos = db.get<{ n: number }>('SELECT COALESCE(MAX(position), 0) AS n FROM property_groups WHERE location_id = ? AND object_key = ?', locationId, objKey)!.n + 1;

      for (const g of bundle.groups ?? []) {
        const label = String(g.label ?? '').trim().slice(0, 80);
        if (!label) continue;
        const gKey = (String(g.key ?? '').trim() || keyFromLabel(label)).slice(0, 60);
        if (!KEY_RE.test(gKey)) {
          summary.errors.push({ object: objKey, label, error: 'Ungültiger Gruppenname' });
          continue;
        }
        const curG = existingGroups.get(gKey);
        if (curG) {
          if (mode === 'upsert' && (curG.label !== label || (g.position !== undefined && curG.position !== Number(g.position)))) {
            db.update('property_groups', curG.id, { label, ...(g.position !== undefined ? { position: Number(g.position) || curG.position } : {}) }, locationId);
            summary.updated_groups++;
          }
          continue;
        }
        const pos = Number(g.position ?? nextGroupPos) || nextGroupPos++;
        const row = { id: id(), location_id: locationId, object_key: objKey, key: gKey, label, position: pos, created_at: now() };
        db.insert('property_groups', row);
        existingGroups.set(gKey, row);
        summary.created_groups++;
      }

      // 2. Properties
      const existingProps =
        objKey === 'contact'
          ? new Map<string, any>(db.all<any>('SELECT * FROM custom_fields WHERE location_id = ?', locationId).map((p) => [String(p.key), p]))
          : new Map<string, any>(db.all<any>('SELECT * FROM object_properties WHERE location_id = ? AND object_key = ?', locationId, objKey).map((p) => [String(p.key), p]));

      let nextPropPos =
        objKey === 'contact'
          ? db.get<{ n: number }>('SELECT COALESCE(MAX(position), 0) AS n FROM custom_fields WHERE location_id = ?', locationId)!.n + 1
          : db.get<{ n: number }>('SELECT COALESCE(MAX(position), 0) AS n FROM object_properties WHERE location_id = ? AND object_key = ?', locationId, objKey)!.n + 1;

      const seenInBatch = new Set<string>();

      for (const raw of bundle.properties ?? []) {
        const rawLabel = String(raw.label ?? '').trim();
        if (!rawLabel) continue;
        if (isDividerLabel(rawLabel)) {
          summary.skipped_dividers++;
          continue;
        }

        const label = rawLabel.slice(0, 100);
        const generated = raw.generatedKey || !String(raw.key ?? '').trim();
        let propKey = (String(raw.key ?? '').trim() || keyFromLabel(label)).slice(0, 60);

        if (stdKeys.has(propKey)) {
          summary.skipped_standard++;
          continue;
        }
        if (RESERVED_PROPERTY_KEYS.has(propKey)) {
          if (generated) propKey = `${propKey}_custom`.slice(0, 60);
          else {
            summary.errors.push({ object: objKey, label, error: `Reservierter interner Name: ${propKey}` });
            continue;
          }
        }

        if (seenInBatch.has(propKey)) {
          summary.skipped_existing++;
          continue;
        }
        seenInBatch.add(propKey);

        const groupKey = String(raw.group_key ?? '').trim().slice(0, 60);
        if (groupKey && !existingGroups.has(groupKey)) {
          summary.errors.push({ object: objKey, label, error: `Gruppe nicht gefunden: ${groupKey}` });
          continue;
        }

        let def: PropertyDef;
        try {
          def = cleanPropertyDef(
            { ...raw, label, key: propKey, group_key: groupKey, position: raw.position ?? nextPropPos },
            { types: objKey === 'contact' ? CONTACT_FIELD_TYPES : undefined },
          );
        } catch (e) {
          summary.errors.push({ object: objKey, label, error: e instanceof ValueError ? e.message : (e as Error).message });
          continue;
        }

        const existing = existingProps.get(def.key);
        if (existing) {
          if (mode === 'skip') {
            summary.skipped_existing++;
            continue;
          }
          if (objKey === 'contact') {
            db.update(
              'custom_fields',
              existing.id,
              {
                label: def.label,
                type: def.type,
                options: def.options,
                position: def.position,
                group_key: def.group_key,
                description: def.description,
                is_required: def.required ? 1 : 0,
                is_unique: def.unique ? 1 : 0,
              },
              locationId,
            );
          } else {
            db.update(
              'object_properties',
              existing.id,
              {
                label: def.label,
                type: def.type,
                options: def.options,
                group_key: def.group_key,
                description: def.description,
                is_required: def.required ? 1 : 0,
                is_unique: def.unique ? 1 : 0,
                position: def.position,
                updated_at: now(),
              },
              locationId,
            );
          }
          summary.updated_properties++;
          continue;
        }

        const pos = def.position || nextPropPos++;
        if (pos >= nextPropPos) nextPropPos = pos + 1;

        if (objKey === 'contact') {
          const row = {
            id: id(),
            location_id: locationId,
            key: def.key,
            label: def.label,
            type: def.type,
            options: def.options,
            position: pos,
            group_key: def.group_key,
            description: def.description,
            is_required: def.required ? 1 : 0,
            is_unique: def.unique ? 1 : 0,
            created_at: now(),
          };
          db.insert('custom_fields', row);
          existingProps.set(def.key, row);
        } else {
          const row = {
            id: id(),
            location_id: locationId,
            object_key: objKey,
            key: def.key,
            label: def.label,
            type: def.type,
            options: def.options,
            group_key: def.group_key,
            description: def.description,
            is_required: def.required ? 1 : 0,
            is_unique: def.unique ? 1 : 0,
            position: pos,
            created_at: now(),
            updated_at: now(),
          };
          db.insert('object_properties', row);
          existingProps.set(def.key, row);
        }
        summary.created_properties++;
      }
    }
  });

  if (summary.errors.length && !summary.created_properties && !summary.created_groups && !summary.updated_properties && !summary.skipped_existing && !summary.skipped_standard) {
    throw new HttpError(400, summary.errors[0].error, { summary });
  }
  return summary;
}
