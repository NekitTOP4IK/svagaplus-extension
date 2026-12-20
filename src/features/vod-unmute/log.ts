const LOG_PREFIX = '[Svaga+ vod-unmute]';

export function info(...args: unknown[]): void {
  console.info(LOG_PREFIX, ...args);
}

export function warn(...args: unknown[]): void {
  console.warn(LOG_PREFIX, ...args);
}
