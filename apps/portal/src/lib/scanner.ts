/**
 * USB / Bluetooth barcode scanners in "keyboard wedge" mode: the scanner types
 * the code very fast (a few ms per key) and presses Enter (some send Tab, some
 * nothing). `useBarcodeScanner(onScan)` picks those bursts out of the normal
 * typing on the page, wherever the focus is.
 *
 * How a scan is kept out of the focused input (Chrome, React controlled inputs):
 * one keydown listener on window in the capture phase sees every key before
 * React does. Keys go into a ScanBurst (packages/shared/src/barcode.ts):
 * - the first 3 fast keys are let through (a person may be typing), and the
 *   field's value and caret are saved at the first one;
 * - from the 4th fast key on (all < 35 ms apart) keys are held back
 *   (preventDefault + stopPropagation, so React never sees them);
 * - at Enter/Tab, or a 100 ms pause: a burst of ≥ 6 characters is a scan. The
 *   field is set back to the saved value through the native value setter plus
 *   an "input" event (the way React notices a change), the Enter is swallowed
 *   (no form submit, no pick in a search list), and onScan gets the code;
 * - a short fast burst that is not a code is typed back into the field.
 *
 * GS (ASCII 29, the GS1 field separator) arrives as Ctrl+] from most scanners,
 * or as Alt+0029 typed on the number pad; both are put into the code.
 *
 * Several screens can listen at once (counter page, bill sheet over it): only
 * the one enabled last gets the scans.
 */
import { ScanBurst, type BurstEnd } from "@dsp/shared";
import { useEffect, useRef } from "react";

type Listener = { onScan: (raw: string) => void; minLength: number };
const listeners: Listener[] = [];
const burst = new ScanBurst(6, 35, 4);
const GS = "\u001d";
/** A burst without Enter ends after this pause. */
const END_MS = 100;

type Field = HTMLInputElement | HTMLTextAreaElement;
let saved: { el: Field; value: string; start: number | null; end: number | null } | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let altDigits = "";
let swallowPress = false;

const fieldOf = (el: Element | null): Field | null => (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el : null);

function caret(el: Field) {
  try {
    return { start: el.selectionStart, end: el.selectionEnd };
  } catch {
    return { start: null, end: null };
  }
}

/** Change a React-controlled field's value so React's onChange runs. */
function setFieldValue(el: Field, value: string, at: number | null) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  if (at != null) {
    try {
      el.setSelectionRange(at, at);
    } catch {
      // number / month inputs have no caret
    }
  }
}

function finish(end: BurstEnd | undefined) {
  clearTimeout(timer);
  const s = saved;
  saved = null;
  if (!end) return;
  const top = listeners.at(-1);
  if (end.scan && top && end.scan.replace(/\u001d/g, "").length >= top.minLength) {
    // Take back the first characters that reached the field before the burst was recognised.
    if (s && s.el.isConnected && s.el.value !== s.value) setFieldValue(s.el, s.value, s.start);
    top.onScan(end.scan);
    return;
  }
  // Fast typing, not a code: put the held-back characters in after all.
  const text = (end.scan ?? end.replay ?? "").replace(/\u001d/g, "");
  if (s && text && document.activeElement === s.el && s.el.isConnected) {
    const at = s.start ?? s.value.length;
    setFieldValue(s.el, s.value.slice(0, at) + text + s.value.slice(s.end ?? at), at + text.length);
  }
}

function addChar(ch: string, t: number, e: KeyboardEvent | null) {
  if (burst.length && t - burst.lastAt > burst.gap) finish(burst.end());
  if (!burst.length) {
    const el = fieldOf(document.activeElement);
    saved = el ? { el, value: el.value, ...caret(el) } : null;
  }
  burst.minLength = listeners.at(-1)?.minLength ?? 6;
  const r = burst.key(ch, t);
  if (e && (r.hold || ch === GS)) {
    e.preventDefault();
    e.stopPropagation();
  }
  clearTimeout(timer);
  timer = setTimeout(() => finish(burst.end()), END_MS);
}

function onKeyDown(e: KeyboardEvent) {
  if (!listeners.length || e.isComposing) return;
  const t = e.timeStamp || performance.now();
  // GS as Ctrl+] (or a layout that gives the control character itself), only inside a burst.
  if (burst.length && (e.key === GS || e.keyCode === 29 || (e.ctrlKey && !e.altKey && (e.key === "]" || e.code === "BracketRight")))) return addChar(GS, t, e);
  // Alt + number-pad digits: an Alt code (finished on Alt key-up).
  if (e.altKey && !e.ctrlKey && /^Numpad\d$/.test(e.code)) {
    altDigits += e.code.slice(6);
    e.preventDefault();
    return;
  }
  if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) return addChar(e.key, t, e);
  if ((e.key === "Enter" || e.key === "Tab") && burst.length) {
    const end = burst.end();
    const top = listeners.at(-1);
    if (end?.scan && top && end.scan.replace(/\u001d/g, "").length >= top.minLength) {
      e.preventDefault();
      e.stopPropagation();
    }
    finish(end);
  }
}

function onKeyUp(e: KeyboardEvent) {
  if (e.key !== "Alt" || !altDigits) return;
  const code = Number(altDigits);
  altDigits = "";
  if (!listeners.length || !code || code > 255) return;
  // Windows still types the Alt-code character after this; that one is dropped in onKeyPress.
  swallowPress = true;
  setTimeout(() => (swallowPress = false), 50);
  addChar(String.fromCharCode(code), e.timeStamp || performance.now(), null);
}

function onKeyPress(e: KeyboardEvent) {
  if (!swallowPress) return;
  swallowPress = false;
  e.preventDefault();
  e.stopPropagation();
}

function attach() {
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("keyup", onKeyUp, true);
  window.addEventListener("keypress", onKeyPress, true);
}
function detach() {
  window.removeEventListener("keydown", onKeyDown, true);
  window.removeEventListener("keyup", onKeyUp, true);
  window.removeEventListener("keypress", onKeyPress, true);
  clearTimeout(timer);
  burst.end();
  saved = null;
}

/** Call `onScan` with the raw text of each scan while `enabled` (default true). */
export function useBarcodeScanner(onScan: (raw: string) => void, opts: { enabled?: boolean; minLength?: number } = {}) {
  const cb = useRef(onScan);
  cb.current = onScan;
  const enabled = opts.enabled ?? true;
  const minLength = opts.minLength ?? 6;
  useEffect(() => {
    if (!enabled) return;
    const l: Listener = { onScan: (raw) => cb.current(raw), minLength };
    listeners.push(l);
    if (listeners.length === 1) attach();
    return () => {
      listeners.splice(listeners.indexOf(l), 1);
      if (!listeners.length) detach();
    };
  }, [enabled, minLength]);
}

/** Text typed into a search box that is a code rather than a medicine name. */
export const looksLikeCode = (s: string) => {
  const t = s.trim();
  return /^\d{8,14}$/.test(t) || /^DK\d{7}$/i.test(t) || /^(\]\w\d)?(01\d{14}|\(01\)\d{14})/.test(t);
};

let audio: AudioContext | null = null;
/** Short high beep for a good scan, low double beep for a problem. Also buzzes a phone. */
export function playBeep(ok = true) {
  try {
    audio ??= new AudioContext();
    if (audio.state === "suspended") void audio.resume();
    const tones: [number, number, number][] = ok ? [[1760, 0, 0.07]] : [[330, 0, 0.13], [330, 0.2, 0.13]];
    for (const [freq, at, len] of tones) {
      const o = audio.createOscillator();
      const g = audio.createGain();
      o.type = ok ? "sine" : "square";
      o.frequency.value = freq;
      const t0 = audio.currentTime + at;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(ok ? 0.25 : 0.15, t0 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + len);
      o.connect(g).connect(audio.destination);
      o.start(t0);
      o.stop(t0 + len + 0.02);
    }
  } catch {
    // No audio (old browser, or blocked): the toast still shows.
  }
  vibrate(ok ? 40 : [90, 60, 90]);
}

export function vibrate(pattern: number | number[]) {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    // Not supported (desktop, iOS).
  }
}
