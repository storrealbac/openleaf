import { beforeEach, describe, expect, it } from 'vitest';
import { DriveSimulator, type SimAccount } from '../testing/simulator';

// The simulator's sharing rules on their own, through raw HTTP: several accounts, permissions per
// file, the per-account app grant of drive.file, capabilities, and the four permission calls.

const ADA: SimAccount = { email: 'ada@example.test', name: 'Ada Lovelace' };
const BOB: SimAccount = { email: 'bob@example.test', name: 'Bob Babbage' };
const CY: SimAccount = { email: 'cy@example.test', name: null };
const enc = new TextEncoder();
const utf8 = (s: string): Uint8Array<ArrayBuffer> => enc.encode(s) as Uint8Array<ArrayBuffer>;
const PERM_FIELDS = 'id,type,emailAddress,displayName,role';

let sim: DriveSimulator;
let ada: string;
let bob: string;
let cy: string;

beforeEach(() => {
  sim = new DriveSimulator();
  ada = sim.issueToken(ADA);
  bob = sim.issueToken(BOB);
  cy = sim.issueToken(CY);
});

function call(token: string, method: string, path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return sim.fetch(`${sim.origin}${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
}

async function json(res: Response): Promise<Record<string, unknown>> {
  return JSON.parse(await res.text()) as Record<string, unknown>;
}

async function reason(res: Response): Promise<string | undefined> {
  const error = (await json(res))['error'] as { errors?: { reason?: string }[] } | undefined;
  return error?.errors?.[0]?.reason;
}

/** A file Ada created with the app: owned by Ada, granted to the app for Ada only. */
function adaFile(): string {
  return sim.seedFile({ name: 'P.texproj', bytes: utf8('p'), owner: ADA.email }).id;
}

/** permissions.create; `notify` null leaves sendNotificationEmail out. */
const invite = (token: string, id: string, email: string, role: string, notify: 'true' | 'false' | null = 'true') =>
  call(token, 'POST', `/drive/v3/files/${id}/permissions?${notify === null ? '' : `sendNotificationEmail=${notify}&`}fields=${PERM_FIELDS}`, { type: 'user', role, emailAddress: email });

describe('DriveSimulator: accounts and tokens', () => {
  it('maps tokens to accounts by prefix or pattern, so several browser contexts are several accounts', async () => {
    const s = new DriveSimulator({ acceptTokenPattern: /^fake-token-\d+$/ });
    s.addTokenPrefix('ada-token-', ADA);
    s.addTokenPattern(/^bob-token-\d+$/, BOB);
    const who = async (t: string) => {
      const res = await s.fetch(`${s.origin}/drive/v3/about?fields=user(emailAddress,displayName)`, { headers: { Authorization: `Bearer ${t}` } });
      return res.status === 200 ? ((await json(res))['user'] as Record<string, unknown>)['emailAddress'] : res.status;
    };
    expect(await who('ada-token-1')).toBe(ADA.email);
    expect(await who('ada-token-27')).toBe(ADA.email);
    expect(await who('bob-token-1')).toBe(BOB.email);
    expect(await who('bob-token-x')).toBe(401);
    expect(await who('fake-token-3')).toBe(ADA.email);
    expect(await who('cy-token-1')).toBe(401);
  });

  it('gives each account a stable permission id, the same in about.get and in permission lists', async () => {
    const id = adaFile();
    const about = await json(await call(ada, 'GET', '/drive/v3/about?fields=user(permissionId)'));
    const list = await json(await call(ada, 'GET', `/drive/v3/files/${id}/permissions?fields=permissions(id,emailAddress)`));
    expect(list['permissions']).toEqual([{ id: (about['user'] as Record<string, unknown>)['permissionId'], emailAddress: ADA.email }]);
    expect(sim.permissionIdFor(ADA.email)).toBe((about['user'] as Record<string, unknown>)['permissionId']);
    expect(sim.permissionIdFor(BOB.email)).not.toBe(sim.permissionIdFor(ADA.email));
    expect(sim.permissionIdFor(ADA.email)).not.toContain('ada');
  });
});

describe('DriveSimulator: drive.file is granted per account and per file', () => {
  it('a file shared with an account answers 404 to the app until that account approves it, then 200; a reader\'s write is 403', async () => {
    const id = adaFile();
    expect((await invite(ada, id, BOB.email, 'reader')).status).toBe(200);
    for (const path of [`/drive/v3/files/${id}`, `/drive/v3/files/${id}?alt=media`, `/drive/v3/files/${id}/permissions`]) {
      expect((await call(bob, 'GET', path)).status, path).toBe(404);
    }
    const listed = await json(await call(bob, 'GET', '/drive/v3/files?fields=files(id)'));
    expect(listed['files']).toEqual([]);

    expect(sim.approve(id, BOB.email)).toBe(true);
    expect((await call(bob, 'GET', `/drive/v3/files/${id}?alt=media`)).status).toBe(200);
    expect((await json(await call(bob, 'GET', '/drive/v3/files?fields=files(id)')))['files']).toEqual([{ id }]);
    const write = await sim.fetch(`${sim.origin}/upload/drive/v3/files/${id}?uploadType=media`, { method: 'PATCH', headers: { Authorization: `Bearer ${bob}` }, body: 'x' });
    expect(write.status).toBe(403);
    expect(await reason(write)).toBe('insufficientFilePermissions');
    expect(sim.file(id)?.bytes).toEqual(utf8('p'));
    // Ada's own grant is untouched by Bob's.
    expect(sim.file(id)?.grantedTo.sort()).toEqual([ADA.email, BOB.email]);
  });

  it('approval needs access: an account the file is not shared with cannot approve it', async () => {
    const id = adaFile();
    expect(sim.approve(id, CY.email)).toBe(false);
    expect((await call(cy, 'GET', `/drive/v3/files/${id}`)).status).toBe(404);
    expect(sim.approveWithToken(cy, id)).toBe('no-access');
    expect(sim.approveWithToken('nonsense', id)).toBe('bad-token');
    expect(sim.approveWithToken(ada, 'no-such-file')).toBe('no-access');
    sim.setRole(id, CY.email, 'writer');
    expect(sim.approveWithToken(cy, id)).toBe('granted');
    expect((await call(cy, 'GET', `/drive/v3/files/${id}`)).status).toBe(200);
  });

  it('the grant outlives the account\'s access, as in Drive: removed and shared again, it reads at once', async () => {
    const id = adaFile();
    sim.setRole(id, BOB.email, 'writer');
    sim.approve(id, BOB.email);
    sim.setRole(id, BOB.email, null);
    expect((await call(bob, 'GET', `/drive/v3/files/${id}`)).status).toBe(404);
    sim.setRole(id, BOB.email, 'reader');
    expect((await call(bob, 'GET', `/drive/v3/files/${id}`)).status).toBe(200);
    sim.revokeAppGrant(id, BOB.email);
    expect((await call(bob, 'GET', `/drive/v3/files/${id}`)).status).toBe(404);
    expect((await call(ada, 'GET', `/drive/v3/files/${id}`)).status).toBe(200);
  });

  it('opening a file from Drive\'s "Open with" grants it like an approval', async () => {
    const id = adaFile();
    sim.setRole(id, BOB.email, 'writer');
    expect(sim.openWith(id, BOB.email)).toBe(true);
    expect((await call(bob, 'GET', `/drive/v3/files/${id}`)).status).toBe(200);
  });
});

describe('DriveSimulator: capabilities and owners', () => {
  it('answers capabilities per account: owner and writer can edit, commenter and reader cannot; canShare follows writersCanShare', async () => {
    const id = adaFile();
    for (const [email, role] of [[BOB.email, 'writer'], [CY.email, 'commenter']] as const) {
      sim.setRole(id, email, role);
      sim.approve(id, email);
    }
    const caps = async (token: string) =>
      (await json(await call(token, 'GET', `/drive/v3/files/${id}?fields=capabilities(canEdit,canShare,canModifyContent,canComment)`)))['capabilities'];
    expect(await caps(ada)).toEqual({ canEdit: true, canShare: true, canModifyContent: true, canComment: true });
    expect(await caps(bob)).toEqual({ canEdit: true, canShare: true, canModifyContent: true, canComment: true });
    expect(await caps(cy)).toEqual({ canEdit: false, canShare: false, canModifyContent: false, canComment: true });
    sim.setRole(id, CY.email, 'reader');
    expect(await caps(cy)).toEqual({ canEdit: false, canShare: false, canModifyContent: false, canComment: false });
    sim.setWritersCanShare(id, false);
    expect(await caps(bob)).toMatchObject({ canEdit: true, canShare: false });
    expect((await json(await call(bob, 'GET', `/drive/v3/files/${id}?fields=writersCanShare`)))).toEqual({ writersCanShare: false });
  });

  it('answers owners and ownedByMe; files.list carries capabilities too', async () => {
    const id = adaFile();
    sim.setRole(id, BOB.email, 'reader');
    sim.approve(id, BOB.email);
    const got = await json(await call(bob, 'GET', `/drive/v3/files/${id}?fields=ownedByMe,owners(emailAddress,displayName,permissionId,me)`));
    expect(got).toEqual({ ownedByMe: false, owners: [{ emailAddress: ADA.email, displayName: ADA.name, permissionId: sim.permissionIdFor(ADA.email), me: false }] });
    const list = await json(await call(bob, 'GET', '/drive/v3/files?fields=files(id,capabilities(canEdit))'));
    expect(list['files']).toEqual([{ id, capabilities: { canEdit: false } }]);
    expect((await call(bob, 'GET', `/drive/v3/files/${id}?fields=capabilities(nope)`)).status).toBe(400);
  });

  it('setOwner moves ownership the way Drive does: the old owner becomes a writer', async () => {
    const id = adaFile();
    sim.setOwner(id, BOB.email);
    expect(sim.file(id)?.owner).toBe(BOB.email);
    expect(sim.permissionsOf(id).map((p) => [p.email, p.role]).sort()).toEqual([[ADA.email, 'writer'], [BOB.email, 'owner']]);
  });
});

describe('DriveSimulator: permissions.list', () => {
  it('lists the permissions to an owner or writer, with default fields kind, id, type and role', async () => {
    const id = adaFile();
    sim.setRole(id, BOB.email, 'writer');
    sim.approve(id, BOB.email);
    const plain = await json(await call(bob, 'GET', `/drive/v3/files/${id}/permissions`));
    expect(plain['kind']).toBe('drive#permissionList');
    const perms = plain['permissions'] as Record<string, unknown>[];
    expect(perms.map((p) => Object.keys(p).sort())).toEqual([['id', 'kind', 'role', 'type'], ['id', 'kind', 'role', 'type']]);
    const full = await json(await call(bob, 'GET', `/drive/v3/files/${id}/permissions?fields=permissions(${PERM_FIELDS})`));
    expect(full['permissions']).toEqual([
      { id: sim.permissionIdFor(ADA.email), type: 'user', emailAddress: ADA.email, displayName: ADA.name, role: 'owner' },
      { id: sim.permissionIdFor(BOB.email), type: 'user', emailAddress: BOB.email, displayName: BOB.name, role: 'writer' },
    ]);
  });

  it('answers 403 insufficientFilePermissions to a commenter or reader ("Can access detailed file permissions: No")', async () => {
    const id = adaFile();
    for (const role of ['reader', 'commenter'] as const) {
      sim.setRole(id, BOB.email, role);
      sim.approve(id, BOB.email);
      const res = await call(bob, 'GET', `/drive/v3/files/${id}/permissions`);
      expect(res.status, role).toBe(403);
      expect(await reason(res)).toBe('insufficientFilePermissions');
    }
  });

  it('pages at most 100 per answer and follows pageToken; rejects a bad pageSize, pageToken or field', async () => {
    const id = adaFile();
    for (let i = 0; i < 150; i++) sim.setRole(id, `p${i}@example.test`, 'reader');
    const first = await json(await call(ada, 'GET', `/drive/v3/files/${id}/permissions?pageSize=500&fields=nextPageToken,permissions(id)`));
    expect((first['permissions'] as unknown[]).length).toBe(100);
    const token = first['nextPageToken'] as string;
    const second = await json(await call(ada, 'GET', `/drive/v3/files/${id}/permissions?pageToken=${token}&fields=nextPageToken,permissions(id)`));
    expect((second['permissions'] as unknown[]).length).toBe(51);
    expect(second['nextPageToken']).toBeUndefined();
    expect((await call(ada, 'GET', `/drive/v3/files/${id}/permissions?pageSize=0`)).status).toBe(400);
    expect((await call(ada, 'GET', `/drive/v3/files/${id}/permissions?pageToken=zz`)).status).toBe(400);
    expect((await call(ada, 'GET', `/drive/v3/files/${id}/permissions?fields=permissions(colour)`)).status).toBe(400);
    expect((await call(ada, 'GET', `/drive/v3/files/${id}/permissions?bogus=1`)).status).toBe(400);
  });
});

describe('DriveSimulator: permissions.create', () => {
  it('shares with an account, records Google\'s notification email, and answers the new permission', async () => {
    const id = adaFile();
    const res = await invite(ada, id, BOB.email, 'writer');
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ id: sim.permissionIdFor(BOB.email), type: 'user', emailAddress: BOB.email, displayName: BOB.name, role: 'writer' });
    expect(sim.notifications).toEqual([{ fileId: id, from: ADA.email, to: BOB.email, role: 'writer' }]);
    // sendNotificationEmail defaults to true for users; false sends none.
    await invite(ada, id, CY.email, 'reader', null);
    await invite(ada, id, 'dee@example.test', 'reader', 'false');
    expect(sim.notifications.map((n) => n.to)).toEqual([BOB.email, CY.email]);
    expect(sim.permissionsOf(id).map((p) => [p.email, p.role])).toEqual([[ADA.email, 'owner'], [BOB.email, 'writer'], [CY.email, 'reader'], ['dee@example.test', 'reader']]);
  });

  it('sharing again with a listed account changes its role and keeps its id', async () => {
    const id = adaFile();
    const a = await json(await invite(ada, id, BOB.email, 'reader'));
    const b = await json(await invite(ada, id, BOB.email.toUpperCase(), 'writer'));
    expect(b['id']).toBe(a['id']);
    expect(sim.permissionsOf(id).map((p) => [p.email, p.role])).toEqual([[ADA.email, 'owner'], [BOB.email, 'writer']]);
  });

  it('is strict: unknown fields, roles, types and addresses that are not addresses are 400; nothing changes', async () => {
    const id = adaFile();
    const post = (body: unknown, query = '') => call(ada, 'POST', `/drive/v3/files/${id}/permissions${query}`, body);
    expect((await post({ type: 'user', role: 'boss', emailAddress: BOB.email })).status).toBe(400);
    expect((await post({ type: 'person', role: 'reader', emailAddress: BOB.email })).status).toBe(400);
    expect((await post({ type: 'user', role: 'reader' })).status).toBe(400);
    expect((await post({ type: 'user', role: 'reader', emailAddress: 'bob' })).status).toBe(400);
    expect((await post({ type: 'user', role: 'reader', emailAddress: 'bob@' })).status).toBe(400);
    expect((await post({ type: 'user', role: 'reader', emailAddress: BOB.email, colour: 'red' })).status).toBe(400);
    expect((await post({ type: 'user', role: 'reader', emailAddress: BOB.email, id: 'x' })).status).toBe(403);
    expect((await post({ type: 'user', role: 'reader', emailAddress: BOB.email }, '?sendNotificationEmail=maybe')).status).toBe(400);
    expect((await post({ type: 'user', role: 'reader', emailAddress: BOB.email }, '?bogus=1')).status).toBe(400);
    const owner = await post({ type: 'user', role: 'owner', emailAddress: BOB.email });
    expect(owner.status).toBe(403);
    expect((await post({ type: 'user', role: 'organizer', emailAddress: BOB.email })).status).toBe(400);
    const r = await call(ada, 'POST', `/drive/v3/files/${id}/permissions`);
    expect(r.status).toBe(400);
    expect(sim.permissionsOf(id)).toHaveLength(1);
    expect(sim.notifications).toEqual([]);
  });

  it('a writer may share while writersCanShare is on (Drive\'s default); off, or a reader or commenter: 403', async () => {
    const id = adaFile();
    sim.setRole(id, BOB.email, 'writer');
    sim.approve(id, BOB.email);
    expect((await invite(bob, id, CY.email, 'reader')).status).toBe(200);
    sim.setWritersCanShare(id, false);
    const denied = await invite(bob, id, 'dee@example.test', 'reader');
    expect(denied.status).toBe(403);
    expect(await reason(denied)).toBe('insufficientFilePermissions');
    sim.setWritersCanShare(id, true);
    for (const role of ['reader', 'commenter'] as const) {
      sim.setRole(id, BOB.email, role);
      expect((await invite(bob, id, 'dee@example.test', 'reader')).status, role).toBe(403);
    }
    expect(sim.permissionsOf(id).map((p) => p.email)).not.toContain('dee@example.test');
  });

  it('answers 404 for a file the account has not approved, even when it is the owner\'s permission list', async () => {
    const id = sim.seedFile({ name: 'X', bytes: utf8('x'), owner: ADA.email, appGranted: false }).id;
    expect((await invite(ada, id, BOB.email, 'reader')).status).toBe(404);
    expect((await invite(ada, 'nope', BOB.email, 'reader')).status).toBe(404);
  });
});

describe('DriveSimulator: permissions.update and delete', () => {
  it('changes a role with patch semantics and answers the permission; removes one with 204', async () => {
    const id = adaFile();
    await invite(ada, id, BOB.email, 'reader');
    const pid = sim.permissionIdFor(BOB.email);
    const up = await call(ada, 'PATCH', `/drive/v3/files/${id}/permissions/${pid}?fields=id,role,emailAddress`, { role: 'writer' });
    expect(up.status).toBe(200);
    expect(await json(up)).toEqual({ id: pid, role: 'writer', emailAddress: BOB.email });
    expect((await call(ada, 'PATCH', `/drive/v3/files/${id}/permissions/${pid}`, { role: 'commenter' })).status).toBe(200);
    expect(sim.permissionsOf(id).find((p) => p.email === BOB.email)?.role).toBe('commenter');
    const del = await call(ada, 'DELETE', `/drive/v3/files/${id}/permissions/${pid}`);
    expect(del.status).toBe(204);
    expect(sim.permissionsOf(id).map((p) => p.email)).toEqual([ADA.email]);
  });

  it('is strict on update: only role may change, to a role that exists; an unknown permission is 404', async () => {
    const id = adaFile();
    await invite(ada, id, BOB.email, 'reader');
    const pid = sim.permissionIdFor(BOB.email);
    const patch = (body: unknown, p = pid) => call(ada, 'PATCH', `/drive/v3/files/${id}/permissions/${p}`, body);
    expect((await patch({ role: 'boss' })).status).toBe(400);
    expect((await patch({ role: 'reader', colour: 'red' })).status).toBe(400);
    expect((await patch({ emailAddress: CY.email })).status).toBe(403);
    const missing = await patch({ role: 'writer' }, 'no-such-person');
    expect(missing.status).toBe(404);
    expect(await reason(missing)).toBe('notFound');
    expect((await call(ada, 'DELETE', `/drive/v3/files/${id}/permissions/no-such-person`)).status).toBe(404);
    expect(sim.permissionsOf(id).find((p) => p.email === BOB.email)?.role).toBe('reader');
  });

  it('the owner\'s permission cannot be downgraded or removed: 403', async () => {
    const id = adaFile();
    const owner = sim.permissionIdFor(ADA.email);
    expect((await call(ada, 'PATCH', `/drive/v3/files/${id}/permissions/${owner}`, { role: 'reader' })).status).toBe(403);
    expect((await call(ada, 'DELETE', `/drive/v3/files/${id}/permissions/${owner}`)).status).toBe(403);
    sim.setRole(id, BOB.email, 'writer');
    sim.approve(id, BOB.email);
    expect((await call(bob, 'DELETE', `/drive/v3/files/${id}/permissions/${owner}`)).status).toBe(403);
    expect(sim.file(id)?.owner).toBe(ADA.email);
    expect(sim.permissionsOf(id).find((p) => p.email === ADA.email)?.role).toBe('owner');
  });

  it('a writer may change and remove others while writersCanShare is on; a reader may not', async () => {
    const id = adaFile();
    sim.setRole(id, BOB.email, 'writer');
    sim.setRole(id, CY.email, 'reader');
    sim.approve(id, BOB.email);
    sim.approve(id, CY.email);
    const cyPid = sim.permissionIdFor(CY.email);
    const bobPid = sim.permissionIdFor(BOB.email);
    expect((await call(cy, 'PATCH', `/drive/v3/files/${id}/permissions/${bobPid}`, { role: 'reader' })).status).toBe(403);
    expect((await call(cy, 'DELETE', `/drive/v3/files/${id}/permissions/${bobPid}`)).status).toBe(403);
    expect((await call(bob, 'PATCH', `/drive/v3/files/${id}/permissions/${cyPid}`, { role: 'writer' })).status).toBe(200);
    sim.setWritersCanShare(id, false);
    expect((await call(bob, 'DELETE', `/drive/v3/files/${id}/permissions/${cyPid}`)).status).toBe(403);
    sim.setWritersCanShare(id, true);
    expect((await call(bob, 'DELETE', `/drive/v3/files/${id}/permissions/${cyPid}`)).status).toBe(204);
    // Removed: the file answers 404 to Cy's app again.
    expect((await call(cy, 'GET', `/drive/v3/files/${id}`)).status).toBe(404);
  });

  it('logs permission requests like every other request, and the failure switches apply to them', async () => {
    const id = adaFile();
    sim.requests.length = 0;
    await invite(ada, id, BOB.email, 'reader');
    expect(sim.requests.map((r) => [r.method, r.path, r.status])).toEqual([['POST', `/drive/v3/files/${id}/permissions`, 200]]);
    sim.rejectTokens(true);
    expect((await call(ada, 'GET', `/drive/v3/files/${id}/permissions`)).status).toBe(401);
    sim.rejectTokens(false);
    sim.setDown(true);
    await expect(call(ada, 'GET', `/drive/v3/files/${id}/permissions`)).rejects.toThrow(TypeError);
  });

  it('reset forgets permissions, grants, notifications and the token patterns added since, not those it was made with', async () => {
    sim = new DriveSimulator({ tokenAccounts: [{ prefix: 'ada-token-', account: ADA }] });
    ada = sim.issueToken(ADA);
    sim.addTokenPrefix('bob-token-', BOB);
    const id = adaFile();
    await invite(ada, id, BOB.email, 'reader');
    sim.reset();
    expect(sim.allFiles()).toEqual([]);
    expect(sim.notifications).toEqual([]);
    const about = (t: string) => sim.fetch(`${sim.origin}/drive/v3/about?fields=user(emailAddress)`, { headers: { Authorization: `Bearer ${t}` } });
    expect((await about('bob-token-1')).status).toBe(401);
    expect((await about('ada-token-1')).status).toBe(200);
  });
});

describe('DriveSimulator: the owner and the trash, by account (M4g)', () => {
  /** Ada's file, shared with Bob as a writer and picked by him. */
  function sharedWithBob(): string {
    const id = adaFile();
    sim.setRole(id, BOB.email, 'writer');
    sim.approve(id, BOB.email);
    return id;
  }
  const OWNER_FIELDS = 'id,owners(displayName,me),ownedByMe';

  it('answers owners(displayName,me) and ownedByMe according to who asks, in files.get and files.list', async () => {
    const id = sharedWithBob();
    expect(await json(await call(ada, 'GET', `/drive/v3/files/${id}?fields=${OWNER_FIELDS}`))).toEqual({ id, owners: [{ displayName: ADA.name, me: true }], ownedByMe: true });
    expect(await json(await call(bob, 'GET', `/drive/v3/files/${id}?fields=${OWNER_FIELDS}`))).toEqual({ id, owners: [{ displayName: ADA.name, me: false }], ownedByMe: false });
    expect((await json(await call(bob, 'GET', `/drive/v3/files?fields=files(${OWNER_FIELDS})`)))['files']).toEqual([{ id, owners: [{ displayName: ADA.name, me: false }], ownedByMe: false }]);
    // The owner is the account that created the file.
    const created = await sim.fetch(`${sim.origin}/upload/drive/v3/files?uploadType=media&fields=id,ownedByMe,owners(displayName)`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${bob}`, 'Content-Type': 'application/octet-stream' },
      body: utf8('b'),
    });
    expect(await json(created)).toMatchObject({ ownedByMe: true, owners: [{ displayName: BOB.name }] });
  });

  it('refuses trashed: true from a writer who is not the owner with 403 insufficientFilePermissions, changing nothing', async () => {
    const id = sharedWithBob();
    const res = await call(bob, 'PATCH', `/drive/v3/files/${id}?fields=id`, { trashed: true });
    expect(res.status).toBe(403);
    const error = (await json(res))['error'] as { code: number; errors: { reason: string; message: string }[] };
    expect(error.code).toBe(403);
    expect(error.errors[0]).toMatchObject({ reason: 'insufficientFilePermissions', message: `The user does not have sufficient permissions for file ${id}.` });
    expect(sim.file(id)?.trashed).toBe(false);
    expect((await call(ada, 'PATCH', `/drive/v3/files/${id}?fields=id,trashed`, { trashed: true })).status).toBe(200);
    expect(sim.file(id)?.trashed).toBe(true);
  });

  it("leaves a trashed file visible to collaborators, as Drive does (in the owner's trash), and out of a trashed = false listing", async () => {
    const id = sharedWithBob();
    expect((await call(ada, 'PATCH', `/drive/v3/files/${id}?fields=id`, { trashed: true })).status).toBe(200);
    expect(await json(await call(bob, 'GET', `/drive/v3/files/${id}?fields=id,trashed`))).toEqual({ id, trashed: true });
    expect((await call(bob, 'GET', `/drive/v3/files/${id}?alt=media`)).status).toBe(200);
    const q = encodeURIComponent('trashed = false');
    expect((await json(await call(bob, 'GET', `/drive/v3/files?q=${q}&fields=files(id)`)))['files']).toEqual([]);
    expect((await json(await call(bob, 'GET', '/drive/v3/files?fields=files(id,trashed)')))['files']).toEqual([{ id, trashed: true }]);
  });

  it('does not implement files.delete (501): the adapter never calls it', async () => {
    const id = adaFile();
    expect((await call(ada, 'DELETE', `/drive/v3/files/${id}`)).status).toBe(501);
    expect(sim.file(id)).not.toBeNull();
  });
});
