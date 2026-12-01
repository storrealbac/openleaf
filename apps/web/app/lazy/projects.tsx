// The projects page's parts that load the first time they are opened (apps/web/CODE-SPLITTING.md).
import type { ComponentProps } from 'react';
import type { DeleteTagDialog as DeleteTagDialogComponent, TagDialog as TagDialogComponent } from '../features/projects/TagDialogs';
import type { TemplateGallery as TemplateGalleryComponent } from '../features/templates/TemplateGallery';
import { feature, Lazy } from './feature';

export const templateGalleryPart = feature('template-gallery', () => import('../features/templates/TemplateGallery'));

export function TemplateGallery(props: ComponentProps<typeof TemplateGalleryComponent>) {
  return (
    <Lazy part={templateGalleryPart} wanted={props.open} wait="overlay" onClose={() => props.onOpenChange(false)}>
      {(m) => <m.TemplateGallery {...props} />}
    </Lazy>
  );
}

export const tagDialogsPart = feature('tag-dialogs', () => import('../features/projects/TagDialogs'));

export function TagDialog(props: ComponentProps<typeof TagDialogComponent>) {
  return (
    <Lazy part={tagDialogsPart} wanted={props.state !== null} wait="overlay" onClose={props.onClose}>
      {(m) => <m.TagDialog {...props} />}
    </Lazy>
  );
}

export function DeleteTagDialog(props: ComponentProps<typeof DeleteTagDialogComponent>) {
  return (
    <Lazy part={tagDialogsPart} wanted={props.tag !== null} wait="overlay" onClose={props.onClose}>
      {(m) => <m.DeleteTagDialog {...props} />}
    </Lazy>
  );
}
