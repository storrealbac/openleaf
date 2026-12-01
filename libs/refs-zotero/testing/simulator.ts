export type SimLibraryRef = `users/${number}` | `groups/${number}`;

export interface SimUser {
  userId: number;
  username: string;
  displayName: string;
}

export interface SimKeyAccess {
  library?: boolean;
  notes?: boolean;
  write?: boolean;
  groups?: 'all' | 'none' | readonly number[];
  name?: string;
}

export interface SimGroupInput {
  name: string;
  owner: number;
  members?: readonly number[];
}

export interface SimCreator {
  firstName?: string;
  lastName: string;
  creatorType?: string;
}

export interface SimItemInput {
  key?: string;
  itemType?: string;
  title?: string;
  creators?: readonly SimCreator[];
  date?: string;
  publicationTitle?: string;
  citationKey?: string;
  extra?: string;
  collections?: readonly string[];
  parentItem?: string;
}

export interface SimRequestRecord {
  method: string;
  path: string;
  query: string;
  key: string | null;
  ifModifiedSinceVersion: string | null;
  status: number;
  dropped: boolean;
}

export interface SimHttpRequest {
  method: string;
  url: string;
  headers: Readonly<Record<string, string>>;
  body: Uint8Array;
}

export interface SimHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array<ArrayBuffer>;
}

export interface ZoteroSimulatorOptions {
  origin?: string;
}

export const SIM_DEFAULT_ORIGIN = 'https://zotero.simulator.test';
export const SIM_WEBSITE_ORIGIN = 'https://www.zotero.org';

export const SIM_ALLOWED_REQUEST_HEADERS =
  'Authorization, Content-Type, If-Match, If-None-Match, If-Modified-Since-Version, If-Unmodified-Since-Version, Zotero-API-Key, Zotero-API-Version, Zotero-Schema-Version, Zotero-Write-Token';
export const SIM_EXPOSED_HEADERS: readonly string[] = [
  'Backoff',
  'ETag',
  'Last-Modified-Version',
  'Link',
  'Retry-After',
  'Total-Results',
  'Zotero-API-Version',
  'Zotero-Full-Text-Reindexing',
  'Zotero-TTS-Standard-Credits-Remaining',
  'Zotero-TTS-Premium-Credits-Remaining',
  'Zotero-TTS-Dev',
];
const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'HEAD, GET, POST, PUT, PATCH, DELETE',
  'Access-Control-Allow-Headers': SIM_ALLOWED_REQUEST_HEADERS,
  'Access-Control-Expose-Headers': SIM_EXPOSED_HEADERS.join(', '),
  'Access-Control-Max-Age': '86400',
};
const SAFELISTED = new Set(['cache-control', 'content-language', 'content-length', 'content-type', 'expires', 'last-modified', 'pragma']);
const EXPOSED = new Set(SIM_EXPOSED_HEADERS.map((h) => h.toLowerCase()));

const KEY_CHARS = '23456789ABCDEFGHIJKLMNPQRSTUVWXYZ';
const OBJECT_KEY = /^[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}$/;
const EXPORT_FORMATS = new Set(['bibtex', 'biblatex']);
const OTHER_EXPORT_FORMATS = new Set(['bookmarks', 'coins', 'csljson', 'csv', 'mods', 'refer', 'rdf_bibliontology', 'rdf_dc', 'rdf_zotero', 'ris', 'tei', 'wikipedia', 'json', 'atom', 'keys', 'versions']);
const ITEM_TYPES = new Set([
  'artwork', 'audioRecording', 'bill', 'blogPost', 'book', 'bookSection', 'case', 'computerProgram', 'conferencePaper',
  'dataset', 'dictionaryEntry', 'document', 'email', 'encyclopediaArticle', 'film', 'forumPost', 'hearing', 'instantMessage',
  'interview', 'journalArticle', 'letter', 'magazineArticle', 'manuscript', 'map', 'newspaperArticle', 'patent', 'podcast',
  'preprint', 'presentation', 'radioBroadcast', 'report', 'standard', 'statute', 'thesis', 'tvBroadcast', 'videoRecording',
  'webpage', 'note', 'attachment', 'annotation',
]);
const NOT_EXPORTED = new Set(['note', 'attachment', 'annotation']);
const SORTS_ITEMS = new Set(['title', 'creator', 'itemType', 'date', 'dateAdded', 'dateModified']);
const SORTS_COLLECTIONS = new Set(['title', 'dateAdded', 'dateModified']);
const STOP_WORDS = new Set(['a', 'an', 'the', 'some', 'from', 'on', 'in', 'to', 'of', 'do', 'with', 'der', 'die', 'das', 'ein', 'eine', 'einer', 'eines', 'einem', 'einen', 'un', 'une', 'la', 'le', 'l', 'el', 'las', 'los', 'al', 'il', 'lo', 'les', 'des', 'del', 'di', 'het', 'een']);
const BASE_TIME = Date.UTC(2026, 0, 1);

interface KeyRecord {
  userId: number;
  name: string;
  library: boolean;
  notes: boolean;
  write: boolean;
  groups: 'all' | 'none' | number[];
}

interface GroupRecord {
  id: number;
  name: string;
  owner: number;
  members: Set<number>;
  version: number;
  created: number;
}

interface CollectionRecord {
  key: string;
  name: string;
  parent: string | null;
  version: number;
  dateAdded: number;
  dateModified: number;
}

interface ItemRecord {
  key: string;
  itemType: string;
  title: string;
  creators: SimCreator[];
  date: string;
  publicationTitle: string;
  citationKey: string;
  extra: string;
  collections: Set<string>;
  parentItem: string | null;
  version: number;
  dateAdded: number;
  dateModified: number;
}

interface LibraryRecord {
  ref: SimLibraryRef;
  version: number;
  collections: Map<string, CollectionRecord>;
  items: Map<string, ItemRecord>;
}

interface Injected {
  status: number;
  retryAfterSeconds: number | null;
  body: string;
  remaining: number;
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function enc(text: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(text);
}

export class ZoteroSimulator {
  readonly origin: string;
  readonly requests: SimRequestRecord[] = [];

  private users = new Map<number, SimUser>();
  private keys = new Map<string, KeyRecord>();
  private groups = new Map<number, GroupRecord>();
  private libraries = new Map<SimLibraryRef, LibraryRecord>();
  private injected: Injected[] = [];
  private drops = 0;
  private down = false;
  private delayMs = 0;
  private backoffSeconds: number | null = null;
  private changes: { lib: SimLibraryRef; pages: number; change: () => void }[] = [];
  private clock = 0;
  private keyCounter = 0;

  constructor(options: ZoteroSimulatorOptions = {}) {
    this.origin = (options.origin ?? SIM_DEFAULT_ORIGIN).replace(/\/+$/, '');
  }

  readonly fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const signal = init?.signal ?? null;
    const headers: Record<string, string> = {};
    request.headers.forEach((value, key) => {
      headers[key] = value;
    });
    if (signal?.aborted) throw signal.reason;
    if (this.delayMs > 0) await abortableSleep(this.delayMs, signal);
    if (this.takeDrop()) {
      this.record(request.method, new URL(request.url), headers, 0, true);
      throw new TypeError('Failed to fetch');
    }
    const res = this.handle({ method: request.method, url: request.url, headers, body: new Uint8Array() });
    const shown = new Headers();
    for (const [name, value] of Object.entries(res.headers)) {
      const lower = name.toLowerCase();
      if (SAFELISTED.has(lower) || EXPOSED.has(lower)) shown.set(name, value);
    }
    const nullBody = res.body.length === 0 || res.status === 204 || res.status === 304 || request.method === 'HEAD';
    return new Response(nullBody ? null : res.body, { status: res.status, headers: shown });
  };

  takeDrop(): boolean {
    if (this.down) return true;
    if (this.drops > 0) {
      this.drops--;
      return true;
    }
    return false;
  }

  recordDropped(method: string, url: string, headers: Readonly<Record<string, string>>): void {
    this.record(method, new URL(url), headers, 0, true);
  }

  delay(): number {
    return this.delayMs;
  }

  handle(req: SimHttpRequest): SimHttpResponse {
    const url = new URL(req.url);
    let res: SimHttpResponse;
    try {
      res = this.route(req, url);
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      res = this.answer(error.status, { 'Content-Type': 'text/plain; charset=utf-8' }, error.message);
    }
    if (req.method !== 'OPTIONS') this.record(req.method, url, req.headers, res.status, false);
    return res;
  }

  private record(method: string, url: URL, headers: Readonly<Record<string, string>>, status: number, dropped: boolean): void {
    this.requests.push({
      method,
      path: url.pathname,
      query: url.search.replace(/^\?/, ''),
      key: headers['zotero-api-key'] ?? null,
      ifModifiedSinceVersion: headers['if-modified-since-version'] ?? null,
      status,
      dropped,
    });
  }

  private answer(status: number, headers: Record<string, string>, body: string): SimHttpResponse {
    const all: Record<string, string> = { ...CORS, 'Zotero-API-Version': '3', ...headers };
    if (this.backoffSeconds !== null) all['Backoff'] = String(this.backoffSeconds);
    return { status, headers: all, body: enc(body) };
  }

  private route(req: SimHttpRequest, url: URL): SimHttpResponse {
    if (req.method === 'OPTIONS') return { status: 200, headers: { ...CORS }, body: enc('') };
    const injected = this.injected[0];
    if (injected) {
      injected.remaining--;
      if (injected.remaining <= 0) this.injected.shift();
      const headers: Record<string, string> = { 'Content-Type': 'text/plain; charset=utf-8' };
      if (injected.retryAfterSeconds !== null) headers['Retry-After'] = String(injected.retryAfterSeconds);
      return this.answer(injected.status, headers, injected.body);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
    if (req.headers['zotero-api-version'] !== '3') throw new HttpError(400, 'The simulator requires Zotero-API-Version: 3');
    if (url.searchParams.has('key')) throw new HttpError(400, 'The simulator refuses an API key in the URL');
    if (req.headers['authorization'] !== undefined) throw new HttpError(400, 'The simulator refuses an Authorization header');
    const keyText = req.headers['zotero-api-key'];
    let key: KeyRecord | null = null;
    if (keyText !== undefined && keyText !== '') {
      key = this.keys.get(keyText) ?? null;
      if (!key) throw new HttpError(403, 'Invalid key');
    }
    const params = parseParams(url);
    const path = url.pathname;
    if (path === '/keys/current') {
      checkParams(params, []);
      if (!key || keyText === undefined) throw new HttpError(403, 'Forbidden');
      return this.json(200, this.keyJson(keyText, key), {});
    }
    const groupsMatch = /^\/users\/(\d+)\/groups$/.exec(path);
    if (groupsMatch) {
      const userId = Number(groupsMatch[1]);
      if (!this.users.has(userId)) throw new HttpError(404, `User ${userId} not found`);
      checkParams(params, ['format', 'limit', 'start']);
      jsonFormat(params);
      const list = [...this.groups.values()]
        .filter((g) => g.members.has(userId) && key !== null && this.canRead(key, `groups/${g.id}`))
        .sort((a, b) => a.id - b.id);
      return this.page(url, params, list.map((g) => this.groupJson(g)), null);
    }
    const lib = /^\/(users|groups)\/(\d+)(\/.*)$/.exec(path);
    if (!lib) throw new HttpError(404, 'Not found');
    const ref: SimLibraryRef = `${lib[1] === 'users' ? 'users' : 'groups'}/${Number(lib[2])}`;
    const record = this.libraries.get(ref);
    if (!record) throw new HttpError(404, lib[1] === 'users' ? `User ${Number(lib[2])} not found` : 'Not found');
    const rest = lib[3] ?? '';
    const route = /^\/(?:(items)(\/top)?|(collections)(\/top)?|collections\/([^/]+)\/(items|collections)(\/top)?)$/.exec(rest);
    if (!route) throw new HttpError(404, 'Not found');
    const readable = key !== null && this.canRead(key, ref);
    const ims = req.headers['if-modified-since-version'];
    if (ims !== undefined && readable && record.version <= Number(ims)) {
      return { status: 304, headers: { ...CORS, 'Zotero-API-Version': '3', ...(this.backoffSeconds !== null ? { Backoff: String(this.backoffSeconds) } : {}) }, body: enc('') };
    }
    const scopeKey = route[5];
    const wantsItems = route[1] === 'items' || route[6] === 'items';
    const top = route[2] !== undefined || route[4] !== undefined || route[7] !== undefined;
    if (wantsItems) {
      checkParams(params, ['format', 'limit', 'start', 'sort', 'direction', 'itemType']);
      const format = params.get('format');
      if (format === undefined) throw new HttpError(400, 'format=json is not simulated for items; use format=bibtex or format=biblatex');
      if (!EXPORT_FORMATS.has(format)) {
        if (OTHER_EXPORT_FORMATS.has(format)) throw new HttpError(400, `format=${format} is not simulated`);
        throw new HttpError(400, `Invalid 'format' value '${format}'`);
      }
      if (!params.has('limit')) throw new HttpError(400, `'limit' is required for format=${format}`);
    } else {
      checkParams(params, ['format', 'limit', 'start', 'sort', 'direction']);
      jsonFormat(params);
    }
    const { limit, start } = paging(params);
    const sort = params.get('sort');
    if (sort !== undefined && !(wantsItems ? SORTS_ITEMS : SORTS_COLLECTIONS).has(sort)) throw new HttpError(400, `Invalid 'sort' value '${sort}'`);
    const direction = params.get('direction');
    if (direction !== undefined && direction !== 'asc' && direction !== 'desc') throw new HttpError(400, `Invalid 'direction' value '${direction}'`);
    const typeFilter = wantsItems ? parseItemType(params.get('itemType')) : null;
    if (!readable) throw new HttpError(403, 'Forbidden');
    if (scopeKey !== undefined && (!OBJECT_KEY.test(scopeKey) || !record.collections.has(scopeKey))) throw new HttpError(404, 'Collection not found');
    if (wantsItems) {
      let items = [...record.items.values()];
      if (scopeKey !== undefined) items = items.filter((i) => i.collections.has(scopeKey));
      if (top) items = items.filter((i) => i.parentItem === null);
      if (typeFilter) items = items.filter((i) => (typeFilter.negation ? !typeFilter.types.has(i.itemType) && i.itemType !== 'annotation' : typeFilter.types.has(i.itemType)));
      items = sortItems(items, sort ?? 'dateModified', direction ?? (sort === 'title' || sort === 'creator' ? 'asc' : 'desc'));
      const total = items.length;
      const slice = items.slice(start, start + limit);
      const text = exportItems(slice, params.get('format') === 'biblatex' ? 'biblatex' : 'bibtex');
      const res = this.answer(200, { 'Content-Type': 'application/x-bibtex', 'Total-Results': String(total), 'Last-Modified-Version': String(record.version), Link: this.link(url, start, limit, total) }, text);
      this.afterExportPage(ref);
      return res;
    }
    let collections = [...record.collections.values()];
    if (scopeKey !== undefined) collections = collections.filter((c) => c.parent === scopeKey);
    else if (top) collections = collections.filter((c) => c.parent === null);
    collections = sortCollections(collections, sort ?? 'dateModified', direction ?? (sort === 'title' ? 'asc' : 'desc'));
    return this.page(url, params, collections.map((c) => this.collectionJson(record, c)), record.version);
  }

  private page(url: URL, params: Map<string, string>, all: unknown[], version: number | null): SimHttpResponse {
    const { limit, start } = paging(params);
    const headers: Record<string, string> = { 'Total-Results': String(all.length), Link: this.link(url, start, limit, all.length) };
    if (version !== null) headers['Last-Modified-Version'] = String(version);
    return this.json(200, all.slice(start, start + limit), headers);
  }

  private json(status: number, value: unknown, headers: Record<string, string>): SimHttpResponse {
    return this.answer(status, { 'Content-Type': 'application/json', ...headers }, JSON.stringify(value, null, 2));
  }

  private link(url: URL, start: number, limit: number, total: number): string {
    const at = (s: number): string => {
      const p = new URLSearchParams();
      for (const [k, v] of url.searchParams) if (k !== 'start') p.append(k, v);
      if (s > 0) p.append('start', String(s));
      const q = p.toString().replace(/\+/g, '%20');
      return `${this.origin}${url.pathname}${q ? `?${q}` : ''}`;
    };
    const parts: string[] = [];
    if (start > 0) parts.push(`<${at(0)}>; rel="first"`);
    if (start > 0) parts.push(`<${at(Math.max(0, start - limit))}>; rel="prev"`);
    if (start + limit < total) parts.push(`<${at(start + limit)}>; rel="next"`);
    if (!(start === 0 && limit >= total)) {
      let lastStart = start >= total ? total - limit : total - (total % limit);
      if (lastStart === total) lastStart = total - limit;
      parts.push(`<${at(Math.max(0, lastStart))}>; rel="last"`);
    }
    parts.push(`<${SIM_WEBSITE_ORIGIN}${url.pathname}>; rel="alternate"`);
    return parts.join(', ');
  }

  private afterExportPage(ref: SimLibraryRef): void {
    for (const c of [...this.changes]) {
      if (c.lib !== ref) continue;
      c.pages--;
      if (c.pages <= 0) {
        this.changes.splice(this.changes.indexOf(c), 1);
        c.change();
      }
    }
  }

  private canRead(key: KeyRecord, ref: SimLibraryRef): boolean {
    const [kind, idText] = ref.split('/');
    const id = Number(idText);
    if (kind === 'users') return key.library && key.userId === id;
    const group = this.groups.get(id);
    if (!group || !group.members.has(key.userId)) return false;
    return key.groups === 'all' || (Array.isArray(key.groups) && key.groups.includes(id));
  }

  private keyJson(keyText: string, key: KeyRecord): Record<string, unknown> {
    const user = this.users.get(key.userId);
    const access: Record<string, unknown> = {};
    if (key.library) access['user'] = { library: true, files: false, notes: key.notes, write: key.write };
    if (key.groups === 'all') access['groups'] = { all: { library: true, write: false } };
    else if (Array.isArray(key.groups) && key.groups.length > 0) {
      access['groups'] = Object.fromEntries(key.groups.map((g) => [String(g), { library: true, write: false }]));
    }
    return { key: keyText, userID: key.userId, username: user?.username ?? '', displayName: user?.displayName ?? '', name: key.name, access };
  }

  private groupJson(g: GroupRecord): Record<string, unknown> {
    return {
      id: g.id,
      version: g.version,
      links: { self: { href: `${this.origin}/groups/${g.id}`, type: 'application/json' }, alternate: { href: `${SIM_WEBSITE_ORIGIN}/groups/${g.id}`, type: 'text/html' } },
      meta: { created: new Date(g.created).toISOString(), lastModified: new Date(g.created).toISOString(), numItems: this.libraries.get(`groups/${g.id}`)?.items.size ?? 0 },
      data: { id: g.id, version: g.version, name: g.name, owner: g.owner, type: 'Private', description: '', url: '', libraryEditing: 'members', libraryReading: 'members', fileEditing: 'members', members: [...g.members].filter((m) => m !== g.owner) },
    };
  }

  private collectionJson(lib: LibraryRecord, c: CollectionRecord): Record<string, unknown> {
    const [kind, id] = lib.ref.split('/');
    return {
      key: c.key,
      version: c.version,
      library: { type: kind === 'users' ? 'user' : 'group', id: Number(id), name: kind === 'users' ? (this.users.get(Number(id))?.username ?? '') : (this.groups.get(Number(id))?.name ?? '') },
      links: { self: { href: `${this.origin}/${lib.ref}/collections/${c.key}`, type: 'application/json' } },
      meta: { numCollections: [...lib.collections.values()].filter((x) => x.parent === c.key).length, numItems: [...lib.items.values()].filter((i) => i.collections.has(c.key)).length },
      data: { key: c.key, version: c.version, name: c.name, parentCollection: c.parent ?? false, relations: {} },
    };
  }

  reset(): void {
    this.users.clear();
    this.keys.clear();
    this.groups.clear();
    this.libraries.clear();
    this.injected = [];
    this.drops = 0;
    this.down = false;
    this.delayMs = 0;
    this.backoffSeconds = null;
    this.changes = [];
    this.requests.length = 0;
    this.clock = 0;
    this.keyCounter = 0;
  }

  addUser(user: SimUser): void {
    if (!Number.isInteger(user.userId) || user.userId <= 0) throw new Error('userId must be a positive integer');
    this.users.set(user.userId, { ...user });
    const ref: SimLibraryRef = `users/${user.userId}`;
    if (!this.libraries.has(ref)) this.libraries.set(ref, { ref, version: 1, collections: new Map(), items: new Map() });
  }

  addKey(key: string, userId: number, access: SimKeyAccess = {}): void {
    if (!/^[A-Za-z0-9]+$/.test(key)) throw new Error('a Zotero key is letters and digits only');
    if (!this.users.has(userId)) throw new Error(`no user ${userId}`);
    const groups = access.groups ?? 'all';
    this.keys.set(key, { userId, name: access.name ?? 'Openleaf', library: access.library ?? true, notes: access.notes ?? false, write: access.write ?? false, groups: Array.isArray(groups) ? [...groups] : (groups as 'all' | 'none') });
  }

  revokeKey(key: string): void {
    this.keys.delete(key);
  }

  addGroup(groupId: number, group: SimGroupInput): void {
    if (!Number.isInteger(groupId) || groupId <= 0) throw new Error('groupId must be a positive integer');
    this.groups.set(groupId, { id: groupId, name: group.name, owner: group.owner, members: new Set([group.owner, ...(group.members ?? [])]), version: 1, created: this.tick() });
    const ref: SimLibraryRef = `groups/${groupId}`;
    this.libraries.set(ref, { ref, version: 1, collections: new Map(), items: new Map() });
  }

  setGroupMembers(groupId: number, members: readonly number[]): void {
    const group = this.mustGroup(groupId);
    group.members = new Set([group.owner, ...members]);
    group.version++;
  }

  removeGroup(groupId: number): void {
    this.groups.delete(groupId);
    this.libraries.delete(`groups/${groupId}`);
  }

  version(lib: SimLibraryRef): number {
    return this.mustLibrary(lib).version;
  }

  itemCount(lib: SimLibraryRef, opts: { collection?: string; regularOnly?: boolean } = {}): number {
    let items = [...this.mustLibrary(lib).items.values()];
    if (opts.collection !== undefined) items = items.filter((i) => i.collections.has(opts.collection ?? ''));
    if (opts.regularOnly) items = items.filter((i) => !NOT_EXPORTED.has(i.itemType));
    return items.length;
  }

  itemKeys(lib: SimLibraryRef): string[] {
    return [...this.mustLibrary(lib).items.keys()];
  }

  collectionKeys(lib: SimLibraryRef): string[] {
    return [...this.mustLibrary(lib).collections.keys()];
  }

  addCollection(lib: SimLibraryRef, input: { name: string; parent?: string | null; key?: string }): string {
    const record = this.mustLibrary(lib);
    const key = input.key ?? this.newKey();
    if (!OBJECT_KEY.test(key)) throw new Error(`not a Zotero object key: ${key}`);
    const parent = input.parent ?? null;
    if (parent !== null && !record.collections.has(parent)) throw new Error(`no collection ${parent}`);
    const version = this.bump(record);
    const now = this.tick();
    record.collections.set(key, { key, name: input.name, parent, version, dateAdded: now, dateModified: now });
    return key;
  }

  renameCollection(lib: SimLibraryRef, key: string, name: string): void {
    const record = this.mustLibrary(lib);
    const c = record.collections.get(key);
    if (!c) throw new Error(`no collection ${key}`);
    c.name = name;
    c.version = this.bump(record);
    c.dateModified = this.tick();
  }

  deleteCollection(lib: SimLibraryRef, key: string): void {
    const record = this.mustLibrary(lib);
    if (!record.collections.has(key)) throw new Error(`no collection ${key}`);
    const doomed = new Set([key]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const c of record.collections.values()) {
        if (c.parent !== null && doomed.has(c.parent) && !doomed.has(c.key)) {
          doomed.add(c.key);
          grew = true;
        }
      }
    }
    for (const k of doomed) record.collections.delete(k);
    for (const item of record.items.values()) for (const k of doomed) item.collections.delete(k);
    this.bump(record);
  }

  addItem(lib: SimLibraryRef, input: SimItemInput = {}): string {
    const record = this.mustLibrary(lib);
    const key = input.key ?? this.newKey();
    if (!OBJECT_KEY.test(key)) throw new Error(`not a Zotero object key: ${key}`);
    const itemType = input.itemType ?? 'journalArticle';
    if (!ITEM_TYPES.has(itemType)) throw new Error(`unknown item type ${itemType}`);
    for (const c of input.collections ?? []) if (!record.collections.has(c)) throw new Error(`no collection ${c}`);
    const version = this.bump(record);
    const now = this.tick();
    record.items.set(key, {
      key,
      itemType,
      title: input.title ?? '',
      creators: [...(input.creators ?? [])].map((c) => ({ ...c })),
      date: input.date ?? '',
      publicationTitle: input.publicationTitle ?? '',
      citationKey: input.citationKey ?? '',
      extra: input.extra ?? '',
      collections: new Set(input.collections ?? []),
      parentItem: input.parentItem ?? null,
      version,
      dateAdded: now,
      dateModified: now,
    });
    return key;
  }

  updateItem(lib: SimLibraryRef, key: string, patch: Omit<SimItemInput, 'key' | 'parentItem'>): void {
    const record = this.mustLibrary(lib);
    const item = record.items.get(key);
    if (!item) throw new Error(`no item ${key}`);
    if (patch.itemType !== undefined) item.itemType = patch.itemType;
    if (patch.title !== undefined) item.title = patch.title;
    if (patch.creators !== undefined) item.creators = patch.creators.map((c) => ({ ...c }));
    if (patch.date !== undefined) item.date = patch.date;
    if (patch.publicationTitle !== undefined) item.publicationTitle = patch.publicationTitle;
    if (patch.citationKey !== undefined) item.citationKey = patch.citationKey;
    if (patch.extra !== undefined) item.extra = patch.extra;
    if (patch.collections !== undefined) item.collections = new Set(patch.collections);
    item.version = this.bump(record);
    item.dateModified = this.tick();
  }

  deleteItem(lib: SimLibraryRef, key: string): void {
    const record = this.mustLibrary(lib);
    if (!record.items.delete(key)) throw new Error(`no item ${key}`);
    this.bump(record);
  }

  generateItems(lib: SimLibraryRef, count: number, opts: { collection?: string; citationKeys?: 'stored' | 'generated' | 'mixed' } = {}): string[] {
    const keys: string[] = [];
    const mode = opts.citationKeys ?? 'mixed';
    const base = this.mustLibrary(lib).items.size;
    for (let n = base + 1; n <= base + count; n++) {
      const stored = mode === 'stored' || (mode === 'mixed' && n % 3 === 0);
      keys.push(
        this.addItem(lib, {
          itemType: GEN_TYPES[n % GEN_TYPES.length] ?? 'journalArticle',
          title: `${GEN_ADJECTIVES[n % GEN_ADJECTIVES.length] ?? 'New'} ${GEN_NOUNS[(n * 7) % GEN_NOUNS.length] ?? 'notes'} ${n}`,
          creators: [{ firstName: GEN_FIRST[n % GEN_FIRST.length] ?? 'A', lastName: GEN_LAST[(n * 3) % GEN_LAST.length] ?? 'Author' }],
          date: String(1990 + (n % 35)),
          publicationTitle: `Journal of ${GEN_NOUNS[n % GEN_NOUNS.length] ?? 'things'}`,
          ...(stored ? { citationKey: `gen${n}` } : {}),
          ...(opts.collection !== undefined ? { collections: [opts.collection] } : {}),
        }),
      );
    }
    return keys;
  }

  changeAfterPages(lib: SimLibraryRef, pages: number, change?: () => void): void {
    this.mustLibrary(lib);
    this.changes.push({ lib, pages, change: change ?? (() => void this.generateItems(lib, 1)) });
  }

  setBackoff(seconds: number | null): void {
    this.backoffSeconds = seconds;
  }

  waitNext(opts: { status: 429 | 503; retryAfterSeconds: number | null; times?: number }): void {
    this.injected.push({ status: opts.status, retryAfterSeconds: opts.retryAfterSeconds, body: opts.status === 429 ? 'Too many requests' : 'Service unavailable', remaining: opts.times ?? 1 });
  }

  failNext(opts: { status: number; body?: string; times?: number }): void {
    this.injected.push({ status: opts.status, retryAfterSeconds: null, body: opts.body ?? defaultText(opts.status), remaining: opts.times ?? 1 });
  }

  dropNext(times = 1): void {
    this.drops += times;
  }

  setDown(on: boolean): void {
    this.down = on;
  }

  setDelay(ms: number): void {
    this.delayMs = Math.max(0, ms);
  }

  private mustLibrary(lib: SimLibraryRef): LibraryRecord {
    const record = this.libraries.get(lib);
    if (!record) throw new Error(`no library ${lib}`);
    return record;
  }

  private mustGroup(id: number): GroupRecord {
    const group = this.groups.get(id);
    if (!group) throw new Error(`no group ${id}`);
    return group;
  }

  private bump(record: LibraryRecord): number {
    record.version++;
    return record.version;
  }

  private tick(): number {
    this.clock++;
    return BASE_TIME + this.clock * 1000;
  }

  private newKey(): string {
    let n = ++this.keyCounter;
    let key = '';
    for (let i = 0; i < 8; i++) {
      key = (KEY_CHARS[n % KEY_CHARS.length] ?? '2') + key;
      n = Math.floor(n / KEY_CHARS.length);
    }
    return key;
  }
}

export const SIM_FIXTURE = {
  users: {
    ada: { userId: 1001, username: 'ada', displayName: 'Ada Lovelace' },
    charles: { userId: 1002, username: 'charles', displayName: 'Charles Babbage' },
  },
  groups: {
    engine: { id: 2001, name: 'Analytical Engine' },
    babbage: { id: 2002, name: 'Babbage Notes' },
    lab: { id: 2003, name: 'Private Lab' },
  },
  keys: {
    good: 'SimGoodKey00000000000001',
    someGroups: 'SimSomeGroups00000000001',
    noGroups: 'SimNoGroups0000000000001',
    groupsOnly: 'SimGroupsOnly00000000001',
    charles: 'SimCharlesKey00000000001',
    wrong: 'SimWrongKey0000000000001',
  },
  collections: {
    thesis: 'THES2345',
    chapter2: 'CHAP2345',
    reading: 'READ2345',
    plans: 'PLAN2345',
  },
} as const;

export function seedFixture(sim: ZoteroSimulator, opts: { userItems?: number; groupItems?: number } = {}): void {
  const F = SIM_FIXTURE;
  sim.addUser(F.users.ada);
  sim.addUser(F.users.charles);
  const ada = F.users.ada.userId;
  const charles = F.users.charles.userId;
  sim.addKey(F.keys.good, ada, { groups: 'all' });
  sim.addKey(F.keys.someGroups, ada, { groups: [F.groups.engine.id] });
  sim.addKey(F.keys.noGroups, ada, { groups: 'none' });
  sim.addKey(F.keys.groupsOnly, ada, { library: false, groups: 'all' });
  sim.addKey(F.keys.charles, charles, { groups: 'all' });
  sim.addGroup(F.groups.engine.id, { name: F.groups.engine.name, owner: ada });
  sim.addGroup(F.groups.babbage.id, { name: F.groups.babbage.name, owner: charles, members: [ada] });
  sim.addGroup(F.groups.lab.id, { name: F.groups.lab.name, owner: charles });
  const mine: SimLibraryRef = `users/${ada}`;
  sim.addCollection(mine, { name: 'Thesis', key: F.collections.thesis });
  sim.addCollection(mine, { name: 'Chapter 2', key: F.collections.chapter2, parent: F.collections.thesis });
  sim.addCollection(mine, { name: 'Reading list', key: F.collections.reading });
  const userItems = opts.userItems ?? 12;
  const keys = sim.generateItems(mine, userItems);
  keys.slice(0, 4).forEach((k) => sim.updateItem(mine, k, { collections: [F.collections.thesis] }));
  keys.slice(4, 6).forEach((k) => sim.updateItem(mine, k, { collections: [F.collections.chapter2] }));
  const engine: SimLibraryRef = `groups/${F.groups.engine.id}`;
  sim.addCollection(engine, { name: 'Plans', key: F.collections.plans });
  const groupItems = opts.groupItems ?? 5;
  sim.generateItems(engine, groupItems).slice(0, 2).forEach((k) => sim.updateItem(engine, k, { collections: [F.collections.plans] }));
  sim.generateItems(`groups/${F.groups.babbage.id}`, groupItems);
  sim.generateItems(`groups/${F.groups.lab.id}`, groupItems);
}

const GEN_TYPES = ['journalArticle', 'book', 'conferencePaper', 'bookSection', 'thesis', 'report'];
const GEN_ADJECTIVES = ['Analytical', 'Difference', 'Notes on', 'A theory of', 'Computing', 'The logic of', 'Weaving', 'Bernoulli'];
const GEN_NOUNS = ['engines', 'numbers', 'cards', 'patterns', 'tables', 'machines', 'algebra', 'mills', 'stores', 'looms', 'series'];
const GEN_FIRST = ['Ada', 'Charles', 'Mary', 'Luigi', 'George', 'Augustus', 'Grace', 'Alan'];
const GEN_LAST = ['Lovelace', 'Babbage', 'Somerville', 'Menabrea', 'Boole', 'De Morgan', 'Hopper', 'Turing', 'Müller', 'Ñúñez'];

function defaultText(status: number): string {
  switch (status) {
    case 401:
      return 'Access denied';
    case 403:
      return 'Forbidden';
    case 404:
      return 'Not found';
    case 405:
      return 'Method not allowed';
    case 429:
      return 'Too many requests';
    case 500:
      return 'An error occurred';
    case 503:
      return 'Service unavailable';
    default:
      return '';
  }
}

function abortableSleep(ms: number, signal: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function parseParams(url: URL): Map<string, string> {
  const params = new Map<string, string>();
  for (const [k, v] of url.searchParams) {
    if (params.has(k)) throw new HttpError(400, `Parameter '${k}' given more than once`);
    params.set(k, v);
  }
  return params;
}

function checkParams(params: Map<string, string>, allowed: readonly string[]): void {
  for (const k of params.keys()) if (!allowed.includes(k)) throw new HttpError(400, `Unknown parameter '${k}' (the simulator refuses parameters this request does not take)`);
}

function jsonFormat(params: Map<string, string>): void {
  const format = params.get('format');
  if (format !== undefined && format !== 'json') throw new HttpError(400, `Invalid 'format' value '${format}'`);
}

function paging(params: Map<string, string>): { limit: number; start: number } {
  const limitText = params.get('limit');
  const startText = params.get('start');
  let limit = 25;
  if (limitText !== undefined) {
    if (!/^\d+$/.test(limitText) || Number(limitText) < 1) throw new HttpError(400, "'limit' must be a whole number from 1 to 100");
    if (Number(limitText) > 100) throw new HttpError(400, "'limit' cannot be greater than 100");
    limit = Number(limitText);
  }
  let start = 0;
  if (startText !== undefined) {
    if (!/^\d+$/.test(startText)) throw new HttpError(400, "'start' must be a whole number");
    start = Number(startText);
  }
  return { limit, start };
}

function parseItemType(value: string | undefined): { negation: boolean; types: Set<string> } | null {
  if (value === undefined || value.trim() === '') return null;
  let v = value.trim();
  let negation = false;
  if (v.startsWith('-')) {
    negation = true;
    v = v.slice(1);
  }
  const types = v.split(/\s+\|\|\s+/);
  for (const t of types) if (!ITEM_TYPES.has(t)) throw new HttpError(400, `Invalid itemType '${t}'`);
  return { negation, types: new Set(types) };
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortItems(items: ItemRecord[], sort: string, direction: string): ItemRecord[] {
  const field = (i: ItemRecord): string | number => {
    switch (sort) {
      case 'title':
        return i.title.toLowerCase();
      case 'creator':
        return (i.creators[0]?.lastName ?? '').toLowerCase();
      case 'itemType':
        return i.itemType;
      case 'date':
        return i.date;
      case 'dateAdded':
        return i.dateAdded;
      default:
        return i.dateModified;
    }
  };
  const sign = direction === 'asc' ? 1 : -1;
  return [...items].sort((a, b) => {
    const fa = field(a);
    const fb = field(b);
    const c = typeof fa === 'number' && typeof fb === 'number' ? fa - fb : compareText(String(fa), String(fb));
    return c !== 0 ? sign * c : compareText(a.key, b.key);
  });
}

function sortCollections(list: CollectionRecord[], sort: string, direction: string): CollectionRecord[] {
  const sign = direction === 'asc' ? 1 : -1;
  return [...list].sort((a, b) => {
    const c = sort === 'title' ? compareText(a.name.toLowerCase(), b.name.toLowerCase()) : sort === 'dateAdded' ? a.dateAdded - b.dateAdded : a.dateModified - b.dateModified;
    return c !== 0 ? sign * c : compareText(a.key, b.key);
  });
}

const BIBTEX_TYPES: Record<string, string> = { journalArticle: 'article', magazineArticle: 'article', newspaperArticle: 'article', book: 'book', bookSection: 'incollection', conferencePaper: 'inproceedings', thesis: 'phdthesis', report: 'techreport' };
const BIBLATEX_TYPES: Record<string, string> = { journalArticle: 'article', magazineArticle: 'article', newspaperArticle: 'article', book: 'book', bookSection: 'incollection', conferencePaper: 'inproceedings', thesis: 'thesis', report: 'report', webpage: 'online', dataset: 'dataset' };

function escapeTeX(value: string): string {
  return value.replace(/[\\{}$%&#_^~]/g, (c) => {
    if (c === '\\') return '\\textbackslash{}';
    if (c === '^') return '\\textasciicircum{}';
    if (c === '~') return '\\textasciitilde{}';
    return `\\${c}`;
  });
}

function year(date: string): string {
  return /\b(\d{4})\b/.exec(date)?.[1] ?? '';
}

function keyPart(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '');
}

function citeKey(item: ItemRecord): string {
  const fromExtra = /^\s*citation key\s*:\s*(\S+)\s*$/im.exec(item.extra)?.[1];
  if (fromExtra) return fromExtra;
  if (item.citationKey !== '') return item.citationKey;
  const author = keyPart(item.creators[0]?.lastName ?? '');
  const word = item.title.split(/[\s—–/:,.;!?()"'-]+/).find((w) => w !== '' && !STOP_WORDS.has(w.toLowerCase())) ?? '';
  return `${author}_${keyPart(word)}_${year(item.date)}`;
}

function exportItems(items: readonly ItemRecord[], format: 'bibtex' | 'biblatex'): string {
  const used = new Set<string>();
  let out = '';
  for (const item of items) {
    if (NOT_EXPORTED.has(item.itemType)) continue;
    const base = citeKey(item);
    let key = base;
    for (let n = 1; used.has(key); n++) key = `${base}-${n}`;
    used.add(key);
    const type = (format === 'bibtex' ? BIBTEX_TYPES : BIBLATEX_TYPES)[item.itemType] ?? 'misc';
    const fields: [string, string][] = [];
    if (item.title) fields.push(['title', item.title]);
    if (item.publicationTitle) {
      const field = item.itemType === 'bookSection' || item.itemType === 'conferencePaper' ? 'booktitle' : format === 'bibtex' ? 'journal' : 'journaltitle';
      fields.push([field, item.publicationTitle]);
    }
    const authors = item.creators.map((c) => (c.firstName ? `${c.lastName}, ${c.firstName}` : c.lastName));
    if (authors.length > 0) fields.push(['author', authors.join(' and ')]);
    if (format === 'bibtex' ? year(item.date) : item.date) fields.push(format === 'bibtex' ? ['year', year(item.date)] : ['date', item.date]);
    out += `\n@${type}{${key},\n${fields.map(([k, v]) => `\t${k} = {${escapeTeX(v)}},\n`).join('')}}\n`;
  }
  return out;
}
