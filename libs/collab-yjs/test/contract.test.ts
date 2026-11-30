import { PROJECT_DOCUMENT_VERSION_CASES, projectDocumentContract } from '@core/application/testing';
import { createYjsDocuments } from '../src/index';

// Versions and merge are stubs until M2 Task 4, which removes this mark.
projectDocumentContract(() => createYjsDocuments(), { expectedFailures: PROJECT_DOCUMENT_VERSION_CASES });
