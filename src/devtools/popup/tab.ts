import browser from '../../shared/browser';

const TWITCH_RE = /^https?:\/\/([a-z0-9-]+\.)*twitch\.tv\//i;

export async function activeTwitchTab(): Promise<number | null> {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  return tab?.id !== undefined && TWITCH_RE.test(tab.url ?? '') ? tab.id : null;
}

export async function twitchTabs(): Promise<number[]> {
  const tabs = await browser.tabs.query({ url: '*://*.twitch.tv/*' });
  return tabs.map((tab) => tab.id).filter((id): id is number => id !== undefined);
}

export async function askTab<T>(tabId: number, message: object): Promise<T | null> {
  try {
    return (await browser.tabs.sendMessage(tabId, message)) as T;
  } catch {
    return null;
  }
}
