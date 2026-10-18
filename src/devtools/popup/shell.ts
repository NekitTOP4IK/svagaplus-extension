import browser from '../../shared/browser';
import { describeOverrides } from '../model';
import { clearOverrides, DEVTOOLS_KEY, readOverrides } from '../store';
import type { RoomInfo } from '../content';
import { button } from './controls';
import { askTab, twitchTabs } from './tab';

const OPEN_KEY = 'svp-dt-open';
const TOOLS_SUBTITLE = 'Инструменты разработчика';
const SWAP_MS = 450;
const WRENCH_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"></path></svg>';

/** Режим «сервер недоступен» живёт в памяти вкладки, а не в storage, поэтому его спрашивают у вкладок. */
async function offlineLines(): Promise<string[]> {
  const tabs = await twitchTabs().catch(() => []);
  const rooms = await Promise.all(tabs.map((tabId) => askTab<RoomInfo>(tabId, { type: 'devtools:room' })));
  return tabs.filter((_, index) => rooms[index]?.offline).map((tabId) => `сервер недоступен (вкладка ${tabId})`);
}

export interface DevtoolsShell {
  addSection(section: HTMLElement): void;
  refreshOverrides(): void;
  onOpenChange(listener: (open: boolean) => void): void;
}

function rememberedOpen(): boolean {
  try {
    return sessionStorage.getItem(OPEN_KEY) === '1';
  } catch {
    return false;
  }
}

function rememberOpen(open: boolean): void {
  try {
    sessionStorage.setItem(OPEN_KEY, open ? '1' : '0');
  } catch {
    // sessionStorage may be unavailable; the popup just opens on the main page.
  }
}

function setPage(page: HTMLElement, on: boolean): void {
  page.inert = !on;
  if (on) {
    page.hidden = false;
    // Без reflow браузер склеит снятие hidden и смену состояния, и анимации не будет.
    void page.offsetWidth;
    page.dataset.state = 'on';
    return;
  }
  page.dataset.state = 'off';
  window.setTimeout(() => {
    if (page.dataset.state === 'off') page.hidden = true;
  }, SWAP_MS);
}

export function mountDevtoolsShell(): DevtoolsShell | null {
  const main = document.querySelector<HTMLElement>('main.popup');
  const header = main?.querySelector<HTMLElement>('.header');
  if (!main || !header) return null;
  main.setAttribute('data-svp-devtools', '');

  const subtitle = header.querySelector<HTMLElement>('.brand-copy p');
  const mainSubtitle = subtitle?.textContent ?? '';

  const wrench = document.createElement('button');
  wrench.type = 'button';
  wrench.className = 'svp-dt-wrench';
  wrench.setAttribute('aria-label', TOOLS_SUBTITLE);
  wrench.innerHTML = WRENCH_ICON;
  header.append(wrench);

  const stage = document.createElement('div');
  stage.className = 'svp-dt-stage';
  const mainPage = document.createElement('div');
  mainPage.className = 'svp-dt-page svp-dt-page--main';
  mainPage.append(...Array.from(main.children).filter((child) => child !== header));
  const toolsPage = document.createElement('div');
  toolsPage.className = 'svp-dt-page svp-dt-page--tools';
  toolsPage.setAttribute('aria-label', TOOLS_SUBTITLE);
  stage.append(mainPage, toolsPage);
  main.append(stage);

  const strip = document.createElement('div');
  strip.className = 'svp-dt-active';
  strip.hidden = true;
  const stripText = document.createElement('span');
  strip.append(stripText, button('Сбросить всё', () => {
    resetAll().catch(() => undefined);
  }));
  toolsPage.append(strip);

  const listeners: Array<(open: boolean) => void> = [];
  let isOpen = rememberedOpen();
  const apply = (open: boolean): void => {
    isOpen = open;
    wrench.setAttribute('aria-pressed', String(open));
    if (subtitle) subtitle.textContent = open ? TOOLS_SUBTITLE : mainSubtitle;
    setPage(mainPage, !open);
    setPage(toolsPage, open);
    rememberOpen(open);
    for (const listener of listeners) listener(open);
  };
  wrench.addEventListener('click', () => apply(wrench.getAttribute('aria-pressed') !== 'true'));

  let generation = 0;
  const refreshOverrides = (): void => {
    generation += 1;
    const current = generation;
    Promise.all([readOverrides(), offlineLines()])
      .then(([overrides, offline]) => {
        if (current !== generation) return;
        const lines = [...describeOverrides(overrides), ...offline];
        strip.hidden = lines.length === 0;
        stripText.textContent = `Активные оверрайды: ${lines.join(', ')}`;
        wrench.classList.toggle('has-overrides', lines.length > 0);
      })
      .catch(() => undefined);
  };
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && DEVTOOLS_KEY in changes) refreshOverrides();
  });

  /** Подмена типа установки уже записала чужой релиз в UpdateState, без перепроверки он остался бы до следующего будильника. */
  const resetAll = async (): Promise<void> => {
    await clearOverrides();
    const tabs = await twitchTabs().catch(() => []);
    await Promise.all(tabs.map((tabId) => askTab(tabId, { type: 'devtools:setOffline', on: false })));
    await browser.runtime.sendMessage({ type: 'devtools:checkUpdate' }).catch(() => undefined);
    refreshOverrides();
  };

  const start = isOpen;
  wrench.setAttribute('aria-pressed', String(start));
  if (subtitle && start) subtitle.textContent = TOOLS_SUBTITLE;
  for (const [page, on] of [[mainPage, !start], [toolsPage, start]] as const) {
    page.dataset.state = on ? 'on' : 'off';
    page.inert = !on;
    page.hidden = !on;
  }
  refreshOverrides();

  return {
    addSection: (section) => toolsPage.append(section),
    refreshOverrides,
    onOpenChange: (listener) => {
      listeners.push(listener);
      listener(isOpen);
    },
  };
}
