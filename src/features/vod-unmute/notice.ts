export const CONTENT_SELECTOR = '[data-test-selector="muted-segments-alert-overlay-presentation__wrapper"] .muted-segments-alert__content';
const NOTICE_CLASS = 'svp-muted-notice';
const HIDDEN_CLASS = 'svp-muted-notice-hidden';
const HOST_CLASS = 'svp-muted-notice-host';
const BRAND = 'СВАГА+';

export type MutedNotice = { update(text: string): void; dispose(): void };

export function renderMutedNotice(doc: Document, text: string): MutedNotice {
  let current = text;
  let notice: HTMLParagraphElement | null = null;
  let hidden: Element | null = null;
  let host: Element | null = null;
  let disposed = false;

  function clear(): void {
    notice?.remove();
    notice = null;
    hidden?.classList.remove(HIDDEN_CLASS);
    hidden = null;
    host?.classList.remove(HOST_CLASS);
    host = null;
  }

  function fill(target: HTMLParagraphElement): void {
    const brand = doc.createElement('strong');
    brand.className = `${NOTICE_CLASS}__brand`;
    brand.textContent = BRAND;
    target.replaceChildren(brand, ` ${current}`);
  }

  // Свой абзац рядом с текстом Twitch, а не правка их текста: React перерисует свой узел и затрёт подмену.
  function ensure(): void {
    if (disposed) return;
    const content = doc.querySelector(CONTENT_SELECTOR);
    const original = content?.querySelector(`p:not(.${NOTICE_CLASS})`);
    if (!content || !original) return;
    if (notice?.parentElement === content && hidden === original && original.classList.contains(HIDDEN_CLASS) && content.classList.contains(HOST_CLASS)) return;
    clear();
    hidden = original;
    original.classList.add(HIDDEN_CLASS);
    host = content;
    content.classList.add(HOST_CLASS);
    notice = doc.createElement('p');
    notice.className = `${original.className.replace(HIDDEN_CLASS, '').trim()} ${NOTICE_CLASS}`;
    fill(notice);
    original.after(notice);
  }

  const Observer = doc.defaultView?.MutationObserver ?? MutationObserver;
  const observer = new Observer(ensure);
  observer.observe(doc.body, { childList: true, subtree: true });
  ensure();

  return {
    update(next) {
      current = next;
      if (notice) fill(notice);
    },
    dispose() {
      disposed = true;
      observer.disconnect();
      clear();
    },
  };
}

export function mutedNoticeText(restored: number, total: number, fromServer: boolean): string {
  const where = restored >= total ? 'в заглушённых фрагментах' : `в ${restored} из ${total} заглушённых фрагментов`;
  const marks = fromServer
    ? 'Размученные сегменты помечены на таймлайне: зелёным — с серверов Twitch, голубым — с сервера Свага+.'
    : 'Размученные сегменты помечены зелёным на таймлайне.';
  return `попробует вернуть звук ${where} (если конечно мы их найдём на серверах). ${marks}`;
}
