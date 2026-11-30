import { archiveContract } from '@core/application/testing';
import { createZipArchive } from '../src/index';

archiveContract(() => createZipArchive());
