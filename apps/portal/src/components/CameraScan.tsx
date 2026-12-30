/**
 * Scan barcodes with the device camera (back camera first).
 *
 * Uses the browser's own BarcodeDetector when it reads every format we need
 * (Chrome on Android / macOS); otherwise (iPhone Safari, Firefox, Chrome on
 * Windows) the ZXing WebAssembly reader from the `barcode-detector` ponyfill,
 * loaded only when the camera opens. Its .wasm file is bundled with the portal
 * (no CDN), so it also works when only our own site is reachable.
 *
 * Only the part of the picture inside the aim box (a little larger) is read:
 * faster on slow phones, and the strip next to the one being scanned is ignored.
 */
import { ArrowsClockwise, Flashlight, Keyboard, MagnifyingGlassPlus, Warning } from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Sheet } from "./ui";

/** Pharmacy packs: EAN/UPC on strips and boxes, Code 128 (our stickers), GS1 QR / DataMatrix. */
const FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "qr_code", "data_matrix"];
const NEED_NATIVE = ["ean_13", "code_128", "qr_code", "data_matrix"];
const SAME_CODE_MS = 2000;
const SCAN_EVERY_MS = 120;

type Detected = { rawValue: string; format?: string };
type Detector = { detect(src: CanvasImageSource): Promise<Detected[]> };
type DetectorCtor = { new (o: { formats: string[] }): Detector; getSupportedFormats(): Promise<string[]> };

let detectorPromise: Promise<{ detector: Detector; engine: "native" | "zxing" }> | null = null;

/** One detector for the whole page; the fallback (≈1 MB wasm) loads on first use. */
export function loadDetector() {
  detectorPromise ??= (async () => {
    const Native = (globalThis as { BarcodeDetector?: DetectorCtor }).BarcodeDetector;
    if (Native) {
      try {
        const have = await Native.getSupportedFormats();
        if (NEED_NATIVE.every((f) => have.includes(f))) return { detector: new Native({ formats: FORMATS.filter((f) => have.includes(f)) }), engine: "native" as const };
      } catch {
        // fall through to ZXing
      }
    }
    const [{ BarcodeDetector, prepareZXingModule }, wasm] = await Promise.all([import("barcode-detector/ponyfill"), import("zxing-wasm/reader/zxing_reader.wasm?url")]);
    prepareZXingModule({ overrides: { locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? wasm.default : prefix + path) } });
    return { detector: new BarcodeDetector({ formats: FORMATS as never }) as unknown as Detector, engine: "zxing" as const };
  })();
  detectorPromise.catch(() => {
    detectorPromise = null; // let "Try again" load it again (e.g. after going online)
  });
  return detectorPromise;
}

// ─── Beep + vibrate ────────────────────────────────────────────────────────
let audio: AudioContext | null = null;
export function beep() {
  try {
    audio ??= new AudioContext();
    if (audio.state === "suspended") void audio.resume();
    const o = audio.createOscillator();
    const g = audio.createGain();
    o.frequency.value = 1760;
    o.type = "square";
    g.gain.setValueAtTime(0.08, audio.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + 0.09);
    o.connect(g).connect(audio.destination);
    o.start();
    o.stop(audio.currentTime + 0.1);
  } catch {
    // no sound is fine
  }
  navigator.vibrate?.(60);
}

type CamError = { kind: "https" | "permission" | "nocamera" | "busy" | "engine" | "other"; message: string };

function cameraError(e: unknown): CamError {
  const name = (e as { name?: string })?.name;
  if (name === "NotAllowedError" || name === "SecurityError")
    return { kind: "permission", message: "Camera access is blocked for this site." };
  if (name === "NotFoundError" || name === "OverconstrainedError" || name === "DevicesNotFoundError") return { kind: "nocamera", message: "No camera was found on this device." };
  if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError") return { kind: "busy", message: "The camera is being used by another app or tab. Close it and try again." };
  return { kind: "other", message: e instanceof Error ? e.message : String(e) };
}

type TrackCaps = MediaTrackCapabilities & { torch?: boolean; zoom?: { min: number; max: number; step?: number } };

/**
 * The live camera with an aim box. `onCode` gets each read (raw text). In
 * continuous mode the same code is ignored until it has been out of view for 2 s.
 */
export function CameraView({ active, onCode, continuous = false, className = "", tall = false, ignore }: { active: boolean; onCode: (raw: string) => void; continuous?: boolean; className?: string; tall?: boolean; ignore?: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const cb = useRef(onCode);
  cb.current = onCode;
  const [error, setError] = useState<CamError | null>(null);
  const [starting, setStarting] = useState(true);
  const [engine, setEngine] = useState<"native" | "zxing" | null>(null);
  const [torch, setTorch] = useState<boolean | null>(null); // null = not supported
  const [zoom, setZoom] = useState<{ min: number; max: number; step: number; value: number } | null>(null);
  const [cams, setCams] = useState<MediaDeviceInfo[]>([]);
  const [camIdx, setCamIdx] = useState(-1); // -1 = "back camera" by facingMode
  const [last, setLast] = useState<{ code: string; n: number } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const seen = useRef<{ code: string; at: number } | null>(null);

  const stop = useCallback(() => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    if (video.current) video.current.srcObject = null;
  }, []);

  useEffect(() => {
    if (!active) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setError(null);
    setStarting(true);
    (async () => {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        setError({ kind: "https", message: "The camera only works on the secure (https://) address of the portal." });
        return;
      }
      const loading = loadDetector();
      let s: MediaStream;
      try {
        const cam = camIdx >= 0 ? cams[camIdx] : undefined;
        s = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: cam ? { deviceId: { exact: cam.deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } } : { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        });
      } catch (e) {
        if (live) setError(cameraError(e));
        return;
      }
      if (!live) {
        s.getTracks().forEach((t) => t.stop());
        return;
      }
      stream.current = s;
      const v = video.current!;
      v.srcObject = s;
      await v.play().catch(() => {});
      const track = s.getVideoTracks()[0]!;
      const caps = (track.getCapabilities?.() ?? {}) as TrackCaps;
      const settings = track.getSettings() as MediaTrackSettings & { zoom?: number; torch?: boolean };
      setTorch(caps.torch ? Boolean(settings.torch) : null);
      setZoom(caps.zoom && caps.zoom.max > caps.zoom.min ? { min: caps.zoom.min, max: Math.min(caps.zoom.max, 8), step: caps.zoom.step || 0.1, value: settings.zoom ?? caps.zoom.min } : null);
      // Close-up strips need continuous focus; not every camera has it.
      track.applyConstraints({ advanced: [{ focusMode: "continuous" } as MediaTrackConstraintSet] }).catch(() => {});
      navigator.mediaDevices
        .enumerateDevices()
        .then((d) => live && setCams(d.filter((x) => x.kind === "videoinput")))
        .catch(() => {});

      let det: Detector;
      try {
        const got = await loading;
        det = got.detector;
        if (live) setEngine(got.engine);
      } catch {
        if (live) setError({ kind: "engine", message: "The barcode reader could not load. Check the internet and try again." });
        return;
      }
      if (!live) return;
      setStarting(false);
      // A code just read elsewhere (the counter camera that opened this bill) is not read again while it stays in view.
      if (ignore) seen.current = { code: ignore, at: Date.now() };
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
      const tick = async () => {
        if (!live) return;
        try {
          if (!document.hidden && v.readyState >= 2 && v.videoWidth) {
            const src = aimCrop(v, box.current, canvas, ctx);
            const found = await det.detect(src);
            const raw = found.find((f) => f.rawValue)?.rawValue;
            if (raw && live) {
              const now = Date.now();
              const prev = seen.current;
              seen.current = { code: raw, at: now };
              if (!(continuous && prev && prev.code === raw && now - prev.at < SAME_CODE_MS)) {
                beep();
                setLast((l) => ({ code: raw, n: (l?.n ?? 0) + 1 }));
                cb.current(raw);
                if (!continuous) return; // one read: the parent closes us
              }
            }
          }
        } catch {
          // a frame that can't be read; try the next one
        }
        if (live) timer = setTimeout(tick, SCAN_EVERY_MS);
      };
      void tick();
    })();
    return () => {
      live = false;
      clearTimeout(timer);
      stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, camIdx, attempt, continuous, stop]);

  const track = () => stream.current?.getVideoTracks()[0];
  const setTorchOn = (on: boolean) =>
    track()
      ?.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] })
      .then(() => setTorch(on))
      .catch(() => setTorch(null));
  const setZoomTo = (value: number) => {
    setZoom((z) => (z ? { ...z, value } : z));
    track()
      ?.applyConstraints({ advanced: [{ zoom: value } as MediaTrackConstraintSet] })
      .catch(() => {});
  };
  // "Switch camera" walks through all cameras (phones can have 3–4 back lenses).
  const nextCam = () => setCamIdx((i) => (cams.length ? (i + 1) % cams.length : -1));

  if (error) return <CameraErrorBox error={error} onRetry={() => setAttempt((a) => a + 1)} className={className} />;
  return (
    <div className={className}>
      <div className={`relative overflow-hidden rounded-2xl bg-ink ${tall ? "h-[62dvh]" : "aspect-[4/3]"}`}>
        <video ref={video} className="absolute inset-0 h-full w-full object-cover" playsInline muted autoPlay />
        {/* Aim box: a wide window for 1D barcodes on strips, tall enough for QR / DataMatrix. */}
        <div ref={box} className="pointer-events-none absolute top-1/2 left-1/2 h-[46%] w-[80%] -translate-x-1/2 -translate-y-1/2 rounded-xl shadow-[0_0_0_100vmax_rgba(0,0,0,0.38)] ring-2 ring-white/90">
          <div className="absolute inset-x-3 top-1/2 h-0.5 -translate-y-1/2 bg-ember/80" />
        </div>
        {starting && <p className="absolute inset-x-0 bottom-3 text-center text-sm text-white/90">Starting the camera…</p>}
        {last && (
          <div className="absolute inset-x-3 top-3 truncate rounded-xl bg-ink/75 px-3 py-2 text-center font-mono text-sm text-white" aria-live="polite">
            ✓ {last.code}
            {continuous && last.n > 1 ? <span className="ml-2 text-white/60">· {last.n} reads</span> : null}
          </div>
        )}
        <div className="absolute inset-x-3 bottom-3 flex items-center justify-end gap-2">
          {torch !== null && (
            <button type="button" className={`grid size-11 place-items-center rounded-full ${torch ? "bg-amber-soft text-ink" : "bg-ink/70 text-white"}`} onClick={() => setTorchOn(!torch)} aria-label={torch ? "Torch off" : "Torch on"} aria-pressed={torch}>
              <Flashlight size={20} weight={torch ? "fill" : "regular"} />
            </button>
          )}
          {cams.length > 1 && (
            <button type="button" className="grid size-11 place-items-center rounded-full bg-ink/70 text-white" onClick={nextCam} aria-label="Switch camera">
              <ArrowsClockwise size={20} />
            </button>
          )}
        </div>
      </div>
      {zoom && (
        <label className="mt-3 flex items-center gap-3 text-sm text-muted">
          <MagnifyingGlassPlus size={18} />
          <span className="sr-only">Zoom</span>
          <input type="range" className="w-full accent-ember" min={zoom.min} max={zoom.max} step={zoom.step} value={zoom.value} onChange={(e) => setZoomTo(Number(e.target.value))} />
          <span className="num w-10 text-right">{zoom.value.toFixed(1)}×</span>
        </label>
      )}
      <p className="mt-2 text-xs text-faint">
        Hold the barcode inside the box, 10–20 cm away.{continuous ? " To scan the same code again, move it out of view for 2 seconds." : ""}
        {engine === "zxing" ? " (Reader: built-in)" : ""}
      </p>
    </div>
  );
}

/** Copies the aim box (+15 % margin) of the video frame into the canvas, at most 1280 px wide. */
function aimCrop(v: HTMLVideoElement, boxEl: HTMLDivElement | null, canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D): CanvasImageSource {
  const vw = v.videoWidth;
  const vh = v.videoHeight;
  const vr = v.getBoundingClientRect();
  const br = boxEl?.getBoundingClientRect();
  let sx = 0;
  let sy = 0;
  let sw = vw;
  let sh = vh;
  if (br && vr.width && vr.height) {
    // object-fit: cover — the video is scaled to fill and centred.
    const scale = Math.max(vr.width / vw, vr.height / vh);
    const ox = (vr.width - vw * scale) / 2;
    const oy = (vr.height - vh * scale) / 2;
    const mx = br.width * 0.15;
    const my = br.height * 0.15;
    sx = Math.max(0, (br.left - vr.left - mx - ox) / scale);
    sy = Math.max(0, (br.top - vr.top - my - oy) / scale);
    sw = Math.min(vw - sx, (br.width + 2 * mx) / scale);
    sh = Math.min(vh - sy, (br.height + 2 * my) / scale);
  }
  const k = Math.min(1, 1280 / sw);
  canvas.width = Math.round(sw * k);
  canvas.height = Math.round(sh * k);
  ctx.drawImage(v, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export function CameraErrorBox({ error, onRetry, className = "" }: { error: CamError; onRetry: () => void; className?: string }) {
  return (
    <div role="alert" className={`rounded-2xl bg-ember-soft p-4 text-sm ${className}`}>
      <p className="flex items-center gap-2 font-semibold text-ember-deep">
        <Warning size={18} weight="fill" /> {error.message}
      </p>
      {error.kind === "permission" && (
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-ink-2">
          <li>
            In Chrome, tap the <b>🔒 / ⓘ icon</b> left of the web address.
          </li>
          <li>
            Tap <b>Permissions</b> (or <b>Site settings</b>) → <b>Camera</b> → <b>Allow</b>.
          </li>
          <li>Come back here and tap Try again.</li>
          <li className="text-muted">iPhone: Settings → Safari → Camera → Allow.</li>
        </ol>
      )}
      {error.kind === "https" && <p className="mt-2 text-ink-2">Open the portal with its https:// link (not an http:// or IP address), then try again.</p>}
      {error.kind === "nocamera" && <p className="mt-2 text-ink-2">Use a phone as the scanner, a USB barcode scanner, or type the code.</p>}
      <button type="button" className="btn btn-primary btn-sm mt-3" onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}

/** Small "type the code" box, shown on request so the phone keyboard doesn't pop up over the camera. */
export function TypeCode({ onCode, label = "Type code" }: { onCode: (raw: string) => void; label?: string }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    onCode(t);
    setText("");
  };
  if (!open)
    return (
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(true)}>
        <Keyboard size={16} /> {label}
      </button>
    );
  return (
    <form onSubmit={submit} className="flex gap-2">
      <input className="input flex-1 font-mono" value={text} onChange={(e) => setText(e.target.value)} placeholder="Barcode / DK code" aria-label="Barcode" autoFocus autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={500} />
      <button type="submit" className="btn btn-primary shrink-0" disabled={!text.trim()}>
        Add
      </button>
    </form>
  );
}

export function CameraScanSheet({ open, onClose, onCode, title = "Scan barcode", continuous = false, ignore }: { open: boolean; onClose: () => void; onCode: (raw: string) => void; title?: string; continuous?: boolean; ignore?: string }) {
  const got = (raw: string) => {
    onCode(raw);
    if (!continuous) onClose();
  };
  return (
    <Sheet open={open} onClose={onClose} title={title}>
      {open && <CameraView active={open} onCode={got} continuous={continuous} ignore={ignore} />}
      <div className="mt-3 flex items-center justify-between gap-2">
        <TypeCode onCode={got} />
        <button type="button" className="btn btn-primary" onClick={onClose}>
          Done
        </button>
      </div>
    </Sheet>
  );
}
