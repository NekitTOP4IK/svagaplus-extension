import { mountDevtoolsShell } from './shell';
import { bannersSection } from './banners';
import { cacheSection, snapshotLines } from './cache';
import { ratingsSection } from './ratings';
import { updatesSection } from './updates';
import { webSection } from './web';
import { vodSection } from './vod';

export function startDevtoolsPopup(): void {
  const shell = mountDevtoolsShell();
  if (!shell) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = '../devtools/devtools.css';
  document.head.append(link);
  shell.addSection(updatesSection());
  shell.addSection(bannersSection());
  shell.addSection(webSection(shell, snapshotLines));
  shell.addSection(cacheSection());
  shell.addSection(ratingsSection());
  shell.addSection(vodSection());
}
