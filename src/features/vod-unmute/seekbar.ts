export type SeekbarRange = { start: number; end: number; source: 'cdn' | 'server' };

const BAR_SELECTOR = '[data-a-target="player-seekbar"] .seekbar-bar';
const RANGE_CLASS = 'svp-vod-range';

function percent(value: number): string {
  return `${value * 100}%`;
}

// Ползунок Twitch рисует последним ребёнком шкалы и без класса seekbar-segment.
function findThumb(bar: Element): Element | null {
  const last = bar.lastElementChild;
  if (!last || last.classList.contains('seekbar-segment') || last.classList.contains(RANGE_CLASS)) return null;
  return last;
}

export function renderSeekbarRanges(
  doc: Document,
  lengthSeconds: number,
  ranges: SeekbarRange[],
): { update(ranges: SeekbarRange[]): void; dispose(): void } {
  let current = ranges;
  let spans: HTMLSpanElement[] = [];
  let disposed = false;

  function clear(): void {
    spans.forEach((span) => span.remove());
    spans = [];
  }

  function ensure(): void {
    if (disposed || lengthSeconds <= 0) return;
    const bar = doc.querySelector(BAR_SELECTOR);
    if (!bar) return;
    if (spans.length === current.length && spans.every((span) => span.parentElement === bar)) return;
    clear();
    const thumb = findThumb(bar);
    spans = current.map((range) => {
      const span = doc.createElement('span');
      span.className = `${RANGE_CLASS} ${RANGE_CLASS}--${range.source}`;
      span.style.left = percent(range.start / lengthSeconds);
      span.style.width = percent((range.end - range.start) / lengthSeconds);
      bar.insertBefore(span, thumb);
      return span;
    });
  }

  const Observer = doc.defaultView?.MutationObserver ?? MutationObserver;
  const observer = new Observer(ensure);
  observer.observe(doc.body, { childList: true, subtree: true });
  ensure();

  return {
    update(next) {
      current = next;
      clear();
      ensure();
    },
    dispose() {
      disposed = true;
      observer.disconnect();
      clear();
    },
  };
}
