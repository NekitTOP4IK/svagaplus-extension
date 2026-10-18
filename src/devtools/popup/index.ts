import { mountDevtoolsShell } from './shell';
import { bannersSection } from './banners';
import { updatesSection } from './updates';
import { webSection } from './web';

export function startDevtoolsPopup(): void {
  const shell = mountDevtoolsShell();
  if (!shell) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = '../devtools/devtools.css';
  document.head.append(link);
  shell.addSection(updatesSection());
  shell.addSection(bannersSection());
  shell.addSection(webSection(shell));
}
