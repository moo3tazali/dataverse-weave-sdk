export const DEFAULT_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
export function readBoundedText(response: Response, maxBytes = DEFAULT_MAX_RESPONSE_BYTES): Promise<string> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new RangeError('maxBytes must be a nonnegative safe integer');
  if (!response.body) return Promise.resolve('');
  return consumeBoundedBody(response.body, maxBytes);
}

async function consumeBoundedBody(body: ReadableStream<Uint8Array>, maxBytes: number): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let consumedBytes = 0;
  let text = '';
  let finished = false;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) { finished = true; return text + decoder.decode(); }
      consumedBytes += chunk.value.byteLength;
      if (consumedBytes > maxBytes) throw new RangeError('Response exceeds maxResponseBytes');
      text += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    // Whatever stopped the read (size limit, invalid UTF-8, a stream error), the stream is cancelled and unlocked; a failing cancel never replaces the primary error.
    if (!finished) await reader.cancel('response not consumed').catch(() => undefined);
    reader.releaseLock();
  }
}
