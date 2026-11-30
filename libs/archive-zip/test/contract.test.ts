import { ARCHIVE_GZIP_CASES, archiveContract } from '@core/application/testing';
import { createZipArchive } from '../src/index';

archiveContract(() => createZipArchive(), { expectedFailures: ARCHIVE_GZIP_CASES.filter((c) => !c.includes('throws')) }); // M4d Task 2 implements gunzip and inflate
