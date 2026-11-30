import { PROJECT_DOCUMENT_LIVE_CASES, projectDocumentContract } from '@core/application/testing';
import { createYjsDocuments } from '../src/index';

// M3b Task 4 implements updates and presence and removes this mark.
projectDocumentContract(() => createYjsDocuments(), { expectedFailures: PROJECT_DOCUMENT_LIVE_CASES });
