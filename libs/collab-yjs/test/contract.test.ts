import { projectDocumentContract } from '@core/application/testing';
import { createYjsDocuments } from '../src/index';

projectDocumentContract(() => createYjsDocuments());
