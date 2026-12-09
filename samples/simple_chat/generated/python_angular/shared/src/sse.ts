/**
 * Reads the Server-Sent Events of `response`, one parsed JSON `data` payload
 * at a time. Ends when the response ends, or throws when it was aborted.
 */
export async function* readSse(response: Response): AsyncGenerator<unknown> {
  if (!response.body) throw new Error('The response has no body.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, {stream: true});
    // An event ends with a blank line; the last piece may still be unfinished.
    const events = buffer.split('\n\n');
    buffer = events.pop() ?? '';
    for (const event of events) {
      for (const line of event.split('\n')) {
        if (line.startsWith('data:')) yield JSON.parse(line.slice(5));
      }
    }
  }
}
