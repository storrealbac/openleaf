import type { App, Ports } from '../index';
import type { FinalSync } from '../features/drive-sync/api';
import { isSpellLanguage } from '../features/spelling/spell-check-port';
import { importZip, storedProject } from '../shared/project-storage/import-export';
import { openSession } from './project-session';
import { AppProjectList, rejoinProject } from '../features/project-list/project-list';
import { AppPersonalSync } from '../features/personal-sync/personal-sync';
import { listRemoteProjects, remoteProjectOpener, runFinalSync } from '../features/drive-sync/sync';

/** Characters LaTeX treats specially, and how to write them as text. */
const LATEX_ESCAPES: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  $: '\\$',
  '&': '\\&',
  '#': '\\#',
  '%': '\\%',
  _: '\\_',
  '^': '\\textasciicircum{}',
  '~': '\\textasciitilde{}',
};

/** The main.tex of a blank project: the project name as the title, no other prose. */
export function blankMainTex(name: string): string {
  const title = name.replace(/[\\{}$&#%_^~]/g, (c) => LATEX_ESCAPES[c] ?? c);
  return ['\\documentclass{article}', `\\title{${title}}`, '\\begin{document}', '\\maketitle', '', '\\end{document}', ''].join('\n');
}

/**
 * A composition left out a port (or set it to undefined), its store has no read marks, its personal sync store has
 * no update, or its spellLanguage is no SpellLanguage. `missing` names each one, in the order of Ports; nothing was built and no port was called.
 */
export class MissingPortError extends Error {
  override readonly name = 'MissingPortError';
  constructor(readonly missing: readonly string[]) {
    const why = missing.includes('spellLanguage') ? ' (spellLanguage must be one of SPELL_LANGUAGES)' : '';
    super(`createApp: the composition does not pass ${missing.length === 1 ? 'this port' : 'these ports'}: ${missing.join(', ')}${why}`);
  }
}

/** The members of Ports that must be there, in their order. personalRemote is required as a key and may be null. */
const REQUIRED_PORTS = [
  'compiler', 'store', 'documents', 'archive', 'crypto', 'auth', 'remote', 'transport', 'sharing', 'references', 'newId', 'now',
  'spellCheck', 'personalWords', 'spellLanguage', 'organization', 'chats', 'personalRemote', 'personalSyncStore',
] as const satisfies readonly (keyof Ports)[];

/**
 * The ports that are missing or unusable, read without calling any of them. A composition in JavaScript, or one cast
 * past the type checker, would otherwise fail later and somewhere else, after the app had started to work.
 */
function missingPorts(ports: Ports): string[] {
  const given = ports as Partial<Record<keyof Ports, unknown>>;
  const missing: string[] = [];
  for (const name of REQUIRED_PORTS) {
    const value = given[name];
    if (value === undefined || (value === null && name !== 'personalRemote')) {
      missing.push(name);
      continue;
    }
    if (name === 'store') {
      const store = value as Partial<Record<'readMark' | 'setReadMark', unknown>>;
      if (typeof store.readMark !== 'function') missing.push('store.readMark');
      if (typeof store.setReadMark !== 'function') missing.push('store.setReadMark');
    }
    // Without update, every save of the sync's choice fails inside a promise nobody awaits: on or off is never stored.
    if (name === 'personalSyncStore' && typeof (value as Partial<Record<'update', unknown>>).update !== 'function') {
      missing.push('personalSyncStore.update');
    }
    if (name === 'spellLanguage' && !isSpellLanguage(value)) missing.push(name);
  }
  return missing;
}

export function createApp(ports: Ports): App {
  const missing = missingPorts(ports);
  if (missing.length > 0) throw new MissingPortError(missing);
  const openRemoteProject = remoteProjectOpener(ports);
  let lastRuns = 0;
  const counted = async (run: Promise<unknown>): Promise<void> => {
    lastRuns++;
    try {
      await run;
    } finally {
      lastRuns--;
    }
  };
  const finalSync = (last: FinalSync): Promise<void> => counted(runFinalSync(ports, last));
  const projects = new AppProjectList(ports, openRemoteProject, finalSync);
  /** Runs an action that adds or removes a project, then tells the project list's listeners. */
  const changing = async <T>(run: Promise<T>): Promise<T> => {
    const result = await run;
    projects.emit();
    return result;
  };
  return {
    auth: ports.auth,

    projects,

    createFromTemplate: (name, zip) => projects.createFromTemplate(name, zip),

    references: ports.references,

    listProjects: () => ports.store.list(),

    createProject: (name) => changing(createBlank(ports, name)),

    importZip: (name, zip) => changing(importZip(ports, name, zip)),

    removeProject: (id) => changing(ports.store.remove(id).then(() => undefined)),

    openProject: (id) => openSession(ports, id, { linkStored: () => projects.emit(), finalSync, waits: (run) => void counted(run).catch(() => {}) }),

    lastRunsInFlight: () => lastRuns,

    listRemoteProjects: () => listRemoteProjects(ports),

    // Opened on purpose (share link, "Open with", the picker): a project this person had left is listed again.
    openRemoteProject: (remoteId) => changing(openRemoteProject(remoteId).then(async (id) => (await rejoinProject(ports, remoteId), id))),

    requestRemoteAccess: (remoteId, signal) => ports.sharing.requestAccess(remoteId, signal),

    personalSync: new AppPersonalSync(ports),
  };
}

/** A blank project with a main.tex, on this device. */
async function createBlank(ports: Ports, name: string): Promise<string> {
  const doc = ports.documents.create({ name, mainFile: 'main.tex', engine: 'pdflatex' });
  try {
    doc.createText('main.tex', blankMainTex(name));
    const id = ports.newId();
    await ports.store.save(storedProject(ports, id, doc, new Map(), new Map(), []));
    return id;
  } finally {
    doc.destroy();
  }
}
