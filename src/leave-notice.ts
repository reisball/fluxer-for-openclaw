import { AsyncLocalStorage } from "node:async_hooks";

// The SDK command handler receives no native message ID or edit handle.
// Bind progress to the admitted dispatch, never to the last message in a room.
type Notice = {
  accountId: string;
  sessionKey: string;
  start(text: string): Promise<(text: string) => Promise<void>>;
};
export const leaveNotice = new AsyncLocalStorage<Notice>();
