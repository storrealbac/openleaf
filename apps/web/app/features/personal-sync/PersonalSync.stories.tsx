import type { SpellingState } from '@core/application';
import { FakePersonalRemote, MemoryPersonalSyncStore } from '@core/application/fakes';
import { TAG_COLORS, withTag } from '@core/domain';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { fakeServices } from '../../composition/selftest';
import type { Services } from '../../composition/services';
import { EditorSettingsDialog } from '../editor-aids/EditorSettingsDialog';
import { DEFAULT_EDITOR_SETTINGS } from '../editor-aids/settings';
import { ProjectsScreen } from '../projects/ProjectsScreen';
import { STORY_ACCOUNT, STORY_NOW, storyDrive, withApp } from '../story-support';
import { storyCatalog } from '../templates/story-catalog';
import { PersonalSyncView } from './PersonalSyncSetting';
import type { PersonalSyncShown } from './model';

// The switch "Keep my tags and my words in my Google Drive" (M4g, Task 6) in every state, in
// both places it is shown: the dashboard's side list (narrow, under the tags) and the editor
// settings (beside "My words"). First each state of the view, both places side by side; then
// the switch wired to the app: synced and turned on in the dashboard, declined by the Google
// account, signed out, and in the editor settings. Assertions use data attributes, not text,
// since every story also runs in Spanish, German and French.

interface Args {
  shown: PersonalSyncShown;
  signedIn?: boolean;
}

/** One state of the view, as the dashboard shows it (13rem wide) and as the editor settings show it. */
function BothPlaces({ shown, signedIn = true }: Args) {
  return (
    <div className="flex flex-wrap items-start gap-8 p-4">
      <div className="w-52" data-frame="dashboard">
        <PersonalSyncView place="dashboard" shown={shown} signedIn={signedIn} onTurnOn={() => undefined} onTurnOff={() => undefined} timeZone="UTC" />
      </div>
      <div className="w-[30rem] max-w-full" data-frame="editor">
        <PersonalSyncView place="editor" shown={shown} signedIn={signedIn} onTurnOn={() => undefined} onTurnOff={() => undefined} timeZone="UTC" />
      </div>
    </div>
  );
}

const meta = {
  title: 'App/Personal sync',
  tags: ['feature'],
  parameters: { layout: 'fullscreen' },
  decorators: [withApp({ path: '/projects' })],
  render: (args: Args) => <BothPlaces {...args} />,
} satisfies Meta<Args>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Both places show `kind`, with the switch on or off and enabled or not. */
function expectBoth(kind: string, on: boolean, enabled: boolean) {
  return async ({ canvasElement }: { canvasElement: HTMLElement }) => {
    const parts = canvasElement.querySelectorAll<HTMLElement>('[data-slot="personal-sync"]');
    await expect(parts.length).toBe(2);
    for (const part of parts) {
      await expect(part).toHaveAttribute('data-status', kind);
      const control = within(part).getByRole('switch');
      await expect(control).toHaveAttribute('aria-checked', on ? 'true' : 'false');
      if (enabled) await expect(control).not.toHaveAttribute('data-disabled');
      else await expect(control).toHaveAttribute('data-disabled');
      await expect(part.querySelector('[data-slot="personal-sync-status"]')?.textContent?.trim()).not.toBe('');
    }
  };
}

const retryCount = (canvasElement: HTMLElement) => canvasElement.querySelectorAll('[data-slot="personal-sync-retry"]').length;

/** Signed out of Google: the switch is disabled and says that signing in comes first. Nothing opens. */
export const NeedsSignIn: Story = {
  args: { shown: { kind: 'needs-sign-in' }, signedIn: false },
  play: expectBoth('needs-sign-in', false, false),
};

/** Signed in, off: the tags and words stay on this device. */
export const Off: Story = {
  args: { shown: { kind: 'off' } },
  play: expectBoth('off', false, true),
};

/** Just turned off here: nothing was deleted, here or in Drive. */
export const TurnedOff: Story = {
  args: { shown: { kind: 'turned-off' } },
  play: expectBoth('turned-off', false, true),
};

/** Google's window is open, asking for the one more permission. */
export const Asking: Story = {
  args: { shown: { kind: 'asking' } },
  play: expectBoth('asking', true, false),
};

/** A sync runs. */
export const Syncing: Story = {
  args: { shown: { kind: 'syncing' } },
  play: async (context) => {
    await expectBoth('syncing', true, true)(context);
    // While on, it says what turning it off does.
    await expect(context.canvasElement.querySelectorAll('[data-slot="personal-sync-off-note"]').length).toBe(2);
  },
};

/** In sync, with when (shown in UTC here, so the picture does not depend on the machine). */
export const Synced: Story = {
  args: { shown: { kind: 'synced', at: STORY_NOW - 3 * 60_000 } },
  play: async (context) => {
    await expectBoth('synced', true, true)(context);
    for (const part of context.canvasElement.querySelectorAll('[data-slot="personal-sync"]')) await expect(part).toHaveAttribute('data-synced-at', String(STORY_NOW - 3 * 60_000));
  },
};

/** Signed out, or Drive unreachable, while on: it syncs when it can, nothing is lost. */
export const Offline: Story = {
  args: { shown: { kind: 'offline' }, signedIn: false },
  play: expectBoth('offline', true, true),
};

/** The permission was declined: everything keeps working here, and "Try again". */
export const Declined: Story = {
  args: { shown: { kind: 'declined' } },
  play: async (context) => {
    await expectBoth('declined', false, true)(context);
    await expect(retryCount(context.canvasElement)).toBe(2);
  },
};

/** Drive's file is from a newer version of the app: it was left untouched. */
export const NewerApp: Story = {
  args: { shown: { kind: 'error', reason: 'newer-app' } },
  play: async (context) => {
    await expectBoth('error', true, true)(context);
    for (const part of context.canvasElement.querySelectorAll('[data-slot="personal-sync"]')) await expect(part).toHaveAttribute('data-reason', 'newer-app');
  },
};

/** The user's Drive is full. */
export const DriveFull: Story = {
  args: { shown: { kind: 'error', reason: 'remote-full' } },
  play: async (context) => {
    await expectBoth('error', true, true)(context);
    for (const part of context.canvasElement.querySelectorAll('[data-slot="personal-sync"]')) await expect(part).toHaveAttribute('data-reason', 'remote-full');
  },
};

/** Any other failure: everything is kept on this device, and "Try again". */
export const OtherError: Story = {
  args: { shown: { kind: 'error', reason: 'other' } },
  play: async (context) => {
    await expectBoth('error', true, true)(context);
    await expect(retryCount(context.canvasElement)).toBe(2);
  },
};

// --- wired to the app ---

interface Wired {
  services: Services;
  remote: FakePersonalRemote;
  store: MemoryPersonalSyncStore;
}

/**
 * A signed-in (or not) story account with two projects and a tag, and the personal sync's
 * ports: the remote on that account (declining when asked to), the device's record as given.
 */
async function wired(options: { signedIn?: boolean; choice?: 'on' | 'off' | 'declined'; declines?: boolean; granted?: boolean } = {}): Promise<Wired> {
  const google = storyDrive({ signedIn: options.signedIn ?? true });
  const remote = new FakePersonalRemote({ auth: google.auth, granted: options.granted ?? false });
  if (options.declines) remote.cloud.declines.add(STORY_ACCOUNT.email.toLowerCase());
  const store = new MemoryPersonalSyncStore();
  if (options.choice && options.choice !== 'off') store.record = { choice: options.choice, base: null, account: null, syncedAt: null };
  const services = fakeServices({ runs: [] }, () => STORY_NOW, google, undefined, undefined, { personalRemote: remote, personalSyncStore: store });
  await services.app.createProject('Thesis: Habits of the Heron');
  await services.app.createProject('Lecture notes');
  await services.app.projects.organize((o) => withTag(o, { name: 'Thesis', color: TAG_COLORS[6] ?? '' }, 'tag-thesis'));
  return { services, remote, store };
}

const part = (canvasElement: HTMLElement): HTMLElement => {
  const el = canvasElement.ownerDocument.body.querySelector<HTMLElement>('[data-slot="personal-sync"]');
  if (!el) throw new Error('no personal sync switch');
  return el;
};

const dashboard = () => <ProjectsScreen now={() => STORY_NOW} templates={storyCatalog()} />;

/** In the dashboard, under the tags: on, and in sync. */
export const DashboardSynced: Story = {
  args: { shown: { kind: 'off' } },
  loaders: [() => wired({ choice: 'on', granted: true })],
  render: dashboard,
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(part(canvasElement)).toHaveAttribute('data-status', 'synced'));
    await expect(part(canvasElement)).toHaveAttribute('data-place', 'dashboard');
    await expect(within(part(canvasElement)).getByRole('switch')).toHaveAttribute('aria-checked', 'true');
    // Under the tags: after the side list.
    const side = canvasElement.querySelector('[data-slot="side-list"]');
    await expect(side?.compareDocumentPosition(part(canvasElement)) ?? 0).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  },
};

/** In the dashboard: turned on with one click; Google is asked once, then it syncs. */
export const DashboardTurnOn: Story = {
  args: { shown: { kind: 'off' } },
  loaders: [() => wired()],
  render: dashboard,
  play: async ({ canvasElement, loaded }) => {
    const { remote } = loaded as Wired;
    await waitFor(() => expect(part(canvasElement)).toHaveAttribute('data-status', 'off'));
    await userEvent.click(within(part(canvasElement)).getByRole('switch'));
    await waitFor(() => expect(part(canvasElement)).toHaveAttribute('data-status', 'synced'));
    await expect(remote.calls.filter((c) => c.op === 'request').length).toBe(1);
    await expect(remote.cloud.read(STORY_ACCOUNT.email)?.organization.tags.map((t) => t.name)).toEqual(['Thesis']);
  },
};

/** In the dashboard: the Google account declines the permission; the switch says so and offers "Try again". */
export const DashboardDeclined: Story = {
  args: { shown: { kind: 'off' } },
  loaders: [() => wired({ declines: true })],
  render: dashboard,
  play: async ({ canvasElement, loaded }) => {
    const { remote } = loaded as Wired;
    await waitFor(() => expect(part(canvasElement)).toHaveAttribute('data-status', 'off'));
    await userEvent.click(within(part(canvasElement)).getByRole('switch'));
    await waitFor(() => expect(part(canvasElement)).toHaveAttribute('data-status', 'declined'));
    await expect(within(part(canvasElement)).getByRole('switch')).toHaveAttribute('aria-checked', 'false');
    await expect(part(canvasElement).querySelector('[data-slot="personal-sync-retry"]')).not.toBeNull();
    // Nothing was read or written: only the request was made.
    await expect(remote.calls.map((c) => c.op)).toEqual(['request']);
  },
};

/** In the dashboard, signed out: the switch is disabled and opens nothing. */
export const DashboardSignedOut: Story = {
  args: { shown: { kind: 'off' } },
  loaders: [() => wired({ signedIn: false })],
  render: dashboard,
  play: async ({ canvasElement, loaded }) => {
    const { remote } = loaded as Wired;
    await waitFor(() => expect(part(canvasElement)).toHaveAttribute('data-status', 'needs-sign-in'));
    await expect(within(part(canvasElement)).getByRole('switch')).toHaveAttribute('data-disabled');
    await expect(remote.calls).toEqual([]);
  },
};

const SPELLING: SpellingState = { status: 'ready', language: 'en-US', progress: null };
const WORDS = ['Kwongan', 'quokka', 'Rottnest'];

function EditorSettings() {
  const [words, setWords] = useState<readonly string[]>(WORDS);
  return (
    <EditorSettingsDialog
      open
      onOpenChange={() => undefined}
      settings={{ ...DEFAULT_EDITOR_SETTINGS, spellCheck: true }}
      onChange={() => undefined}
      mac={false}
      spelling={{
        state: SPELLING,
        onLanguageChange: () => undefined,
        words,
        onRemoveWord: (word) => setWords((list) => list.filter((w) => w !== word)),
        onRetry: () => undefined,
        licensesHref: '/licenses',
      }}
    />
  );
}

async function inDialog(canvasElement: HTMLElement): Promise<HTMLElement> {
  const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog');
  await expect(dialog).toBeVisible();
  const el = dialog.querySelector<HTMLElement>('[data-slot="personal-sync"]');
  if (!el) throw new Error('no personal sync switch in the editor settings');
  return el;
}

/** In the editor settings, beside "My words": on, and in sync. */
export const EditorSynced: Story = {
  args: { shown: { kind: 'off' } },
  loaders: [() => wired({ choice: 'on', granted: true })],
  render: () => <EditorSettings />,
  play: async ({ canvasElement }) => {
    const el = await inDialog(canvasElement);
    await waitFor(() => expect(el).toHaveAttribute('data-status', 'synced'));
    await expect(el).toHaveAttribute('data-place', 'editor');
    // Right after "My words".
    const words = el.ownerDocument.querySelector('[data-slot="my-words"]');
    await expect(words?.nextElementSibling).toBe(el);
  },
};

/** In the editor settings: the permission was declined earlier; "Try again" asks once more. */
export const EditorDeclined: Story = {
  args: { shown: { kind: 'off' } },
  loaders: [() => wired({ choice: 'declined' })],
  render: () => <EditorSettings />,
  play: async ({ canvasElement, loaded }) => {
    const { remote } = loaded as Wired;
    const el = await inDialog(canvasElement);
    await waitFor(() => expect(el).toHaveAttribute('data-status', 'declined'));
    const retry = el.querySelector<HTMLElement>('[data-slot="personal-sync-retry"]');
    if (!retry) throw new Error('no Try again');
    await userEvent.click(retry);
    await waitFor(() => expect(el).toHaveAttribute('data-status', 'synced'));
    await expect(remote.calls.filter((c) => c.op === 'request').length).toBe(1);
  },
};

/** In the editor settings, signed out: signing in comes first. */
export const EditorSignedOut: Story = {
  args: { shown: { kind: 'off' } },
  loaders: [() => wired({ signedIn: false })],
  render: () => <EditorSettings />,
  play: async ({ canvasElement }) => {
    const el = await inDialog(canvasElement);
    await waitFor(() => expect(el).toHaveAttribute('data-status', 'needs-sign-in'));
  },
};
