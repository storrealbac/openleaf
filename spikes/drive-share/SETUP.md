# Drive share spike: Google Cloud setup

You do this once, in about 20 to 30 minutes, before running `CHECKLIST.md`. You need two Google accounts. This guide calls them **A** (owns the Cloud project and the test files) and **B** (the collaborator). Personal Gmail accounts are the simplest choice. If B is a company or school account, its admin may block files shared from outside the domain.

At the end you will have three values. You paste them into `web/config.local.js`:

| Value | What it is for | Where you get it |
|---|---|---|
| `clientId` | Lets the page ask Google for a sign-in token | Step 5 |
| `apiKey` | Google Picker needs it. Probe 10 uses it to read a public file without signing in | Step 6 |
| `projectNumber` | Picker's "app id". It ties the files picked in Picker to this app, so the `drive.file` permission applies | Step 2 |

Console page names were checked against Google's docs on 2026-11-29. If a name differs on your screen, use the closest match. The doc links are listed at the end.

## 1. Create a project

1. Open <https://console.cloud.google.com/> and sign in as **A**. If the console asks you to accept terms of service, accept them.
2. Open the **Manage resources** page: <https://console.cloud.google.com/cloud-resource-manager>.
3. Click **Create project**.
4. In **Project name**, type any name you like (4 to 30 characters). The name is only visible to you.
5. In **Parent resource** (or **Location**), leave **No organization**.
6. Click **Create**. Wait about a minute.
7. At the top of the page, open the project picker and select your new project. Every step below must run inside this project.

## 2. Copy the project number

1. Open the **Welcome** page: <https://console.cloud.google.com/welcome>.
2. The project name, **Project number** and **Project ID** are under the "Welcome" heading. Copy the **Project number**. It is digits only, for example `123456789012`. Do not use the project ID, which contains letters.

This is `projectNumber`.

## 3. Turn on the two APIs

1. Go to **Menu (three lines, top left) > APIs & Services > Library**.
2. Search for **Google Drive API**, click it, then click **Enable**.
3. Go back to the Library. Search for **Google Picker API**, click it, then click **Enable**.

## 4. Set up the consent screen (External, Testing)

1. Go to **Menu > Google Auth platform > Branding**.
2. If you see "Google Auth platform not configured yet", click **Get started**:
   - **App information**: type an **App name**, for example `Drive share spike`. For **User support email**, choose A's address. Click **Next**.
   - **Audience**: choose **External**. Click **Next**.
   - **Contact information**: type A's email. Click **Next**.
   - **Finish**: tick **I agree to the Google API Services: User Data Policy**, then click **Continue** and **Create**.
3. Go to **Google Auth platform > Audience**. The **Publishing status** must say **Testing**. Leave it on Testing. Do not click "Publish app".
4. On the same **Audience** page, under **Test users**, click **Add users**. Type **both** A's and B's email addresses, then click **Save**. While the app is in Testing, only listed test users can sign in.
5. Go to **Google Auth platform > Data Access**. Click **Add or remove scopes**. In the filter box, type `drive.file`. Tick the row whose scope is `https://www.googleapis.com/auth/drive.file`. Click **Update**, then **Save**. Do not add any other Drive scope: the spike's question is what `drive.file` alone allows.

Because the app is in Testing and not verified, the sign-in popup will show "Google hasn't verified this app". That is expected. Click **Continue**.

## 5. Create the OAuth client (Web application)

1. Go to **Menu > Google Auth platform > Clients**.
2. Click **Create client**.
3. For **Application type**, choose **Web application**.
4. For **Name**, type any name, for example `spike web client`.
5. Under **Authorized JavaScript origins**, click **Add URI** and type exactly:
   ```
   http://localhost:5173
   ```
   No trailing slash, no path. Use `http`, not `https`.
6. Leave **Authorized redirect URIs** empty. The page uses the popup token flow, which needs no redirect URI.
7. If you see the option "Use this client for an AI-powered agent", leave it unticked.
8. Click **Create**. Copy the **Client ID**. It ends in `.apps.googleusercontent.com`. A web client has no client secret that you need here.

This is `clientId`. A new origin can take a few minutes to start working. If sign-in later says `origin_mismatch` or `invalid_client`, wait five minutes and try again.

## 6. Create and restrict the API key

1. Go to **Menu > APIs & Services > Credentials**.
2. Click **Create credentials > API key**. Copy the key that appears. It starts with `AIza`.
3. Click the key's name in the **API Keys** list to open its settings. (If a dialog offers "Edit API key", that opens the same settings.)
4. Under **Application restrictions**, choose **Websites**. Click **Add**, type `http://localhost:5173/*`, then click **Done**.
5. Under **API restrictions**, choose **Restrict key**. In the list, tick **Google Drive API** and **Google Picker API**. Nothing else.
6. Click **Save**.

This is `apiKey`. If the Picker later shows "The API developer key is invalid", wait five minutes. If it still fails, set **Application restrictions** back to **None**, keep the two API restrictions, save, and write down that you did this.

## 7. Put the values in the page

From the folder `spikes/drive-share/`:

```bash
cp web/config.example.js web/config.local.js
```

Open `web/config.local.js` and replace the three `PASTE_..._HERE` strings with the values from steps 2, 5 and 6. Keep the quotes. `config.local.js` is gitignored, so it will not be committed.

Then start the page:

```bash
pnpm install
pnpm serve
```

Open <http://localhost:5173>. The grey box at the top must say **"Ready. Start with probe 1."** If it says "config missing", it lists the value that is still empty or wrong. Nothing else must use port 5173 while you test.

Keep `pnpm serve` running and go on to `CHECKLIST.md`.

## Cleaning up afterwards (optional)

- In A's Google Drive, delete the files and the folder whose names start with `spike-`.
- In each account, remove the app at <https://myaccount.google.com/connections>.
- To remove everything at once: **Manage resources**, select the project, **Delete**.

## Sources

- Create a project: <https://docs.cloud.google.com/resource-manager/docs/creating-managing-projects>
- Find the project number: <https://docs.cloud.google.com/resource-manager/docs/view-update-projects>
- Enable APIs: <https://developers.google.com/workspace/guides/enable-apis>
- Consent screen, Audience, test users, Data Access: <https://developers.google.com/workspace/guides/configure-oauth-consent>
- OAuth client and API key: <https://developers.google.com/workspace/guides/create-credentials>
- API key restrictions: <https://docs.cloud.google.com/docs/authentication/api-keys>
- Picker needs the Picker API, an API key and the project number as app id: <https://developers.google.com/workspace/drive/picker/guides/web-picker>
