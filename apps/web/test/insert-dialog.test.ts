// Which insert dialog is drawn over which file (app/features/visual/insert-dialog.ts): a dialog
// belongs to the file it was opened in. A "render" here is what EditorPane does: it reads the shown
// file, draws the dialog over it, and then says which file it shows. A dialog that stays drawn keeps
// what was typed in it (its fields are its own state); one that is not drawn loses it.
import type { ProjectDocument, ProjectSettings } from '@core/application';
import { createYjsDocuments } from '@lib/collab-yjs';
import { afterEach, describe, expect, it } from 'vitest';
import { dialogOver, shownFileOf, useInsertDialog, type InsertDialogKind } from '../app/features/visual/insert-dialog';

const SETTINGS: ProjectSettings = { name: 'Thesis', mainFile: 'a.tex', engine: 'pdflatex' };

function project() {
  const port = createYjsDocuments();
  const mine = port.create(SETTINGS);
  mine.createText('a.tex', 'A');
  mine.createText('b.tex', 'B');
  return { mine, theirs: port.decode(mine.encode()) };
}

const catchUp = (mine: ProjectDocument, theirs: ProjectDocument): void => mine.applyUpdate(theirs.updateSince(mine.stateVector()));

class Pane {
  active: string | null = 'a.tex';
  readOnly = false;

  constructor(private readonly document: ProjectDocument) {
    this.render();
  }

  /** The dialog drawn, and the one drawn after the effect of that render. */
  render(): [InsertDialogKind | null, InsertDialogKind | null] {
    const file = shownFileOf(this.document, this.document.listFiles(), this.active, { readOnly: this.readOnly, linked: false });
    const drawn = dialogOver(useInsertDialog.getState(), file);
    useInsertDialog.getState().fileShown(file);
    return [drawn, dialogOver(useInsertDialog.getState(), file)];
  }
}

const none = [null, null];
const figure = ['figure', 'figure'];

afterEach(() => {
  useInsertDialog.getState().close();
  useInsertDialog.getState().fileShown(null);
});

describe('the insert dialogs', () => {
  it('opens over the shown file, and closes', () => {
    const pane = new Pane(project().mine);
    useInsertDialog.getState().show('figure');
    expect(pane.render()).toEqual(figure);
    useInsertDialog.getState().close();
    expect(pane.render()).toEqual(none);
  });

  it('its file removed by someone else: not over the next file, nor over the same name made again', () => {
    const { mine, theirs } = project();
    const pane = new Pane(mine);
    useInsertDialog.getState().show('figure');
    expect(pane.render()).toEqual(figure);
    theirs.remove('a.tex');
    catchUp(mine, theirs);
    // The removed file is still the active one for this render; then the next open file is.
    expect(pane.render()).toEqual(none);
    pane.active = 'b.tex';
    expect(pane.render()).toEqual(none);
    theirs.createText('a.tex', 'A again');
    catchUp(mine, theirs);
    pane.active = 'a.tex';
    expect(pane.render()).toEqual(none);
  });

  it('another file shown, and back: it does not come back by itself', () => {
    const pane = new Pane(project().mine);
    useInsertDialog.getState().show('table');
    expect(pane.render()).toEqual(['table', 'table']);
    pane.active = 'b.tex';
    expect(pane.render()).toEqual(none);
    pane.active = 'a.tex';
    expect(pane.render()).toEqual(none);
  });

  it('its file cannot be edited for a while: it stays, with what was typed in it', () => {
    const pane = new Pane(project().mine);
    useInsertDialog.getState().show('figure');
    expect(pane.render()).toEqual(figure);
    pane.readOnly = true;
    expect(pane.render()).toEqual(figure);
    pane.readOnly = false;
    expect(pane.render()).toEqual(figure);
  });

  it('asked for while the file cannot be edited: not opened then, nor later', () => {
    const pane = new Pane(project().mine);
    pane.readOnly = true;
    pane.render();
    useInsertDialog.getState().show('figure');
    expect(pane.render()).toEqual(none);
    pane.readOnly = false;
    expect(pane.render()).toEqual(none);
  });
});
