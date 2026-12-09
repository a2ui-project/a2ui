import {AnswerEvent, Assistant, ChatMessage} from './chat-controller';

/** An assistant whose answers the test writes event by event. */
export class FakeAssistant implements Assistant {
  /** The history passed with each request, oldest request first. */
  readonly requests: ChatMessage[][] = [];

  /** Whether the current answer has been cancelled, such as by a pause. */
  cancelled = false;

  private queue: AnswerEvent[] = [];
  private closed = false;
  private wake: (() => void) | null = null;

  answer(history: readonly ChatMessage[], signal: AbortSignal): AsyncIterable<AnswerEvent> {
    this.requests.push([...history]);
    this.cancelled = false;
    this.queue = [];
    this.closed = false;
    signal.addEventListener('abort', () => {
      this.cancelled = true;
      this.wake?.();
    });
    return this.stream(signal);
  }

  private async *stream(signal: AbortSignal): AsyncGenerator<AnswerEvent> {
    for (;;) {
      if (signal.aborted) throw new DOMException('The answer was paused.', 'AbortError');
      if (this.queue.length > 0) {
        yield this.queue.shift()!;
      } else if (this.closed) {
        return;
      } else {
        await new Promise<void>(resolve => (this.wake = resolve));
      }
    }
  }

  private push(event: AnswerEvent) {
    this.queue.push(event);
    this.wake?.();
  }

  think(text: string) {
    this.push({type: 'thought', text});
  }

  write(text: string) {
    this.push({type: 'text', text});
  }

  fail(message: string) {
    this.push({type: 'error', message});
  }

  /** Ends the answer, and waits for the chat to take it in. */
  async finish() {
    this.closed = true;
    this.wake?.();
    await settle();
  }
}

/** Lets the chat read the events written so far. */
export function settle(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 10));
}
