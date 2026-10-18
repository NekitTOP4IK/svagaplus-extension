import { getUpdateState } from '../shared/storage';

export interface BackgroundDevDeps {
  checkForUpdate(): Promise<void>;
}

export function handleDevtoolsMessage(message: { type: string }, deps: BackgroundDevDeps): Promise<unknown> | undefined {
  switch (message.type) {
    case 'devtools:checkUpdate':
      return deps.checkForUpdate().then(getUpdateState).then((state) => ({ ok: true, state }));
    default:
      return undefined;
  }
}
