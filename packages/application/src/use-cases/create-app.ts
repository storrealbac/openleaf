import type { App, Ports } from '../index';
import { importZip, storedProject } from './import-export';
import { openSession } from './project-session';
import { AppProjectList } from './project-list';
import { listRemoteProjects, remoteProjectOpener } from './sync';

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

export function createApp(ports: Ports): App {
  const openRemoteProject = remoteProjectOpener(ports);
  const projects = new AppProjectList(ports, openRemoteProject);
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

    removeProject: (id) => changing(ports.store.remove(id)),

    openProject: (id) => openSession(ports, id),

    listRemoteProjects: () => listRemoteProjects(ports),

    openRemoteProject: (remoteId) => changing(openRemoteProject(remoteId)),

    requestRemoteAccess: (remoteId) => ports.sharing.requestAccess(remoteId),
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
