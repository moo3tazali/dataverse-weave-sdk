import { describe, expect, it } from 'vitest';
import { readBoundedText } from '../../packages/runtime/src/internal/bounded-response.js';

describe('bounded response probe', () => {
  it('decodes incremental UTF-8 within the decoded-byte budget', async () => {
    const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode('A')); controller.enqueue(new TextEncoder().encode('é')); controller.close(); } });
    expect(await readBoundedText(new Response(body), 3)).toBe('Aé');
    const boundary = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode('é')); controller.close(); } });
    await expect(readBoundedText(new Response(boundary), 1)).rejects.toThrow(/maxResponseBytes/);
  });
  it('cancels as soon as consumed decoded bytes exceed the budget', async () => {
    let consumed = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) { consumed += 2; controller.enqueue(new Uint8Array([65, 66])); },
      cancel() { cancelled = true; }
    });
    await expect(readBoundedText(new Response(body), 3)).rejects.toThrow(/maxResponseBytes/);
    expect(consumed).toBe(4);
    expect(cancelled).toBe(true);
  });
  it('rejects truncated UTF-8', async () => {
    const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array([0xc3])); controller.close(); } });
    await expect(readBoundedText(new Response(body), 2)).rejects.toThrow();
  });
});
