import { useT } from '@lib/i18n';
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, Label, Skeleton, cn } from '@lib/ui';
import { ArrowLeft, CircleAlert, FileText, LoaderCircle, Scale } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { MAX_PROJECT_NAME_LENGTH, ProjectNameError, projectNameProblem } from '@core/application';
import { useServices } from '../../composition/services';
import { CATEGORIES, type TemplateCatalog, type TemplateCategory, type TemplateRecord } from './catalog';

type Listing = { status: 'loading' } | { status: 'failed' } | { status: 'ready'; templates: readonly TemplateRecord[] };

/** A template's translated name or description (keys `projects:templates.items.<id>.<field>`); its id when none is written yet. */
function useTemplateText(): (id: string, field: 'name' | 'description') => string {
  const t = useT('projects');
  return (id, field) => t(`templates.items.${id}.${field}` as 'templates.items.article.name', { defaultValue: field === 'name' ? id : '' });
}

export interface TemplateGalleryProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  catalog: TemplateCatalog;
  /** Starts on this template's name step (stories). */
  initialTemplate?: string;
  /** Where focus goes when the gallery closes (base-ui's finalFocus). */
  finalFocus?: true | (() => HTMLElement | null);
}

/**
 * "New project → From a template": the gallery. Categories, a card per template
 * (its first page, what it uses, and that it is free of any condition); choosing
 * one asks for the project's name, creates the project from the template's zip
 * through app.createFromTemplate, and opens it.
 */
export function TemplateGallery({ open, onOpenChange, catalog, initialTemplate, finalFocus = true }: TemplateGalleryProps) {
  const t = useT('projects');
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        closeLabel={t('common:actions.close')}
        finalFocus={finalFocus}
        data-slot="template-gallery"
        className="flex max-h-[min(52rem,calc(100svh-2rem))] flex-col gap-4 sm:max-w-5xl"
      >
        {open ? <Gallery catalog={catalog} initialTemplate={initialTemplate} onCancel={() => onOpenChange(false)} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function Gallery({ catalog, initialTemplate, onCancel }: { catalog: TemplateCatalog; initialTemplate?: string | undefined; onCancel(): void }) {
  const t = useT('projects');
  const text = useTemplateText();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ attempt: number; listing: Listing } | null>(null);
  const listing: Listing = result !== null && result.attempt === attempt ? result.listing : { status: 'loading' };
  const [category, setCategory] = useState<TemplateCategory | null>(null);
  const [chosen, setChosen] = useState<string | null>(initialTemplate ?? null);
  const backTo = useRef<string | null>(null);
  const grid = useRef<HTMLUListElement>(null);

  useEffect(() => {
    let live = true;
    catalog.list().then(
      (templates) => live && setResult({ attempt, listing: { status: 'ready', templates } }),
      () => live && setResult({ attempt, listing: { status: 'failed' } }),
    );
    return () => {
      live = false;
    };
  }, [catalog, attempt]);

  // Back from the name step: focus returns to the card that was chosen.
  useEffect(() => {
    if (chosen !== null || backTo.current === null) return;
    const id = backTo.current;
    backTo.current = null;
    grid.current?.querySelector<HTMLElement>(`[data-template="${CSS.escape(id)}"] button`)?.focus();
  }, [chosen]);

  const record = listing.status === 'ready' && chosen !== null ? (listing.templates.find((r) => r.id === chosen) ?? null) : null;
  if (record) {
    return (
      <NameStep
        record={record}
        catalog={catalog}
        onBack={() => {
          backTo.current = record.id;
          setChosen(null);
        }}
      />
    );
  }

  const present = listing.status === 'ready' ? CATEGORIES.filter((c) => listing.templates.some((r) => r.category === c)) : [];
  const shown = listing.status === 'ready' ? listing.templates.filter((r) => category === null || r.category === category) : [];

  return (
    <>
      <DialogHeader className="pe-8">
        <DialogTitle>{t('templates.title')}</DialogTitle>
        <DialogDescription>{t('templates.subtitle')}</DialogDescription>
      </DialogHeader>
      {listing.status === 'ready' && present.length > 1 ? (
        <div role="group" aria-label={t('templates.categoriesLabel')} className="flex flex-wrap gap-1.5">
          <CategoryButton pressed={category === null} onClick={() => setCategory(null)}>
            {t('templates.allCategories')}
          </CategoryButton>
          {present.map((c) => (
            <CategoryButton key={c} pressed={category === c} onClick={() => setCategory(c)}>
              {t(`templates.categories.${c}`)}
            </CategoryButton>
          ))}
        </div>
      ) : null}
      <div className="-mx-4 min-h-0 flex-1 overflow-y-auto px-4 pb-1" data-slot="template-grid">
        {listing.status === 'loading' ? (
          <div role="status" aria-label={t('templates.loading')} className="grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="flex flex-col gap-2">
                <Skeleton className="aspect-[480/679] w-full" />
                <Skeleton className="h-4 w-2/3" />
                <Skeleton className="h-10 w-full" />
              </div>
            ))}
          </div>
        ) : listing.status === 'failed' ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
            <CircleAlert className="size-4 shrink-0" aria-hidden />
            <p className="min-w-0 flex-1 basis-56">{t('templates.failed')}</p>
            <Button size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>
              {t('common:actions.retry')}
            </Button>
          </div>
        ) : shown.length === 0 ? (
          <p className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">{t('templates.none')}</p>
        ) : (
          <ul ref={grid} aria-label={t('templates.listLabel')} className="grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-4">
            {shown.map((r) => (
              <li key={r.id} data-template={r.id} className="flex min-w-0 flex-col gap-2 rounded-xl border bg-card p-3">
                <TemplateImage src={catalog.imageUrl(r.id)} alt={t('templates.image', { name: text(r.id, 'name') })} />
                <h3 className="truncate text-sm font-semibold" title={text(r.id, 'name')}>
                  {text(r.id, 'name')}
                </h3>
                <p className="line-clamp-3 text-xs text-muted-foreground">{text(r.id, 'description')}</p>
                <p className="flex flex-wrap items-center gap-1 text-xs">
                  <span className="text-muted-foreground">{t('templates.uses')}</span>
                  {r.uses.map((u) => (
                    <code key={u} className="rounded bg-muted px-1 py-px font-mono text-[0.7rem]">
                      {u}
                    </code>
                  ))}
                </p>
                <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
                  <Scale className="mt-px size-3.5 shrink-0" aria-hidden />
                  <span>{t('templates.free')}</span>
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-auto"
                  aria-label={t('templates.useNamed', { name: text(r.id, 'name') })}
                  onClick={() => setChosen(r.id)}
                >
                  {t('templates.use')}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onCancel}>
          {t('common:actions.cancel')}
        </Button>
      </DialogFooter>
    </>
  );
}

function CategoryButton({ pressed, onClick, children }: { pressed: boolean; onClick(): void; children: string }) {
  return (
    <Button size="sm" variant={pressed ? 'secondary' : 'ghost'} aria-pressed={pressed} onClick={onClick} className={cn(pressed && 'font-semibold')}>
      {children}
    </Button>
  );
}

/** The template's first page, at a fixed aspect ratio (the grid does not move while it loads); a plain page when the image is missing. */
function TemplateImage({ src, alt }: { src: string; alt: string }) {
  const [missing, setMissing] = useState(false);
  return (
    <div className="flex aspect-[480/679] w-full items-start justify-center overflow-hidden rounded-md border bg-white">
      {missing ? (
        <span className="flex size-full items-center justify-center text-neutral-500" role="img" aria-label={alt}>
          <FileText className="size-8" aria-hidden />
        </span>
      ) : (
        <img src={src} alt={alt} width={480} height={679} decoding="async" className="h-full w-full object-contain object-top" onError={() => setMissing(true)} />
      )}
    </div>
  );
}

function NameStep({ record, catalog, onBack }: { record: TemplateRecord; catalog: TemplateCatalog; onBack(): void }) {
  const t = useT('projects');
  const text = useTemplateText();
  const { app } = useServices();
  const navigate = useNavigate();
  const id = useId();
  const [name, setName] = useState(() => text(record.id, 'name'));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (projectNameProblem(name) !== null) {
      setError(name.trim() === '' ? t('new.nameRequired') : t('names.invalid', { max: MAX_PROJECT_NAME_LENGTH }));
      return;
    }
    setBusy(true);
    try {
      const zip = await catalog.zip(record.id);
      const created = await app.createFromTemplate(name.trim(), zip);
      void navigate(`/p/${created}`);
    } catch (failure) {
      setBusy(false);
      setError(failure instanceof ProjectNameError ? t('names.invalid', { max: MAX_PROJECT_NAME_LENGTH }) : t('templates.createFailed'));
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4" data-slot="template-name-step" data-template={record.id}>
      <DialogHeader className="pe-8">
        <DialogTitle>{t('templates.nameTitle', { name: text(record.id, 'name') })}</DialogTitle>
        <DialogDescription>{t('templates.free')}</DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-2">
        <Label htmlFor={id}>{t('new.nameLabel')}</Label>
        <Input
          id={id}
          value={name}
          autoFocus
          maxLength={MAX_PROJECT_NAME_LENGTH * 2}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => {
            setName(e.target.value);
            setError(null);
          }}
          aria-invalid={error !== null}
          aria-describedby={error ? `${id}-error` : undefined}
        />
        {error ? (
          <p id={`${id}-error`} role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onBack} disabled={busy}>
          <ArrowLeft aria-hidden />
          {t('templates.back')}
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? <LoaderCircle className="animate-spin" aria-hidden /> : null}
          {t('new.submit')}
        </Button>
      </DialogFooter>
    </form>
  );
}
