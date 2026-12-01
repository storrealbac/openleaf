/*
 * AuthPort on Google Identity Services (token model, scope drive.file only),
 * RemoteProjectStorePort on the Drive v3 REST API over fetch, and SharingPort on
 * Drive permissions and Google Picker. The Drive simulator every test runs against
 * is `@lib/storage-gdrive/testing`; the Picker stand-in is `@lib/storage-gdrive/testing/picker`.
 */
export {
  createGoogleAuth,
  DRIVE_FILE_SCOPE,
  DRIVE_INSTALL_SCOPE,
  GOOGLE_SESSION_KEY,
  type GoogleAuth,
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
export { parseOpenWithState, type OpenWithState } from './open-with';
export {
  loadGooglePicker,
  type GooglePickerApi,
  type PickerBuilder,
  type PickerDocsView,
  type PickerInstance,
  type PickerResponse,
} from './picker';
export {
  createDriveSharing,
  PICKER_LOAD_TIMEOUT_MS,
  PICKER_TIMEOUT_MS,
  type DriveSharing,
  type DriveSharingOptions,
} from './sharing';
// M4g Task 6: one person's own data in the app's hidden folder in their Drive.
export { createDrivePersonalRemote, DRIVE_APPDATA_SCOPE, PERSONAL_FILE_NAME, type DrivePersonalRemoteOptions, type PersonalRemoteAuth } from './personal-remote';
