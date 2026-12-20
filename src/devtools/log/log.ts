import browser from '../../shared/browser';
import type { LogEntry } from '../ring-log';

const POLL_MS = 1000;
const MAX_ROWS = 500;

const tabId = Number(new URLSearchParams(location.search).get('tab'));
const list = document.getElementById('entries') as HTMLElement;
const status = document.getElementById('status') as HTMLElement;
const filter = document.getElementById('filter') as HTMLInputElement;
const pause = document.getElementById('pause') as HTMLButtonElement;
const clear = document.getElementById('clear') as HTMLButtonElement;

let lastSeq = 0;
let paused = false;
let entries: LogEntry[] = [];

function time(at: number): string {
  const date = new Date(at);
  return `${date.toLocaleTimeString('ru-RU', { hour12: false })}.${String(date.getMilliseconds()).padStart(3, '0')}`;
}

function rowOf(entry: LogEntry): HTMLElement {
  const details = document.createElement('details');
  details.className = `entry entry--${entry.kind}`;
  details.dataset.event = entry.event;
  const summary = document.createElement('summary');
  const parts: Array<[string, string]> = [
    ['entry__time', time(entry.at)],
    ['entry__event', entry.event],
    ['entry__channel', entry.channel ?? ''],
  ];
  for (const [className, text] of parts) {
    const span = document.createElement('span');
    span.className = className;
    span.textContent = text;
    summary.append(span);
  }
  const pre = document.createElement('pre');
  pre.textContent = entry.truncated ? `${entry.payload}\n… обрезано` : entry.payload;
  details.append(summary, pre);
  return details;
}

function applyFilter(): void {
  const needle = filter.value.trim().toLowerCase();
  for (const row of Array.from(list.children) as HTMLElement[]) {
    row.hidden = needle !== '' && !(row.dataset.event ?? '').toLowerCase().includes(needle);
  }
}

function setStatus(text: string, warn = false): void {
  status.textContent = text;
  status.classList.toggle('is-warn', warn);
}

async function poll(): Promise<void> {
  if (paused) return;
  let answer: { entries: LogEntry[]; dropped: number } | null;
  try {
    answer = await browser.tabs.sendMessage(tabId, { type: 'devtools:log', since: lastSeq }) as typeof answer;
  } catch {
    answer = null;
  }
  if (!answer) {
    setStatus('Вкладка Twitch закрыта', true);
    return;
  }
  setStatus(`${entries.length} событий${answer.dropped ? `, вытеснено из буфера: ${answer.dropped}` : ''}`);
  if (!answer.entries.length) return;
  lastSeq = answer.entries[answer.entries.length - 1].seq;
  entries = [...entries, ...answer.entries].slice(-MAX_ROWS);
  list.querySelector('.empty')?.remove();
  for (const entry of answer.entries) list.prepend(rowOf(entry));
  while (list.children.length > MAX_ROWS) list.lastElementChild?.remove();
  applyFilter();
}

pause.addEventListener('click', () => {
  paused = !paused;
  pause.setAttribute('aria-pressed', String(paused));
  pause.textContent = paused ? 'Продолжить' : 'Пауза';
});
clear.addEventListener('click', () => {
  void browser.tabs.sendMessage(tabId, { type: 'devtools:clearLog' }).catch(() => undefined);
  entries = [];
  list.replaceChildren();
});
filter.addEventListener('input', applyFilter);

if (Number.isInteger(tabId)) {
  const empty = document.createElement('div');
  empty.className = 'empty';
  empty.textContent = 'Ждём события…';
  list.append(empty);
  void poll();
  window.setInterval(() => void poll(), POLL_MS);
} else {
  setStatus('Откройте лог из попапа на вкладке Twitch', true);
}
