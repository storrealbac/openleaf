// What several slices throw and check: the history, review, references, spelling, chat and the
// project list all refuse a viewer's change, and the review and the chat both refuse a change to
// someone else's message under the same author rule. @core/application re-exports them all.

/** What the editors-only members of ProjectHistory throw for a viewer. */
export class ReadOnlyProjectError extends Error {}

/** Editing or deleting a message someone else wrote. */
export class NotOwnMessageError extends Error {}

/**
 * "Save to Google Drive" found the project removed from this device (deleted from the project list, in this tab or
 * another): it stays deleted, and the file just made, if any, went to Drive's trash.
 */
export class ProjectDeletedError extends Error {}

/** The author a session writes when no account is signed in. Stored as this text; a view may show it translated. */
export const SIGNED_OUT_AUTHOR = 'Anonymous';
