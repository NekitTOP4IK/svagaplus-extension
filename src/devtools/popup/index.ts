import { mountDevtoolsShell } from './shell';

export function startDevtoolsPopup(): void {
  if (!mountDevtoolsShell()) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = '../devtools/devtools.css';
  document.head.append(link);
}
