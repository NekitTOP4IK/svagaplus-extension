import type { InstallTarget } from '../features/update-notice/model';
import { installTargetOf, type DevOverrides } from './model';
import { DEVTOOLS_KEY, readOverrides } from './store';

export function readDevOverrides(): Promise<DevOverrides> {
  return readOverrides();
}

export function devOverridesChanged(changes: Record<string, unknown>): boolean {
  return DEVTOOLS_KEY in changes;
}

export async function effectiveInstallTarget(real: InstallTarget): Promise<InstallTarget> {
  const { installTarget } = await readOverrides();
  return installTarget ? installTargetOf(installTarget) : real;
}
