// The projects page's parts that load the first time they are opened (apps/web/CODE-SPLITTING.md).
import type { ComponentProps } from 'react';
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
