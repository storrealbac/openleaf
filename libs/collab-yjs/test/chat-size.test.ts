// Measures the Yjs chat (M4i, Task 2 Step 1): the saved bytes of 5,000
// messages of 100 characters, and the live update of an edit and of a removal.
// The organizer reads the printed line; the bounds only catch a gross regression.
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { MAX_CHAT_MESSAGES, type ChatMessage } from '@core/domain';
import { YjsChatDocuments } from '../src/chat';

const T0 = 1_800_000_000_000;
const AUTHORS = [
  { id: 'ada.lovelace@example.test', name: 'Ada Lovelace' },
  { id: 'bob.builder@example.test', name: 'Bob Builder' },
  { id: 'carol.shannon@example.test', name: 'Carol Shannon' },
  { id: 'dan.knuth@example.test', name: 'Dan Knuth' },
];
/** 100 characters. */
const TEXT = 'The proof of lemma 3 needs the bound from section 2; can you check equation (17) before Friday? Thx!';

describe('Yjs chat size', () => {
  it('records the bytes of 5,000 messages of 100 characters, of an edit and of a removal', () => {
    expect(TEXT).toHaveLength(100);
    const f = new YjsChatDocuments();
    const doc = f.create();
    const sent: Uint8Array[] = [];
    doc.onUpdate((u) => sent.push(u));
    // Four authors taking turns, one message every 30 s each: well within the rate.
    for (let i = 0; i < MAX_CHAT_MESSAGES; i++) {
      const author = AUTHORS[i % AUTHORS.length] ?? AUTHORS[0];
      if (!author) throw new Error('no author');
      const m: ChatMessage = { id: crypto.randomUUID(), author: { ...author }, at: T0 + i * 7_500, text: TEXT, editedAt: null };
      doc.post(m);
    }
    expect(doc.messages()).toHaveLength(MAX_CHAT_MESSAGES);
    const postBytes = sent.at(-1)?.byteLength ?? 0;

    const encoded = doc.encode();
    const live = Y.encodeStateAsUpdate(doc.ydoc).byteLength;

    const target = doc.messages()[2_500];
    if (!target) throw new Error('no message');
    sent.length = 0;
    doc.edit(target.id, `${TEXT.slice(0, 90)} (edited)`, target.at + 60_000);
    const editBytes = sent[0]?.byteLength ?? 0;

    const victim = doc.messages()[1_000];
    if (!victim) throw new Error('no message');
    sent.length = 0;
    doc.remove(victim.id);
    const removeBytes = sent[0]?.byteLength ?? 0;

    const liveAfter = Y.encodeStateAsUpdate(doc.ydoc).byteLength;
    const encodedAfter = doc.encode().byteLength;
    const decodeStart = performance.now();
    const back = f.decode(doc.encode());
    const shown = back.messages().length;
    const decodeMs = Math.round(performance.now() - decodeStart);

    const sizes = {
      messages: MAX_CHAT_MESSAGES,
      textLength: TEXT.length,
      encoded: encoded.byteLength,
      encodedPerMessage: Math.round(encoded.byteLength / MAX_CHAT_MESSAGES),
      liveState: live,
      postUpdate: postBytes,
      editUpdate: editBytes,
      removeUpdate: removeBytes,
      liveStateAfterEditAndRemove: liveAfter,
      encodedAfterEditAndRemove: encodedAfter,
      decodeMs,
    };
    // The organizer reads this line from the test output.
    console.log(`[collab-yjs chat size] ${JSON.stringify(sizes)}`);

    expect(shown).toBe(MAX_CHAT_MESSAGES - 1);
    expect(editBytes).toBeGreaterThan(0);
    expect(removeBytes).toBeGreaterThan(0);
    expect(encoded.byteLength).toBeLessThan(2_000_000);
    expect(removeBytes).toBeLessThan(200);
    back.destroy();
    doc.destroy();
  });
});
