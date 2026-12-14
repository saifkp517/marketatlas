/** Timestamped log lines on stderr, so stdout stays clean for `search --json`. */
export type Log = (msg: string) => void;

const line = (level: string, msg: string) =>
  process.stderr.write(`${new Date().toISOString()} ${level} ${msg}\n`);

export const info: Log = (m) => line('INFO', m);
export const warn: Log = (m) => line('WARN', m);
