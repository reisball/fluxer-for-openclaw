// One atomic decision: the SDK permit pool exposes waiters, not occupancy,
// and cannot reserve the end of a shared budget for chats without backlog.
const perConversation = 64;
const perAccount = 256;
const freshReserve = 32;
// Host callbacks, keyed tails and replay guards live until dispatch settles.
// Bound those references too, without treating each reply as pending work.
const maxOutstanding = 512;

export function createDispatchBudget() {
  const counts = new Map<string, number>();
  let pending = 0;
  let outstanding = 0;
  function full() { return pending >= perAccount || outstanding >= maxOutstanding; }
  function reserve(key: string) {
    const count = counts.get(key) ?? 0;
    if (count >= perConversation || full() ||
        (count && pending >= perAccount - freshReserve)) return;
    counts.set(key, count + 1);
    pending++;
    outstanding++;
    let preparing = true;
    let settled = false;
    function handoff() {
      if (!preparing) return;
      preparing = false;
      pending--;
      const left = counts.get(key)! - 1;
      if (left) counts.set(key, left);
      else counts.delete(key);
    }
    function finish() {
      if (settled) return;
      settled = true;
      handoff();
      outstanding--;
    }
    return { handoff, finish };
  }
  return Object.assign(reserve, { full });
}

export type DispatchLease = { handoff: () => void; finish: () => void };
