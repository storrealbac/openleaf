/*
 * AuthPort on Google Identity Services (token model, scope drive.file only) and
 * RemoteProjectStorePort on the Drive v3 REST API over fetch. The Drive simulator
 * every test runs against is `@lib/storage-gdrive/testing`.
 */
export {
  createGoogleAuth,
  DRIVE_FILE_SCOPE,
  type GoogleAuthOptions,
  type GoogleIdentity,
  type GoogleTokenClientConfig,
  type GoogleTokenRequestOverrides,
  type GoogleTokenResponse,
} from './auth';
export {
  createDriveStore,
  fileName,
  GOOGLE_API_ORIGIN,
  PROJECT_APP_PROPERTIES,
  PROJECT_EXTENSION,
  PROJECT_MIME_TYPE,
  SIMPLE_UPLOAD_MAX_BYTES,
  type DriveStoreOptions,
} from './drive';
export type { FetchLike } from './http';
