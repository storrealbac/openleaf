import type { ChatMessage } from '@core/domain';

export interface ChatDocument {
  messages(): readonly ChatMessage[];
  post(message: ChatMessage): void;
  edit(id: string, text: string, at: number): void;
  remove(id: string): void;
  onChange(listener: (origin: 'local' | 'remote') => void): () => void;
  encode(): Uint8Array;
  applyUpdate(update: Uint8Array): void;
  encodeStateVector(): Uint8Array;
  encodeUpdateSince(vector: Uint8Array): Uint8Array;
  onUpdate(listener: (update: Uint8Array) => void): () => void;
  merge(other: Uint8Array): void;
  authorsOf(update: Uint8Array): readonly string[] | null;
  destroy(): void;
}

export interface ChatDocumentFactory {
  create(): ChatDocument;
  decode(bytes: Uint8Array): ChatDocument;
  canRead(bytes: Uint8Array): boolean;
}
