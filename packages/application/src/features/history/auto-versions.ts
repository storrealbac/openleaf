import type { ProjectDocument, VersionInfo } from '../../shared/ports/project-document';

export const AUTO_VERSION_MS = 600_000;

type Timer = ReturnType<typeof setTimeout>;

export interface VersionsHost {
  readonly document: ProjectDocument;
  now(): number;
  author(): string | undefined;
  changed(): void;
  check(): void;
  makesVersions(): boolean;
  closed(): boolean;
}

export class AutoVersions {
  private timer: Timer | null = null;
  private changedSince = false;

  constructor(private readonly host: VersionsHost) {}

  noteChange(): void {
    this.changedSince = true;
    if (this.timer !== null || this.host.closed()) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.changedSince && !this.host.closed() && this.host.makesVersions()) this.record();
    }, AUTO_VERSION_MS);
  }

  record(label?: string): VersionInfo {
    const last = this.host.document.listVersions().at(-1)?.id;
    const version = this.host.document.createVersion(this.host.now(), label, this.host.author());
    this.changedSince = false;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    if (version.id !== last) this.host.changed();
    this.host.check();
    return version;
  }

  close(makesVersions: boolean): void {
    try {
      if (this.changedSince && makesVersions) this.record();
    } catch {}
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}
