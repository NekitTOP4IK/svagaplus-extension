import { CONTENT_SELECTOR } from './notice';

const OFFER_CLASS = 'svp-server-offer';
const HOST_CLASS = 'svp-server-offer-host';
const QUESTION = 'Включить звук с сервера Свага+?';

export type ServerOfferHandlers = { onShown(): void; onEnable(): void; onDismiss(): void };

export function renderServerOffer(doc: Document, handlers: ServerOfferHandlers): { dispose(): void } {
  let disposed = false;
  let shown = false;
  let host: Element | null = null;

  function button(text: string, modifier: string, onClick: () => void): HTMLButtonElement {
    const element = doc.createElement('button');
    element.type = 'button';
    element.className = `${OFFER_CLASS}__button ${OFFER_CLASS}__button--${modifier}`;
    element.textContent = text;
    // Плашка лежит поверх плеера: клик не должен дойти до его обработчиков.
    element.addEventListener('click', (event) => {
      event.stopPropagation();
      onClick();
    });
    return element;
  }

  const row = doc.createElement('div');
  row.className = OFFER_CLASS;
  const question = doc.createElement('span');
  question.className = `${OFFER_CLASS}__text`;
  question.textContent = QUESTION;
  row.append(question, button('Включить', 'enable', handlers.onEnable), button('Не сейчас', 'dismiss', handlers.onDismiss));

  function ensure(): void {
    if (disposed) return;
    const content = doc.querySelector(CONTENT_SELECTOR);
    if (!content || row.parentElement === content) return;
    host?.classList.remove(HOST_CLASS);
    host = content;
    content.classList.add(HOST_CLASS);
    content.append(row);
    if (shown) return;
    shown = true;
    handlers.onShown();
  }

  const Observer = doc.defaultView?.MutationObserver ?? MutationObserver;
  const observer = new Observer(ensure);
  observer.observe(doc.body, { childList: true, subtree: true });
  ensure();

  return {
    dispose() {
      disposed = true;
      observer.disconnect();
      row.remove();
      host?.classList.remove(HOST_CLASS);
      host = null;
    },
  };
}
