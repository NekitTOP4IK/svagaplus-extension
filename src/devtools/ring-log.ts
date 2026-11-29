export interface LogEntry {
  seq: number;
  at: number;
  kind: 'in' | 'lifecycle';
  event: string;
  channel: string | null;
  payload: string;
  truncated: boolean;
}

function channelOf(args: unknown[]): string | null {
  const first = args[0];
  if (typeof first !== 'object' || first === null) return null;
  const { channel, channel_name } = first as { channel?: unknown; channel_name?: unknown };
  if (typeof channel === 'string') return channel;
  return typeof channel_name === 'string' ? channel_name : null;
}

function serialize(args: unknown[]): string {
  const value = args.length === 1 ? args[0] : args;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

/** slice большой строки в V8 и SpiderMonkey ссылается на исходную и держит её в памяти целиком. */
function detach(text: string): string {
  return JSON.parse(JSON.stringify(text)) as string;
}

/** Кольцевой буфер: снапшот бейджей бывает на тысячи зрителей, поэтому режется и запись, и их число. */
export class RingLog {
  private entries: LogEntry[] = [];
  private seq = 0;
  private dropped = 0;

  constructor(private readonly limit = 500, private readonly maxPayload = 16_384) {}

  push(kind: LogEntry['kind'], event: string, args: unknown[]): void {
    const full = serialize(args);
    this.seq += 1;
    this.entries.push({
      seq: this.seq,
      at: Date.now(),
      kind,
      event,
      channel: channelOf(args),
      payload: full.length > this.maxPayload ? detach(full.slice(0, this.maxPayload)) : full,
      truncated: full.length > this.maxPayload,
    });
    if (this.entries.length > this.limit) {
      this.dropped += this.entries.length - this.limit;
      this.entries.splice(0, this.entries.length - this.limit);
    }
  }

  since(seq: number): { entries: LogEntry[]; dropped: number } {
    return { entries: this.entries.filter((entry) => entry.seq > seq), dropped: this.dropped };
  }

  clear(): void {
    this.entries = [];
  }
}
