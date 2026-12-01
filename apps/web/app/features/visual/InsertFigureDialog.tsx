import type { DocEntry, ProjectSession } from '@core/application';
import { normalizePath } from '@core/domain';
import { useT } from '@lib/i18n';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  cn,
} from '@lib/ui';
import { FileImage, LoaderCircle, Upload } from 'lucide-react';
import { useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { useWorkspaceStore } from '../../state/workspace';
import { addFiles } from '../file-tree/FileTree';
import { joinPath, parentOf } from '../file-tree/tree';
import {
  DEFAULT_WIDTH,
  MAX_WIDTH,
  MIN_WIDTH,
  PLACEMENTS,
  WIDTH_STEP,
  figureLatex,
  figurePathProblem,
  isFigureFile,
  suggestFigureLabel,
  type Insertion,
  type Placement,
} from './insert-latex';
import { CaptionAndLabel, FieldError, InsertBlocked, NeedsPackage, checkCaption, checkLabel, projectLabels, useCaptionError, useLabelError, useLoadedPackages } from './insert-parts';

/** The folder an uploaded image goes into, unless changed. */
export const DEFAULT_FIGURE_FOLDER = 'figures';

export interface InsertFigureDialogProps {
  session: ProjectSession;
  files: ReadonlyMap<string, DocEntry>;
  /** A URL of a PNG or JPEG of the project for its preview (ProjectImages.urlFor); null: no preview. */
  imageUrl(path: string): string | null;
  /** The file cannot be edited now (a viewer, a linked file): nothing is inserted or uploaded, and that is said. */
  blocked: boolean;
  /** Inserts at the shown editor's cursor (one undo step). */
  onInsert(insertion: Insertion): void;
  /** The dialog has closed (inserted or cancelled): the text takes the focus back. */
  onClosed(): void;
}

/**
 * "Insert figure": the entry point, mounted while it is open (and loadable on
 * demand). Reads the project's images, labels and packages, and uploads into the project as the
 * file tree does (addFiles: a binary file at folder/name; a name that exists is replaced only
 * once confirmed).
 */
export function InsertFigureDialog({ session, files, imageUrl, blocked, onInsert, onClosed }: InsertFigureDialogProps) {
  const [open, setOpen] = useState(true);
  const images = useMemo(
    () =>
      [...files]
        .filter(([path, entry]) => entry.kind === 'binary' && isFigureFile(path))
        .map(([path]) => path)
        .sort()
        .map((path) => ({ path, url: imageUrl(path) })),
    [files, imageUrl],
  );
  const labels = useMemo(() => projectLabels(session), [session]);
  const packages = useLoadedPackages(session, files);
  return (
    <InsertFigureDialogView
      open={open}
      onOpenChange={setOpen}
      onOpenChangeComplete={(o) => {
        if (!o) onClosed();
      }}
      blocked={blocked}
      images={images}
      labels={labels}
      needsGraphicx={!packages.has('graphicx')}
      exists={(path) => files.has(path)}
      upload={async (path, file) => {
        await addFiles(session, parentOf(path), [file]);
        useWorkspaceStore.getState().dropEmptyFoldersWithin([path]);
      }}
      onInsert={(insertion) => {
        onInsert(insertion);
        setOpen(false);
      }}
    />
  );
}

interface InsertFigureDialogViewProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  onOpenChangeComplete?(open: boolean): void;
  blocked: boolean;
  /** The project's images a figure can include, sorted, with a preview URL where there is one. */
  images: readonly { path: string; url: string | null }[];
  /** The project's labels, each with the file that defines it. */
  labels: ReadonlyMap<string, string>;
  /** The project does not load graphicx: said in one line. */
  needsGraphicx: boolean;
  /** A file is at this path already. */
  exists(path: string): boolean;
  /** Adds `file` to the project at `path`; rejects when it could not be added. */
  upload(path: string, file: File): Promise<void>;
  onInsert(insertion: Insertion): void;
}

type UploadProblem = { kind: 'folder' } | { kind: 'name' | 'type' | 'failed'; name: string };

function InsertFigureDialogView(props: InsertFigureDialogViewProps) {
  const t = useT('editor');
  const id = useId();
  const { images, labels } = props;
  const [path, setPath] = useState<string | null>(null);
  const [folder, setFolder] = useState(DEFAULT_FIGURE_FOLDER);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  const [caption, setCaption] = useState('');
  const [typedLabel, setTypedLabel] = useState<string | null>(null);
  const [placement, setPlacement] = useState<readonly Placement[]>(PLACEMENTS);
  const [submitted, setSubmitted] = useState(false);
  const [uploading, setUploading] = useState<string | null>(null);
  const [uploadProblem, setUploadProblem] = useState<UploadProblem | null>(null);
  const [replace, setReplace] = useState<{ path: string; file: File } | null>(null);
  const uploadInput = useRef<HTMLInputElement>(null);
  const captionField = useRef<HTMLInputElement>(null);
  const labelField = useRef<HTMLInputElement>(null);
  const captionError = useCaptionError();
  const labelError = useLabelError();

  const labelSet = useMemo(() => new Set(labels.keys()), [labels]);
  // The label follows the image until the person types one.
  const label = typedLabel ?? (path === null ? '' : suggestFigureLabel(path, labelSet));
  const captionText = captionError(checkCaption(caption));
  const labelText = labelError(checkLabel(label, labels), label);
  const imageText = submitted && path === null ? t('visualInsert.errors.chooseImage') : null;
  const placementText = placement.length === 0 ? t('visualInsert.errors.placement') : null;
  const uploadText =
    uploadProblem === null
      ? null
      : uploadProblem.kind === 'folder'
        ? t('files:validation.invalid')
        : uploadProblem.kind === 'name'
          ? t('visualInsert.errors.uploadName', { name: uploadProblem.name })
          : uploadProblem.kind === 'type'
            ? t('visualInsert.errors.uploadType', { name: uploadProblem.name })
            : t('files:upload.failed', { name: uploadProblem.name });

  const doUpload = (target: string, file: File) => {
    if (props.blocked) return;
    setUploading(file.name);
    props.upload(target, file).then(
      () => {
        setUploading(null);
        setPath(target);
      },
      () => {
        setUploading(null);
        setUploadProblem({ kind: 'failed', name: file.name });
      },
    );
  };

  const chooseFile = (file: File | undefined) => {
    if (!file) return;
    setUploadProblem(null);
    let target: string;
    try {
      const dir = folder.trim().replace(/\/+$/, '');
      target = normalizePath(joinPath(dir === '' ? '' : normalizePath(dir), file.name));
    } catch {
      setUploadProblem({ kind: 'folder' });
      return;
    }
    const problem = figurePathProblem(target);
    if (problem === 'notImage') {
      setUploadProblem({ kind: 'type', name: file.name });
      return;
    }
    if (problem) {
      setUploadProblem(figurePathProblem(parentOf(target) === '' ? 'x.png' : `${parentOf(target)}/x.png`) ? { kind: 'folder' } : { kind: 'name', name: file.name });
      return;
    }
    if (props.exists(target)) {
      setReplace({ path: target, file });
      return;
    }
    doUpload(target, file);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (props.blocked) return;
    setSubmitted(true);
    if (path === null || captionText !== null || labelText !== null || placementText !== null || uploading !== null) {
      // The first field said to be wrong takes the focus.
      const first =
        path === null
          ? document.getElementById(`${id}-image-first`)
          : captionText !== null
            ? captionField.current
            : labelText !== null
              ? labelField.current
              : placementText !== null
                ? document.getElementById(`${id}-placement-h`)
                : null;
      first?.focus();
      return;
    }
    const built = figureLatex({ path, width, caption, label, placement, existingLabels: labelSet });
    if ('refused' in built) return;
    props.onInsert(built);
  };

  return (
    <Dialog open={props.open} onOpenChange={(next) => props.onOpenChange(next)} onOpenChangeComplete={props.onOpenChangeComplete}>
      {/* Closed, the text takes the focus (onOpenChangeComplete), not the button that opened it. */}
      <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-lg" data-slot="insert-figure" closeLabel={t('common:actions.close')} finalFocus={false}>
        <DialogHeader>
          <DialogTitle>{t('visualInsert.figure.title')}</DialogTitle>
          <DialogDescription>{t('visualInsert.figure.description')}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} noValidate className="flex min-w-0 flex-col gap-4">
          {props.needsGraphicx ? <NeedsPackage name="graphicx" /> : null}

          <fieldset className="flex min-w-0 flex-col gap-2" aria-describedby={imageText ? `${id}-image-error` : undefined}>
            <legend className="mb-2 text-sm font-medium">{t('visualInsert.figure.image')}</legend>
            {images.length === 0 ? (
              <p data-slot="insert-no-images" className="rounded-md border px-3 py-2 text-sm text-muted-foreground">
                {t('visualInsert.figure.noImages')}
              </p>
            ) : (
              <div data-slot="insert-images" className="grid max-h-56 grid-cols-2 gap-2 overflow-y-auto p-0.5 sm:grid-cols-3">
                {images.map((image, i) => (
                  <label
                    key={image.path}
                    data-path={image.path}
                    className={cn(
                      'relative flex min-w-0 cursor-pointer flex-col gap-1 rounded-md border p-1.5 text-xs hover:bg-muted/50',
                      'has-[:checked]:border-primary has-[:checked]:bg-primary/5 has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50',
                    )}
                  >
                    <input
                      type="radio"
                      name={`${id}-image`}
                      id={i === 0 ? `${id}-image-first` : undefined}
                      value={image.path}
                      checked={path === image.path}
                      onChange={() => setPath(image.path)}
                      aria-invalid={imageText !== null}
                      className="absolute top-2 left-2 size-4 accent-primary"
                    />
                    {image.url ? (
                      <img src={image.url} alt="" className="h-16 w-full rounded-sm bg-[repeating-conic-gradient(var(--muted)_0%_25%,transparent_0%_50%)] bg-[length:12px_12px] object-contain" />
                    ) : (
                      <span className="flex h-16 w-full items-center justify-center rounded-sm bg-muted/40 text-muted-foreground">
                        <FileImage className="size-6" aria-hidden />
                      </span>
                    )}
                    <span className="truncate" title={image.path}>
                      {image.path}
                    </span>
                  </label>
                ))}
              </div>
            )}
            <FieldError id={`${id}-image-error`}>{imageText}</FieldError>

            <div className="flex flex-wrap items-end gap-2">
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <Label htmlFor={`${id}-folder`}>{t('visualInsert.figure.folder')}</Label>
                <Input
                  id={`${id}-folder`}
                  data-slot="insert-folder"
                  value={folder}
                  onChange={(e) => {
                    setFolder(e.target.value);
                    setUploadProblem(null);
                  }}
                  spellCheck={false}
                  autoComplete="off"
                  className="font-mono"
                  aria-invalid={uploadProblem?.kind === 'folder'}
                  aria-describedby={uploadText ? `${id}-folder-hint ${id}-upload-error` : `${id}-folder-hint`}
                />
              </div>
              <Button type="button" variant="outline" disabled={uploading !== null || props.blocked} data-slot="insert-upload" onClick={() => uploadInput.current?.click()}>
                {uploading !== null ? <LoaderCircle className="animate-spin" aria-hidden /> : <Upload aria-hidden />}
                {t('visualInsert.figure.upload')}
              </Button>
              <input
                ref={uploadInput}
                type="file"
                accept=".png,.jpg,.jpeg,.pdf,image/png,image/jpeg,application/pdf"
                className="sr-only"
                tabIndex={-1}
                aria-hidden
                data-testid="insert-figure-upload-input"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  chooseFile(file);
                }}
              />
            </div>
            <p id={`${id}-folder-hint`} className="text-xs text-muted-foreground">
              {t('visualInsert.figure.folderHint')}
            </p>
            {uploading !== null ? (
              <p role="status" data-slot="insert-uploading" className="text-sm text-muted-foreground">
                {t('files:upload.inProgress', { count: 1 })}
              </p>
            ) : null}
            {uploadText !== null ? (
              <p id={`${id}-upload-error`} role="alert" data-slot="insert-upload-error" className="text-sm text-destructive">
                {uploadText}
              </p>
            ) : null}
          </fieldset>

          <div className="flex min-w-0 flex-col gap-2">
            <Label htmlFor={`${id}-width`}>{t('visualInsert.figure.width')}</Label>
            <div className="flex items-center gap-3">
              <input
                id={`${id}-width`}
                type="range"
                data-slot="insert-width"
                min={MIN_WIDTH}
                max={MAX_WIDTH}
                step={WIDTH_STEP}
                value={width}
                onChange={(e) => setWidth(Number(e.target.value))}
                aria-valuetext={t('visualInsert.figure.widthValue', { percent: width })}
                className="min-w-0 flex-1 accent-primary"
              />
              <output htmlFor={`${id}-width`} className="w-44 shrink-0 text-end text-sm tabular-nums">
                {t('visualInsert.figure.widthValue', { percent: width })}
              </output>
            </div>
          </div>

          <CaptionAndLabel
            id={id}
            caption={caption}
            onCaptionChange={setCaption}
            captionError={captionText}
            label={label}
            onLabelChange={setTypedLabel}
            labelError={labelText}
            labelPlaceholder="fig:…"
            captionRef={captionField}
            labelRef={labelField}
          />

          <fieldset className="flex min-w-0 flex-col gap-2" aria-describedby={placementText ? `${id}-placement-error ${id}-placement-hint` : `${id}-placement-hint`}>
            <legend className="mb-2 text-sm font-medium">{t('visualInsert.figure.placement')}</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {PLACEMENTS.map((p) => (
                <label key={p} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    id={`${id}-placement-${p}`}
                    data-placement={p}
                    checked={placement.includes(p)}
                    onChange={(e) => setPlacement((list) => (e.target.checked ? PLACEMENTS.filter((q) => q === p || list.includes(q)) : list.filter((q) => q !== p)))}
                    aria-invalid={placementText !== null}
                    className="size-4 accent-primary"
                  />
                  {t(`visualInsert.figure.placements.${p}`)}
                </label>
              ))}
            </div>
            <p id={`${id}-placement-hint`} className="text-xs text-muted-foreground">
              {t('visualInsert.figure.placementHint')}
            </p>
            <FieldError id={`${id}-placement-error`}>{placementText}</FieldError>
          </fieldset>

          <InsertBlocked blocked={props.blocked} />
          <DialogFooter>
            <Button type="button" variant="outline" data-slot="insert-cancel" onClick={() => props.onOpenChange(false)}>
              {t('common:actions.cancel')}
            </Button>
            <Button type="submit" data-slot="insert-submit">
              {t('visualInsert.insert')}
            </Button>
          </DialogFooter>
        </form>

        {/* Nested in the dialog, so that the dialog does not make the confirmation inert (both are modal). */}
        <AlertDialog open={replace !== null} onOpenChange={(o) => (o ? null : setReplace(null))}>
          {replace !== null ? (
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle className="break-all">{t('files:upload.replaceTitle', { path: replace.path })}</AlertDialogTitle>
                <AlertDialogDescription>{t('files:upload.replaceBody')}</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>{t('common:actions.cancel')}</AlertDialogCancel>
                <AlertDialogAction
                  onClick={() => {
                    const pending = replace;
                    setReplace(null);
                    doUpload(pending.path, pending.file);
                  }}
                >
                  {t('files:upload.replaceConfirm')}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          ) : null}
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}
