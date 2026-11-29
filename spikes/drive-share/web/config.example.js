// Copy this file to config.local.js (same folder) and fill in the three values.
// config.local.js is gitignored. See ../SETUP.md for where each value comes from.
export default {
  // Google Auth Platform > Clients > your Web application client > "Client ID".
  // Looks like 123456789012-abc...xyz.apps.googleusercontent.com
  clientId: 'PASTE_CLIENT_ID_HERE',

  // APIs & Services > Credentials > API Keys > your key. Starts with "AIza".
  // Used by Google Picker (setDeveloperKey) and by probe 10 (read a public file with no sign-in).
  apiKey: 'PASTE_API_KEY_HERE',

  // Welcome page of the Cloud console, "Project number" (digits only, not the project ID).
  // Passed to Picker's setAppId so the drive.file grant attaches to this app.
  projectNumber: 'PASTE_PROJECT_NUMBER_HERE',
};
