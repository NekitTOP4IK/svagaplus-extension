import { mountDevtoolsShell } from './shell';
import { updatesSection } from './updates';

export function startDevtoolsPopup(): void {
  const shell = mountDevtoolsShell();
  if (!shell) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = '../devtools/devtools.css';
  document.head.append(link);
  shell.addSection(updatesSection());
}
