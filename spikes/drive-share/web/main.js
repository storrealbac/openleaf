// Drive share spike: one button per probe, every result appended to an on-page log.
// No build step. Throwaway code.
//
// Docs each call was checked against (2026-11-29):
// - GIS token client (initTokenClient, requestAccessToken, prompt values, TokenResponse.expires_in):
//   https://developers.google.com/identity/oauth2/web/reference/js-reference
// - Script URLs and gapi.load for Picker:
//   https://developers.google.com/workspace/drive/picker/guides/sample
// - PickerBuilder.setAppId (project number, required for drive.file):
//   https://developers.google.com/workspace/drive/picker/reference/picker.pickerbuilder.setappid
// - DocsView.setFileIds (comma-separated ids; ids the user cannot access are excluded):
//   https://developers.google.com/workspace/drive/picker/reference/picker.docsview.setfileids
// - DocsView (setIncludeFolders, setSelectFolderEnabled, setOwnedByMe):
//   https://developers.google.com/workspace/drive/picker/reference/picker.docsview
// - Multipart upload (POST /upload/drive/v3/files?uploadType=multipart, 5 MB limit):
//   https://developers.google.com/workspace/drive/api/guides/manage-uploads
// - Media update (PATCH /upload/drive/v3/files/{fileId}?uploadType=media), scopes include drive.file:
//   https://developers.google.com/workspace/drive/api/reference/rest/v3/files/update
// - permissions.create (sendNotificationEmail, scopes include drive.file):
//   https://developers.google.com/workspace/drive/api/reference/rest/v3/permissions/create
// - revisions.list / revisions.update, keepForever (max 200 per file, binary files only):
//   https://developers.google.com/workspace/drive/api/reference/rest/v3/revisions
//   https://developers.google.com/workspace/drive/api/reference/rest/v3/revisions/update
// - about.get (fields required, scopes include drive.file):
//   https://developers.google.com/workspace/drive/api/reference/rest/v3/about/get

const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const DRIVE = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FILE_FIELDS = 'id,name,mimeType,headRevisionId,version,modifiedTime,capabilities(canEdit),owners(emailAddress)';
const LOG_KEY = 'drive-share-spike-log';

const $ = (id) => document.getElementById(id);
const state = { config: null, token: null, tokenExpiresAt: 0, account: null, tokenClient: null, pending: null };
let log = loadLog();

// ---------------------------------------------------------------- probes

const probes = [
  { id: '1', who: 'A, B', label: '1 Sign in (drive.file)', needs: 'gis', run: probeSignIn },
  { id: '2', who: 'A', label: '2 Create main file + reader file', run: probeCreate },
  { id: '3a', who: 'A', label: '3a Share main file with email as writer', run: () => probeShare('3a', 'fileId', 'writer') },
  { id: '3b', who: 'A', label: '3b Share reader file with email as reader', run: () => probeShare('3b', 'rfileId', 'reader') },
  { id: '4', who: 'B', label: '4 Open by id, before any Picker (expect 404)', run: () => probeOpenById('4') },
  { id: '5', who: 'B', label: '5 Picker pre-selected on main + reader file, then read (expect 200)', run: probePicker },
  { id: '5b', who: 'B', label: '5b Picker without pre-select, "Shared with me" (fallback if 5 shows nothing)', run: probePickerBrowse },
  { id: '6', who: 'B', label: '6 Write main file (expect 200, new headRevisionId)', run: () => probeWrite('6', 'fileId') },
  { id: '7', who: 'B', label: '7 After reload + probe 1: read without Picker (expect 200)', run: () => probeOpenById('7') },
  { id: '8', who: 'B', label: '8 Write reader file (expect 403)', run: () => probeWrite('8', 'rfileId') },
  { id: '9', who: 'A, B', label: "9 Request new token with prompt '' (watch for a popup)", needs: 'gis', run: probeSilentToken },
  { id: '9y', who: 'A, B', label: '9 note: a popup appeared', needs: 'config', run: () => note('9', 'popup appeared') },
  { id: '9n', who: 'A, B', label: '9 note: no popup appeared', needs: 'config', run: () => note('9', 'no popup appeared') },
  { id: '10a', who: 'A', label: '10a Make main file "anyone with the link" reader', run: probeMakePublic },
  { id: '10b', who: 'any', label: '10b Read main file with API key only, no token', needs: 'config', run: probeReadPublic },
  { id: '11', who: 'A', label: '11 Three writes, list revisions, keepForever on the oldest', run: probeRevisions },
  { id: '12a', who: 'A', label: '12a Create folder + one file inside, share folder with email as writer', run: probeFolderCreate },
  { id: '12b', who: 'B', label: '12b List folder children before Picker', run: () => probeFolderList('12b') },
  { id: '12c', who: 'B', label: '12c Picker on the folder, then list children and read the child', run: probeFolderPicker },
];

async function probeSignIn() {
  const t0 = performance.now();
  const r = await requestToken({ prompt: 'select_account' });
  const ms = Math.round(performance.now() - t0);
  if (r.error) return add('1', 'error', { ...r, ms });
  const about = await api('1', 'about.get', 'GET', `${DRIVE}/about`, { query: { fields: 'user(emailAddress,displayName)' }, quiet: true });
  state.account = about.body?.user?.emailAddress ?? null;
  renderAccount();
  add('1', 'ok', {
    account: state.account,
    expires_in: r.expires_in,
    scope: r.scope,
    hasGrantedDriveFile: google.accounts.oauth2.hasGrantedAllScopes(r, SCOPE),
    ms,
    aboutStatus: about.status,
  });
}

async function probeCreate() {
  const ts = new Date().toISOString().replace(/[-:.]/g, '').slice(0, 15);
  for (const [field, suffix] of [['fileId', ''], ['rfileId', '-reader']]) {
    const name = `spike-${ts}${suffix}.texproj`;
    const r = await createFile('2', name, payload(`created ${name}`));
    if (r.body?.id) setField(field, r.body.id);
  }
}

async function probeShare(probe, field, role) {
  const id = need(probe, field);
  const email = $('email').value.trim();
  if (!id) return;
  if (!email) return add(probe, 'skipped', { error: 'Type B\'s email in "Share with email" first.' });
  await api(probe, `permissions.create ${role} -> ${email}`, 'POST', `${DRIVE}/files/${id}/permissions`, {
    query: { sendNotificationEmail: 'false', fields: 'id,type,role,emailAddress' },
    json: { type: 'user', role, emailAddress: email },
  });
}

async function probeOpenById(probe) {
  for (const field of ['fileId', 'rfileId']) {
    const id = $(field).value.trim();
    if (id) await readFile(probe, id, field === 'fileId' ? 'main' : 'reader');
  }
  // What does the app see at all with this token?
  await api(probe, 'files.list (everything this app can see)', 'GET', `${DRIVE}/files`, {
    query: { pageSize: '20', fields: 'files(id,name,mimeType)', q: 'trashed=false' },
  });
}

async function probePicker() {
  const ids = ['fileId', 'rfileId'].map((f) => $(f).value.trim()).filter(Boolean);
  if (!ids.length) return add('5', 'skipped', { error: 'No file ids. Open the link A sent.' });
  const view = new google.picker.DocsView(google.picker.ViewId.DOCS).setFileIds(ids.join(','));
  const docs = await pick('5', view);
  for (const d of docs) await readFile('5', d.id, d.name);
}

async function probePickerBrowse() {
  const view = new google.picker.DocsView(google.picker.ViewId.DOCS).setOwnedByMe(false).setIncludeFolders(true);
  const docs = await pick('5b', view);
  for (const d of docs) if (d.mimeType !== 'application/vnd.google-apps.folder') await readFile('5b', d.id, d.name);
}

async function probeWrite(probe, field) {
  const id = need(probe, field);
  if (!id) return;
  await writeFile(probe, id);
}

async function probeSilentToken() {
  const before = state.token;
  const t0 = performance.now();
  const r = await requestToken({ prompt: '' });
  const ms = Math.round(performance.now() - t0);
  add('9', r.error ? 'error' : 'ok', {
    ...r,
    access_token: undefined,
    ms,
    tokenChanged: !!state.token && state.token !== before,
    hint: 'Click "9 note" to record whether a popup appeared.',
  });
}

async function probeMakePublic() {
  const id = need('10a', 'fileId');
  if (!id) return;
  await api('10a', 'permissions.create anyone reader', 'POST', `${DRIVE}/files/${id}/permissions`, {
    query: { fields: 'id,type,role' },
    json: { type: 'anyone', role: 'reader' },
  });
}

async function probeReadPublic() {
  const id = need('10b', 'fileId');
  if (!id) return;
  const key = state.config.apiKey;
  await api('10b', 'files.get metadata, API key only', 'GET', `${DRIVE}/files/${id}`, { auth: false, query: { key, fields: 'id,name,headRevisionId' } });
  await api('10b', 'files.get alt=media, API key only', 'GET', `${DRIVE}/files/${id}`, { auth: false, query: { key, alt: 'media' }, media: true });
}

async function probeRevisions() {
  const id = need('11', 'fileId');
  if (!id) return;
  for (let i = 1; i <= 3; i++) await writeFile('11', id, `write ${i} of 3`);
  const list = await api('11', 'revisions.list', 'GET', `${DRIVE}/files/${id}/revisions`, {
    query: { fields: 'revisions(id,modifiedTime,keepForever,size,md5Checksum)' },
  });
  const oldest = list.body?.revisions?.[0];
  if (!oldest) return add('11', 'skipped', { error: 'No revisions returned.' });
  await api('11', `revisions.update keepForever=true on ${oldest.id}`, 'PATCH', `${DRIVE}/files/${id}/revisions/${oldest.id}`, {
    query: { fields: 'id,keepForever' },
    json: { keepForever: true },
  });
  await api('11', 'revisions.list after keepForever', 'GET', `${DRIVE}/files/${id}/revisions`, {
    query: { fields: 'revisions(id,modifiedTime,keepForever)' },
  });
}

async function probeFolderCreate() {
  const email = $('email').value.trim();
  if (!email) return add('12a', 'skipped', { error: 'Type B\'s email in "Share with email" first.' });
  const ts = new Date().toISOString().replace(/[-:.]/g, '').slice(0, 15);
  const folder = await api('12a', 'create folder', 'POST', `${DRIVE}/files`, {
    query: { fields: 'id,name,mimeType' },
    json: { name: `spike-folder-${ts}`, mimeType: 'application/vnd.google-apps.folder' },
  });
  const folderId = folder.body?.id;
  if (!folderId) return;
  setField('folderId', folderId);
  const child = await createFile('12a', `spike-${ts}-in-folder.texproj`, payload('child of folder'), [folderId]);
  if (child.body?.id) setField('childId', child.body.id);
  await api('12a', `permissions.create writer on folder -> ${email}`, 'POST', `${DRIVE}/files/${folderId}/permissions`, {
    query: { sendNotificationEmail: 'false', fields: 'id,type,role,emailAddress' },
    json: { type: 'user', role: 'writer', emailAddress: email },
  });
}

async function probeFolderList(probe) {
  const folderId = need(probe, 'folderId');
  if (!folderId) return;
  await api(probe, 'files.get folder', 'GET', `${DRIVE}/files/${folderId}`, { query: { fields: 'id,name,mimeType' } });
  await api(probe, 'files.list children of folder', 'GET', `${DRIVE}/files`, {
    query: { q: `'${folderId}' in parents and trashed=false`, fields: 'files(id,name,mimeType)' },
  });
  const childId = $('childId').value.trim();
  if (childId) await readFile(probe, childId, 'child');
}

async function probeFolderPicker() {
  const folderId = need('12c', 'folderId');
  if (!folderId) return;
  const view = new google.picker.DocsView(google.picker.ViewId.DOCS)
    .setFileIds(folderId)
    .setIncludeFolders(true)
    .setSelectFolderEnabled(true);
  const docs = await pick('12c', view);
  if (!docs.length) return;
  await probeFolderList('12c');
}

function note(probe, text) {
  add(probe, 'note', { observed: text });
}

// ---------------------------------------------------------------- Drive helpers

function payload(text) {
  // Small binary-looking body: 4 magic bytes, then text. Stored as application/octet-stream.
  const head = new Uint8Array([0x89, 0x54, 0x50, 0x0a]);
  const body = new TextEncoder().encode(`${text} | by ${state.account ?? 'unknown'} | ${new Date().toISOString()}`);
  const out = new Uint8Array(head.length + body.length);
  out.set(head);
  out.set(body, head.length);
  return out;
}

async function createFile(probe, name, bytes, parents) {
  const boundary = `spike${Math.random().toString(36).slice(2)}`;
  const meta = { name, mimeType: 'application/octet-stream', ...(parents ? { parents } : {}) };
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n`,
    `--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`,
    bytes,
    `\r\n--${boundary}--`,
  ]);
  return api(probe, `create ${name} (multipart)`, 'POST', `${UPLOAD}/files`, {
    query: { uploadType: 'multipart', fields: FILE_FIELDS },
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    rawBody: body,
  });
}

async function readFile(probe, id, label) {
  await api(probe, `files.get metadata (${label})`, 'GET', `${DRIVE}/files/${id}`, { query: { fields: FILE_FIELDS } });
  await api(probe, `files.get alt=media (${label})`, 'GET', `${DRIVE}/files/${id}`, { query: { alt: 'media' }, media: true });
}

async function writeFile(probe, id, why = 'write') {
  const before = await api(probe, 'files.get headRevisionId before write', 'GET', `${DRIVE}/files/${id}`, {
    query: { fields: 'headRevisionId,version' },
  });
  const r = await api(probe, `files.update media (${why})`, 'PATCH', `${UPLOAD}/files/${id}`, {
    query: { uploadType: 'media', fields: 'id,headRevisionId,version,modifiedTime' },
    headers: { 'Content-Type': 'application/octet-stream' },
    rawBody: payload(why),
  });
  if (r.status === 200) {
    add(probe, 'ok', {
      call: 'compare headRevisionId',
      before: before.body?.headRevisionId,
      after: r.body?.headRevisionId,
      headRevisionChanged: before.body?.headRevisionId !== r.body?.headRevisionId,
      versionBefore: before.body?.version,
      versionAfter: r.body?.version,
    });
  }
  return r;
}

async function api(probe, call, method, url, opts = {}) {
  const { query, json, rawBody, headers = {}, auth = true, media = false, quiet = false } = opts;
  const u = new URL(url);
  for (const [k, v] of Object.entries(query ?? {})) u.searchParams.set(k, v);
  const h = { ...headers };
  if (auth) {
    if (!state.token) {
      const r = { status: 'no-token', body: { error: 'Click probe 1 (Sign in) first.' } };
      if (!quiet) add(probe, r.status, { call, ...r.body });
      return r;
    }
    if (Date.now() > state.tokenExpiresAt) add(probe, 'note', { call, warning: 'token past expires_in; result may be 401' });
    h.Authorization = `Bearer ${state.token}`;
  }
  let body = rawBody;
  if (json) {
    h['Content-Type'] = 'application/json';
    body = JSON.stringify(json);
  }
  let res;
  try {
    res = await fetch(u, { method, headers: h, body });
  } catch (e) {
    const r = { status: 'error', body: { error: String(e) } };
    if (!quiet) add(probe, r.status, { call, ...r.body });
    return r;
  }
  let out;
  if (media && res.ok) {
    const buf = new Uint8Array(await res.arrayBuffer());
    out = { bytes: buf.length, text: new TextDecoder().decode(buf.slice(4)).slice(0, 200) };
  } else {
    const text = await res.text();
    try { out = JSON.parse(text); } catch { out = text.slice(0, 500); }
  }
  const r = { status: res.status, body: out };
  if (!quiet) add(probe, res.status, { call, method, path: u.pathname, response: out });
  return r;
}

// ---------------------------------------------------------------- GIS + Picker

function requestToken(overrides) {
  return new Promise((resolve) => {
    state.pending = resolve;
    try {
      state.tokenClient.requestAccessToken(overrides);
    } catch (e) {
      state.pending = null;
      resolve({ error: String(e) });
    }
  });
}

function onToken(r) {
  if (r && r.access_token) {
    state.token = r.access_token;
    state.tokenExpiresAt = Date.now() + Number(r.expires_in) * 1000;
    renderAccount();
  }
  const p = state.pending;
  state.pending = null;
  p?.({ ...r, access_token: r?.access_token ? '(redacted)' : undefined });
}

function onTokenError(e) {
  const p = state.pending;
  state.pending = null;
  p?.({ error: e?.type ?? 'unknown', message: e?.message });
}

function pick(probe, view) {
  if (!state.token) {
    add(probe, 'no-token', { error: 'Click probe 1 (Sign in) first.' });
    return Promise.resolve([]);
  }
  return new Promise((resolve) => {
    const picker = new google.picker.PickerBuilder()
      .setAppId(state.config.projectNumber)
      .setOAuthToken(state.token)
      .setDeveloperKey(state.config.apiKey)
      .enableFeature(google.picker.Feature.MULTISELECT_ENABLED)
      .addView(view)
      .setCallback((data) => {
        const action = data[google.picker.Response.ACTION];
        if (action === google.picker.Action.PICKED) {
          const docs = (data[google.picker.Response.DOCUMENTS] ?? []).map((d) => ({
            id: d[google.picker.Document.ID],
            name: d[google.picker.Document.NAME],
            mimeType: d[google.picker.Document.MIME_TYPE],
          }));
          add(probe, 'picked', { docs });
          resolve(docs);
        } else if (action === google.picker.Action.CANCEL) {
          add(probe, 'cancel', { note: 'Picker closed without a selection. If the list was empty, say so in the run notes.' });
          resolve([]);
        }
      })
      .build();
    picker.setVisible(true);
  });
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = resolve;
    s.onerror = () => reject(new Error(`failed to load ${src}`));
    document.head.append(s);
  });
}

async function loadGoogle() {
  await Promise.all([loadScript('https://accounts.google.com/gsi/client'), loadScript('https://apis.google.com/js/api.js')]);
  await new Promise((resolve) => gapi.load('picker', resolve));
  state.tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: state.config.clientId,
    scope: SCOPE,
    callback: onToken,
    error_callback: onTokenError,
  });
}

// ---------------------------------------------------------------- log + UI

function add(probe, status, body) {
  const entry = { probe, status, body, at: new Date().toISOString(), account: state.account };
  log.push(entry);
  saveLog();
  renderEntry(entry);
}

function loadLog() {
  try { return JSON.parse(localStorage.getItem(LOG_KEY) ?? '[]'); } catch { return []; }
}

function saveLog() {
  try { localStorage.setItem(LOG_KEY, JSON.stringify(log)); } catch { /* log stays in memory */ }
}

function renderEntry(e) {
  const div = document.createElement('div');
  const cls = typeof e.status === 'number' ? `s${String(e.status)[0]}` : e.status === 'error' || e.status === 'no-token' ? 'serr' : 'snote';
  div.className = `entry ${cls}`;
  div.textContent = `[${e.at}] probe ${e.probe} ${e.account ?? ''} -> ${e.status}\n${JSON.stringify(e.body, null, 1)}`;
  $('log').prepend(div);
}

function renderAccount() {
  $('account').textContent = state.account ?? (state.token ? '(signed in, email unknown)' : 'none');
  $('tokenInfo').textContent = state.token ? `token valid until ${new Date(state.tokenExpiresAt).toLocaleTimeString()}` : '';
}

function need(probe, field) {
  const v = $(field).value.trim();
  if (!v) add(probe, 'skipped', { error: `Field "${field}" is empty.` });
  return v;
}

function setField(field, value) {
  $(field).value = value;
  syncUrl();
}

const URL_FIELDS = { fileId: 'file', rfileId: 'rfile', folderId: 'folder', childId: 'child' };

function syncUrl() {
  const p = new URLSearchParams();
  for (const [field, key] of Object.entries(URL_FIELDS)) {
    const v = $(field).value.trim();
    if (v) p.set(key, v);
  }
  const qs = p.toString();
  history.replaceState(null, '', qs ? `/?${qs}` : '/');
  $('link').textContent = qs ? `${location.origin}/?${qs}` : '(appears after A creates files)';
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

function buildButtons() {
  const box = $('probes');
  for (const p of probes) {
    const row = document.createElement('div');
    row.className = 'probe';
    const who = document.createElement('span');
    who.className = 'who';
    who.textContent = p.who;
    const b = document.createElement('button');
    b.textContent = p.label;
    b.dataset.probe = p.id;
    b.dataset.needs = p.needs ?? 'gis';
    b.disabled = true;
    b.addEventListener('click', async () => {
      b.disabled = true;
      try {
        await p.run();
      } catch (e) {
        add(p.id, 'error', { error: String(e?.message ?? e) });
      } finally {
        b.disabled = false;
      }
    });
    row.append(who, b);
    box.append(row);
  }
}

function enable(level) {
  // level: 'config' (config ok) or 'gis' (config ok and Google scripts loaded)
  for (const b of document.querySelectorAll('button[data-probe]')) {
    if (b.dataset.needs === 'config' || level === 'gis') b.disabled = false;
  }
}

function setStatus(text, cls) {
  const s = $('status');
  s.textContent = text;
  s.className = cls;
}

function validConfig(c) {
  if (!c) return ['config.local.js'];
  const bad = ['clientId', 'apiKey', 'projectNumber'].filter((k) => !c[k] || String(c[k]).startsWith('PASTE_'));
  if (c.projectNumber && !/^\d+$/.test(String(c.projectNumber))) bad.push('projectNumber (digits only)');
  return bad;
}

async function init() {
  buildButtons();
  for (const e of log) renderEntry(e);
  const params = new URLSearchParams(location.search);
  for (const [field, key] of Object.entries(URL_FIELDS)) if (params.get(key)) $(field).value = params.get(key);
  for (const field of Object.keys(URL_FIELDS)) $(field).addEventListener('change', syncUrl);
  syncUrl();
  $('copy').addEventListener('click', async () => {
    const ok = await copy(JSON.stringify(log, null, 2));
    $('copy').textContent = ok ? 'Copied' : 'Copy failed';
    setTimeout(() => { $('copy').textContent = 'Copy results'; }, 1500);
  });
  $('copyLink').addEventListener('click', () => copy($('link').textContent));
  $('clear').addEventListener('click', () => {
    if (!confirm('Clear the log in this browser profile?')) return;
    log = [];
    saveLog();
    $('log').textContent = '';
  });

  const config = (await import('./config.local.js')).default;
  const missing = validConfig(config);
  if (missing.length) {
    setStatus(`config missing: ${missing.join(', ')}. Copy web/config.example.js to web/config.local.js and fill it in (SETUP.md).`, 'missing');
    return;
  }
  state.config = config;
  enable('config');
  setStatus('Config loaded. Loading Google scripts...', '');
  try {
    await loadGoogle();
  } catch (e) {
    setStatus(`Config loaded, but Google scripts failed: ${e.message}`, 'missing');
    return;
  }
  enable('gis');
  setStatus('Ready. Start with probe 1.', 'ok');
}

init();
