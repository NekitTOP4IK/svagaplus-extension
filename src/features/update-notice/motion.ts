const ENTER_MS = 280;
const LEAVE_MS = 260;
const GLOW_MS = 1800;
const EASE_OUT = 'cubic-bezier(.2, .8, .2, 1)';

export function motionAllowed(node: HTMLElement): boolean {
  if (typeof node.animate !== 'function') return false;
  return !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

/** Класс снимается таймером: CSS-анимация на постоянном классе повторялась бы, когда Twitch переносит плашку в новый DOM. */
export function glowPlate(root: HTMLElement, delayMs = 0): void {
  root.style.setProperty('--svp-glow-delay', `${delayMs}ms`);
  root.classList.add('svp-notice--entering');
  window.setTimeout(() => root.classList.remove('svp-notice--entering'), delayMs + GLOW_MS);
}

/** Свечение ждёт конца раскрытия: на время раскрытия плашка обрезана, и внешний ореол появился бы рывком. */
export function enterPlate(root: HTMLElement): void {
  if (!root.isConnected || !motionAllowed(root)) {
    glowPlate(root);
    return;
  }
  glowPlate(root, ENTER_MS);
  const { marginBottom } = getComputedStyle(root);
  const release = (): void => {
    root.style.removeProperty('overflow');
  };
  root.style.overflow = 'hidden';
  root
    .animate(
      [{ opacity: 0, height: '0px', marginBottom: '0px' }, { opacity: 1, height: `${root.offsetHeight}px`, marginBottom }],
      { duration: ENTER_MS, easing: EASE_OUT },
    )
    .finished.then(release, release);
}

export function leavePlate(root: HTMLElement): void {
  if (!root.isConnected || !motionAllowed(root)) {
    root.remove();
    return;
  }
  const { marginBottom } = getComputedStyle(root);
  root.style.overflow = 'hidden';
  root
    .animate(
      [{ opacity: 1, height: `${root.offsetHeight}px`, marginBottom }, { opacity: 0, height: '0px', marginBottom: '0px' }],
      { duration: LEAVE_MS, easing: 'ease-in', fill: 'forwards' },
    )
    .finished.then(() => root.remove(), () => root.remove());
}
