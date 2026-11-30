import type { DocEntry, ProjectSession } from '@core/application';
import { useT } from '@lib/i18n';
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, Label, Switch, cn } from '@lib/ui';
import { useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { BORDERS, MAX_TABLE_SIZE, MIN_TABLE_SIZE, isTableSize, tableLatex, type Borders, type Insertion } from './insert-latex';
import { CaptionAndLabel, FieldError, NeedsPackage, checkCaption, checkLabel, projectLabels, useCaptionError, useLabelError, useLoadedPackages } from './insert-parts';

/** The size picker's grid: rows and columns up to this; larger through the number fields. */
export const GRID_SIZE = 8;
export const DEFAULT_TABLE = { rows: 3, columns: 3 } as const;

export interface InsertTableDialogProps {
  session: ProjectSession;
  files: ReadonlyMap<string, DocEntry>;
  /** Inserts at the shown editor's cursor (one undo step). */
  onInsert(insertion: Insertion): void;
  /** The dialog has closed (inserted or cancelled): the text takes the focus back. */
  onClosed(): void;
}

/** "Insert table" (M4h, Task 8): the entry point, mounted while it is open (and loadable on demand). */
export function InsertTableDialog({ session, files, onInsert, onClosed }: InsertTableDialogProps) {
  const [open, setOpen] = useState(true);
  const labels = useMemo(() => projectLabels(session), [session]);
  const packages = useLoadedPackages(session, files);
  return (
    <InsertTableDialogView
      open={open}
      onOpenChange={setOpen}
      onOpenChangeComplete={(o) => {
        if (!o) onClosed();
      }}
      labels={labels}
      booktabsLoaded={packages.has('booktabs')}
      onInsert={(insertion) => {
        onInsert(insertion);
        setOpen(false);
      }}
    />
  );
}

export interface InsertTableDialogViewProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  onOpenChangeComplete?(open: boolean): void;
  /** The project's labels, each with the file that defines it. */
  labels: ReadonlyMap<string, string>;
  /** The project loads booktabs: no note when its rules are chosen. */
  booktabsLoaded: boolean;
  onInsert(insertion: Insertion): void;
  /** Stories: the fields as they start. */
  initial?: { rows?: string; columns?: string; header?: boolean; borders?: Borders; caption?: string; label?: string };
}

const sizeOf = (value: string): number | null => {
  const n = Number(value.trim());
  return value.trim() !== '' && isTableSize(n) ? n : null;
};

export function InsertTableDialogView(props: InsertTableDialogViewProps) {
  const t = useT('editor');
  const id = useId();
  const { initial, labels } = props;
  const [rows, setRows] = useState(initial?.rows ?? String(DEFAULT_TABLE.rows));
  const [columns, setColumns] = useState(initial?.columns ?? String(DEFAULT_TABLE.columns));
  const [header, setHeader] = useState(initial?.header ?? true);
  const [borders, setBorders] = useState<Borders>(initial?.borders ?? 'none');
  const [caption, setCaption] = useState(initial?.caption ?? '');
  const [label, setLabel] = useState(initial?.label ?? '');
  const [hover, setHover] = useState<{ rows: number; columns: number } | null>(null);
  const rowsField = useRef<HTMLInputElement>(null);
  const columnsField = useRef<HTMLInputElement>(null);
  const captionField = useRef<HTMLInputElement>(null);
  const labelField = useRef<HTMLInputElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const captionError = useCaptionError();
  const labelError = useLabelError();

  const rowCount = sizeOf(rows);
  const columnCount = sizeOf(columns);
  const numberError = t('visualInsert.errors.number', { min: MIN_TABLE_SIZE, max: MAX_TABLE_SIZE });
  const rowsText = rowCount === null ? numberError : null;
  const columnsText = columnCount === null ? numberError : null;
  const captionText = captionError(checkCaption(caption));
  const labelText = labelError(checkLabel(label, labels), label);
  const shown = hover ?? (rowCount !== null && columnCount !== null ? { rows: rowCount, columns: columnCount } : null);

  const pick = (r: number, c: number) => {
    setRows(String(r));
    setColumns(String(c));
  };

  // The grid is one tab stop: the chosen size's cell (or the first); arrows move and choose.
  const current = { rows: Math.min(rowCount ?? 1, GRID_SIZE), columns: Math.min(columnCount ?? 1, GRID_SIZE) };
  const onGridKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const moves: Record<string, [number, number]> = { ArrowRight: [0, 1], ArrowLeft: [0, -1], ArrowDown: [1, 0], ArrowUp: [-1, 0] };
    const move = moves[e.key];
    if (!move) return;
    e.preventDefault();
    const r = Math.min(Math.max(current.rows + move[0], 1), GRID_SIZE);
    const c = Math.min(Math.max(current.columns + move[1], 1), GRID_SIZE);
    pick(r, c);
    setHover(null);
    grid.current?.querySelector<HTMLElement>(`[data-rows="${r}"][data-columns="${c}"]`)?.focus();
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (rowCount === null || columnCount === null || captionText !== null || labelText !== null) {
      const first = rowCount === null ? rowsField.current : columnCount === null ? columnsField.current : captionText !== null ? captionField.current : labelField.current;
      first?.focus();
      return;
    }
    const built = tableLatex({ rows: rowCount, columns: columnCount, header, borders, caption, label, existingLabels: new Set(labels.keys()) });
    if ('refused' in built) return;
    props.onInsert(built);
  };

  return (
    <Dialog open={props.open} onOpenChange={(next) => props.onOpenChange(next)} onOpenChangeComplete={props.onOpenChangeComplete}>
      {/* Closed, the text takes the focus (onOpenChangeComplete), not the button that opened it. */}
      <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-lg" data-slot="insert-table" closeLabel={t('common:actions.close')} finalFocus={false}>
        <DialogHeader>
          <DialogTitle>{t('visualInsert.table.title')}</DialogTitle>
          <DialogDescription>{t('visualInsert.table.description')}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} noValidate className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-wrap items-start gap-4">
            <div className="flex flex-col gap-2">
              <span id={`${id}-grid-label`} className="text-sm font-medium">
                {t('visualInsert.table.size')}
              </span>
              <div
                ref={grid}
                role="group"
                aria-labelledby={`${id}-grid-label`}
                data-slot="insert-table-grid"
                onKeyDown={onGridKey}
                onMouseLeave={() => setHover(null)}
                className="grid w-fit gap-0.5"
                style={{ gridTemplateColumns: `repeat(${GRID_SIZE}, 1.25rem)` }}
              >
                {Array.from({ length: GRID_SIZE * GRID_SIZE }, (_, i) => {
                  const r = Math.floor(i / GRID_SIZE) + 1;
                  const c = (i % GRID_SIZE) + 1;
                  const inside = shown !== null && r <= shown.rows && c <= shown.columns;
                  const chosen = r === rowCount && c === columnCount;
                  return (
                    <button
                      key={i}
                      type="button"
                      data-rows={r}
                      data-columns={c}
                      aria-label={t('visualInsert.table.sizeCell', { rows: r, columns: c })}
                      aria-pressed={chosen}
                      tabIndex={r === current.rows && c === current.columns ? 0 : -1}
                      onMouseEnter={() => setHover({ rows: r, columns: c })}
                      onFocus={() => setHover(null)}
                      onClick={() => pick(r, c)}
                      className={cn(
                        'size-5 rounded-[3px] border outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
                        inside ? 'border-primary bg-primary/25' : 'border-border bg-background hover:bg-muted',
                      )}
                    />
                  );
                })}
              </div>
              <p aria-live="polite" data-slot="insert-table-size" className="text-xs text-muted-foreground tabular-nums">
                {shown ? t('visualInsert.table.sizeCell', { rows: shown.rows, columns: shown.columns }) : ' '}
              </p>
            </div>
            <div className="flex min-w-32 flex-1 flex-col gap-3">
              <div className="flex flex-col gap-2">
                <Label htmlFor={`${id}-rows`}>{t('visualInsert.table.rows')}</Label>
                <Input
                  ref={rowsField}
                  id={`${id}-rows`}
                  type="number"
                  inputMode="numeric"
                  min={MIN_TABLE_SIZE}
                  max={MAX_TABLE_SIZE}
                  step={1}
                  data-slot="insert-rows"
                  value={rows}
                  onChange={(e) => setRows(e.target.value)}
                  aria-invalid={rowsText !== null}
                  aria-describedby={rowsText ? `${id}-rows-error` : undefined}
                />
                <FieldError id={`${id}-rows-error`}>{rowsText}</FieldError>
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor={`${id}-columns`}>{t('visualInsert.table.columns')}</Label>
                <Input
                  ref={columnsField}
                  id={`${id}-columns`}
                  type="number"
                  inputMode="numeric"
                  min={MIN_TABLE_SIZE}
                  max={MAX_TABLE_SIZE}
                  step={1}
                  data-slot="insert-columns"
                  value={columns}
                  onChange={(e) => setColumns(e.target.value)}
                  aria-invalid={columnsText !== null}
                  aria-describedby={columnsText ? `${id}-columns-error` : undefined}
                />
                <FieldError id={`${id}-columns-error`}>{columnsText}</FieldError>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between gap-4">
            <span id={`${id}-header-label`} className="text-sm font-medium">
              {t('visualInsert.table.header')}
            </span>
            <Switch checked={header} onCheckedChange={(on: boolean) => setHeader(on)} aria-labelledby={`${id}-header-label`} data-slot="insert-header" />
          </div>

          <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className="mb-2 text-sm font-medium">{t('visualInsert.table.borders')}</legend>
            {BORDERS.map((b) => (
              <label key={b} className="flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name={`${id}-borders`}
                  value={b}
                  data-borders={b}
                  checked={borders === b}
                  onChange={() => setBorders(b)}
                  className="size-4 accent-primary"
                />
                {t(`visualInsert.table.bordersChoice.${b}`)}
              </label>
            ))}
            {borders === 'booktabs' && !props.booktabsLoaded ? <NeedsPackage name="booktabs" /> : null}
          </fieldset>

          <CaptionAndLabel
            id={id}
            caption={caption}
            onCaptionChange={setCaption}
            captionError={captionText}
            label={label}
            onLabelChange={setLabel}
            labelError={labelText}
            labelPlaceholder="tab:…"
            captionRef={captionField}
            labelRef={labelField}
          />

          <DialogFooter>
            <Button type="button" variant="outline" data-slot="insert-cancel" onClick={() => props.onOpenChange(false)}>
              {t('common:actions.cancel')}
            </Button>
            <Button type="submit" data-slot="insert-submit">
              {t('visualInsert.insert')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
