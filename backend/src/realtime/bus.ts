import { EventEmitter } from 'node:events';

// In-process fan-out to open event streams (src/realtime/events.controller.ts), keyed by
// user id. One API process for now; with several, this becomes Postgres LISTEN/NOTIFY.
export type LiveEvent =
  | { type: 'activity'; organizationId: string; event: Record<string, unknown> }
  | { type: 'notification'; notification: Record<string, unknown> };

const bus = new EventEmitter();
bus.setMaxListeners(0);

export const publish = (userIds: string[], event: LiveEvent) => {
  for (const id of new Set(userIds)) bus.emit(id, event);
};

export const subscribe = (userId: string, fn: (event: LiveEvent) => void) => {
  bus.on(userId, fn);
  return () => void bus.off(userId, fn);
};
