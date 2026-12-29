/**
 * "Someone is in the middle of something": an open pop-up or unsaved typing.
 * The app-update prompt waits until nothing holds, so a reload never lands
 * on a half-filled form.
 */
import { useEffect } from "react";

const holds = new Set<symbol>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());

export function hold(): () => void {
  const s = Symbol();
  holds.add(s);
  emit();
  return () => {
    holds.delete(s);
    emit();
  };
}

export const isBusy = () => holds.size > 0;

export function onBusyChange(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Hold while `flag` is true. */
export function useBusy(flag: boolean) {
  useEffect(() => (flag ? hold() : undefined), [flag]);
}
