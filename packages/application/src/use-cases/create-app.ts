import type { App, Ports } from '../index';
import { importZip, storedProject } from './import-export';
import { openSession } from './project-session';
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
  return {
    auth: ports.auth,

    references: ports.references,

    listProjects: () => ports.store.list(),

    async createProject(name) {
      const doc = ports.documents.create({ name, mainFile: 'main.tex', engine: 'pdflatex' });
      try {
        doc.createText('main.tex', blankMainTex(name));
        const id = ports.newId();
        await ports.store.save(storedProject(ports, id, doc, new Map(), new Map(), []));
        return id;
      } finally {
        doc.destroy();
      }
    },

    importZip: (name, zip) => importZip(ports, name, zip),

    removeProject: (id) => ports.store.remove(id),

    openProject: (id) => openSession(ports, id),

    listRemoteProjects: () => listRemoteProjects(ports),

    openRemoteProject,

    requestRemoteAccess: (remoteId) => ports.sharing.requestAccess(remoteId),
  };
}
