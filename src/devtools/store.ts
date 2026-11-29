import browser from '../shared/browser';
import { parseOverrides, type DevOverrides } from './model';

export const DEVTOOLS_KEY = 'svagaplus_devtools';

export async function readOverrides(): Promise<DevOverrides> {
  const stored = await browser.storage.local.get(DEVTOOLS_KEY) as Record<string, unknown>;
  return parseOverrides(stored[DEVTOOLS_KEY]);
}

export async function writeOverrides(patch: Partial<DevOverrides>): Promise<DevOverrides> {
  const next = parseOverrides({ ...await readOverrides(), ...patch });
  await browser.storage.local.set({ [DEVTOOLS_KEY]: next });
  return next;
}

export async function clearOverrides(): Promise<void> {
  await browser.storage.local.remove(DEVTOOLS_KEY);
}
