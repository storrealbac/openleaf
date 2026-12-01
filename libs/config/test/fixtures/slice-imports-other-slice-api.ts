import type { ProjectReferences } from '../references/api';
import type { BibFormat } from '../references/reference-source-port';
import type { ProjectDocument } from '../../shared/ports/project-document';
import { ReadOnlyProjectError } from '../../shared/errors';
import type { Snapshot } from '@core/domain';

export type Fixture = [ProjectReferences, BibFormat, ProjectDocument, Snapshot, ReadOnlyProjectError];
