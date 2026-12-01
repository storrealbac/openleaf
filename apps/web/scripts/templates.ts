import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';

export const TEMPLATE_CATEGORIES = ['article', 'report', 'presentation', 'letter', 'cv', 'poster', 'assignment', 'bibliography'] as const;
export const TEMPLATE_ENGINES = ['pdflatex', 'xelatex', 'lualatex'] as const;

export type TemplateCategory = (typeof TEMPLATE_CATEGORIES)[number];
export type TemplateEngine = (typeof TEMPLATE_ENGINES)[number];

export interface TemplateRecord {
  id: string;
  category: TemplateCategory;
  engine: TemplateEngine;
  mainFile: string;
  pages: number;
  uses: readonly string[];
}

export interface TemplateFile {
  path: string;
  bytes: Uint8Array;
}

export interface Template {
  record: TemplateRecord;
  files: TemplateFile[];
}

const here = import.meta.dirname;
export const TEMPLATES_DIR = resolve(here, '..', 'templates');
export const OUTPUT_DIR = resolve(here, '..', 'public', 'templates');
export const NOT_PROJECT_FILES: readonly string[] = ['template.json', 'preview.png'];
export const MAX_ZIP_BYTES = 50 * 1024;

const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PATH_SEGMENT = /^[a-z0-9][a-z0-9._-]*$/;

function fail(id: string, message: string): never {
  throw new Error(`template ${id}: ${message}`);
}

export function parseRecord(id: string, value: unknown): TemplateRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(id, 'template.json is not an object');
  const v = value as Record<string, unknown>;
  const keys = Object.keys(v).sort().join(',');
  if (keys !== 'category,engine,id,mainFile,pages,uses') fail(id, `template.json must have exactly id, category, engine, mainFile, pages, uses (has ${keys})`);
  if (v['id'] !== id) fail(id, `id is ${JSON.stringify(v['id'])}, not the folder's name`);
  if (!ID.test(id)) fail(id, 'the id must be lower-case ASCII words joined by "-"');
  const category = v['category'];
  if (!TEMPLATE_CATEGORIES.some((c) => c === category)) fail(id, `unknown category ${JSON.stringify(category)}`);
  const engine = v['engine'];
  if (!TEMPLATE_ENGINES.some((e) => e === engine)) fail(id, `unknown engine ${JSON.stringify(engine)}`);
  const mainFile = v['mainFile'];
  if (typeof mainFile !== 'string' || !mainFile.endsWith('.tex')) fail(id, 'mainFile must name a .tex file');
  const pages = v['pages'];
  if (typeof pages !== 'number' || !Number.isInteger(pages) || pages < 1) fail(id, 'pages must be a whole number of at least 1');
  const uses = v['uses'];
  if (!Array.isArray(uses) || uses.length === 0 || !uses.every((u) => typeof u === 'string' && u.length > 0)) fail(id, 'uses must be a list of names');
  return { id, category: category as TemplateCategory, engine: engine as TemplateEngine, mainFile, pages, uses: uses as string[] };
}

export function templateFiles(dir: string, id: string): TemplateFile[] {
  const out: TemplateFile[] = [];
  const walk = (abs: string, rel: string): void => {
    for (const name of readdirSync(abs).sort()) {
      const path = rel ? `${rel}/${name}` : name;
      if (!rel && NOT_PROJECT_FILES.includes(name)) continue;
      if (!PATH_SEGMENT.test(name)) fail(id, `${path}: file names must be lower-case ASCII with no spaces`);
      const full = join(abs, name);
      if (statSync(full).isDirectory()) walk(full, path);
      else out.push({ path, bytes: new Uint8Array(readFileSync(full)) });
    }
  };
  walk(dir, '');
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export function readTemplates(root: string = TEMPLATES_DIR): Template[] {
  const templates = readdirSync(root)
    .filter((name) => statSync(join(root, name)).isDirectory())
    .map((id): Template => {
      const dir = join(root, id);
      const recordPath = join(dir, 'template.json');
      if (!existsSync(recordPath)) fail(id, 'no template.json');
      const record = parseRecord(id, JSON.parse(readFileSync(recordPath, 'utf8')));
      const files = templateFiles(dir, id);
      if (!files.some((f) => f.path === record.mainFile)) fail(id, `the main file ${record.mainFile} is not in the folder`);
      return { record, files };
    });
  const rank = (t: Template) => TEMPLATE_CATEGORIES.indexOf(t.record.category);
  return templates.sort((a, b) => rank(a) - rank(b) || (a.record.id < b.record.id ? -1 : a.record.id > b.record.id ? 1 : 0));
}

const DOS_DATE = (0 << 9) | (1 << 5) | 1;
const DOS_TIME = 0;
const UTF8_NAMES = 0x0800;

export function zipFiles(files: readonly TemplateFile[]): Uint8Array {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.path, 'utf8');
    const deflated = deflateRawSync(file.bytes, { level: 9 });
    const stored = deflated.length >= file.bytes.length;
    const data = stored ? Buffer.from(file.bytes) : deflated;
    const crc = crc32(file.bytes) >>> 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(UTF8_NAMES, 6);
    local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(file.bytes.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, name, data);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(UTF8_NAMES, 8);
    entry.writeUInt16LE(stored ? 0 : 8, 10);
    entry.writeUInt16LE(DOS_TIME, 12);
    entry.writeUInt16LE(DOS_DATE, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(file.bytes.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, name);
    offset += local.length + name.length + data.length;
  }
  const centralSize = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, ...central, end]));
}

export interface BuiltTemplate {
  id: string;
  zipBytes: number;
}

export function buildTemplates(root: string = TEMPLATES_DIR, out: string = OUTPUT_DIR): BuiltTemplate[] {
  const templates = readTemplates(root);
  const zips = templates.map((t) => ({ id: t.record.id, bytes: zipFiles(t.files) }));
  for (const z of zips) if (z.bytes.length > MAX_ZIP_BYTES) fail(z.id, `the zip is ${z.bytes.length} bytes, more than ${MAX_ZIP_BYTES}`);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  for (const z of zips) writeFileSync(join(out, `${z.id}.zip`), z.bytes);
  for (const t of templates) {
    const preview = join(root, t.record.id, 'preview.png');
    if (existsSync(preview)) copyFileSync(preview, join(out, `${t.record.id}.png`));
  }
  writeFileSync(join(out, 'templates.json'), `${JSON.stringify(templates.map((t) => t.record), null, 2)}\n`);
  return zips.map((z) => ({ id: z.id, zipBytes: z.bytes.length }));
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const built = buildTemplates();
    const total = built.reduce((n, b) => n + b.zipBytes, 0);
    console.log(`templates: ${built.length} written to ${OUTPUT_DIR} (${built.map((b) => `${b.id} ${b.zipBytes} B`).join(', ')}; ${total} B in all)`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
