import {readSse} from './sse';

function responseOf(...chunks: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }),
  );
}

describe('readSse', () => {
  it('yields the data of each event, however the chunks split them', async () => {
    const response = responseOf(
      'data: {"type": "thought", "text": "Let me see"}\n\ndata: {"type": "te',
      'xt", "text": "Hel"}\n\n',
      'data: {"type": "text", "text": "lo"}\n\n',
    );

    const events = [];
    for await (const event of readSse(response)) events.push(event);

    expect(events).toEqual([
      {type: 'thought', text: 'Let me see'},
      {type: 'text', text: 'Hel'},
      {type: 'text', text: 'lo'},
    ]);
  });
});
