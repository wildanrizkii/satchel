import { forwardRef, useEffect, useId, useImperativeHandle, useRef, type RefObject } from "react";
import { cn } from "../../lib/utils";

export type LookoutMood =
  | "neutral"
  | "reading"
  | "secret"
  | "peek"
  | "happy"
  | "sad"
  | "sleepy";

export interface LookoutHandle {
  peek: (at: { x: number; y: number }, ms?: number) => void;
}

export interface LookoutMascotProps {
  cardRef: RefObject<HTMLElement | null>;
  formRef: RefObject<HTMLFormElement | null>;
  moodOverride?: LookoutMood | null;
  size?: number;
  className?: string;
}

const LID: Record<LookoutMood, number> = {
  neutral: -30,
  reading: -32,
  secret: -20,
  peek: -38,
  happy: -25,
  sad: -27,
  sleepy: -13,
};

const BROWS: Record<LookoutMood, { left: string; right: string }> = {
  neutral: { left: "translateY(0)", right: "translateY(0)" },
  reading: { left: "translateY(-1px)", right: "translateY(-1px)" },
  secret: {
    left: "translateY(-2px) rotate(-6deg)",
    right: "translateY(-2px) rotate(6deg)",
  },
  peek: { left: "translateY(-6px)", right: "translateY(-6px)" },
  happy: { left: "translateY(-3px)", right: "translateY(-3px)" },
  sad: {
    left: "translateY(2px) rotate(-14deg)",
    right: "translateY(2px) rotate(14deg)",
  },
  sleepy: { left: "translateY(4px)", right: "translateY(4px)" },
};

const MOUTH: Record<LookoutMood, string> = {
  neutral: "M52 91 Q60 93.5 68 91 Q60 93.5 52 91",
  reading: "M53 91 Q60 92.5 67 91 Q60 92.5 53 91",
  secret: "M54 92 Q60 90 66 92 Q60 90 54 92",
  peek: "M56 89 Q60 97 64 89 Q60 82 56 89",
  happy: "M49 89 Q60 100 71 89 Q60 100 49 89",
  sad: "M51 95 Q60 87.5 69 95 Q60 87.5 51 95",
  sleepy: "M55 92 Q60 92.2 65 92 Q60 92.2 55 92",
};

const FONT_PROPS = [
  "fontFamily",
  "fontSize",
  "fontWeight",
  "fontStyle",
  "fontVariant",
  "fontStretch",
  "letterSpacing",
  "wordSpacing",
  "textTransform",
] as const;

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

export const LookoutMascot = forwardRef<LookoutHandle, LookoutMascotProps>(
  ({ cardRef, formRef, moodOverride = null, size = 176, className }, ref) => {
    const uid = useId().replace(/:/g, "");
    const clip0 = `lookout-clip-0-${uid}`;
    const clip1 = `lookout-clip-1-${uid}`;

    const hostRef = useRef<HTMLDivElement>(null);
    const pupil0Ref = useRef<SVGGElement>(null);
    const pupil1Ref = useRef<SVGGElement>(null);
    const lid0Ref = useRef<SVGRectElement>(null);
    const lid1Ref = useRef<SVGRectElement>(null);
    const browLeftRef = useRef<SVGPathElement>(null);
    const browRightRef = useRef<SVGPathElement>(null);
    const mouthRef = useRef<SVGPathElement>(null);

    const apiRef = useRef<{
      peek: (at: { x: number; y: number }, ms?: number) => void;
      setMoodOverride: (next: LookoutMood | null) => void;
    }>({
      peek: () => {},
      setMoodOverride: () => {},
    });

    useImperativeHandle(ref, () => ({
      peek: (at, ms = 1400) => {
        apiRef.current.peek(at, ms);
      },
    }));

    useEffect(() => {
      apiRef.current.setMoodOverride(moodOverride ?? null);
    }, [moodOverride]);

    useEffect(() => {
      const host = hostRef.current;
      const card = cardRef.current;
      const form = formRef.current;
      const browLeft = browLeftRef.current;
      const browRight = browRightRef.current;
      const mouth = mouthRef.current;
      if (!host || !browLeft || !browRight || !mouth) return;

      const pupils = [pupil0Ref.current, pupil1Ref.current];
      const lids = [lid0Ref.current, lid1Ref.current];
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");

      // Offscreen mirror span used to estimate caret X inside text/email inputs.
      const mirror = document.createElement("span");
      mirror.setAttribute("aria-hidden", "true");
      mirror.style.cssText =
        "position:absolute;visibility:hidden;white-space:pre;left:-9999px;top:-9999px;pointer-events:none;";
      document.body.appendChild(mirror);
      let maskWidth = 0;

      const adoptFieldFont = (el: HTMLInputElement | HTMLTextAreaElement) => {
        const cs = getComputedStyle(el);
        for (const p of FONT_PROPS) {
          mirror.style[p] = cs[p];
        }
        mirror.textContent = "•";
        maskWidth = mirror.getBoundingClientRect().width;
      };

      const caretPoint = (el: HTMLInputElement | HTMLTextAreaElement) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        const centre = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        if (cs.direction === "rtl" || !["left", "start"].includes(cs.textAlign)) {
          return centre;
        }
        const upTo = el.selectionStart ?? el.value.length;
        let w = 0;
        if (el instanceof HTMLInputElement && el.type === "password") {
          w = maskWidth * upTo;
        } else {
          mirror.textContent = el.value.slice(0, upTo);
          w = upTo ? mirror.getBoundingClientRect().width : 0;
        }
        const inset =
          (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.borderLeftWidth) || 0);
        return {
          x: r.left + clamp(inset + w - el.scrollLeft, inset, Math.max(inset, r.width - 8)),
          y: centre.y,
        };
      };

      const gaze = { x: -0.9, y: 0.55 };
      const target = { x: -0.9, y: 0.55 };
      const lid = { y: LID.secret, target: LID.secret, blinkTo: null as number | null };
      let expr: LookoutMood = "secret";
      let mood: "auto" | LookoutMood = "secret";
      let rect = host.getBoundingClientRect();
      let focused: HTMLInputElement | HTMLTextAreaElement | null = null;
      let pointer: { x: number; y: number } | null = null;
      let pointerDirty = false;
      let peekTarget: { x: number; y: number } | null = null;
      let sleepy = false;
      let raf = 0;
      let blinkTimer = 0;
      let blinkBack = 0;
      let idleTimer = 0;
      let peekTimer = 0;
      let decideTimer = 0;
      let lastArm = 0;
      let firstBlink = true;

      const paint = () => {
        const pupilTransform = `translate(${(gaze.x * 6).toFixed(2)}px, ${(gaze.y * 5).toFixed(2)}px)`;
        for (const p of pupils) {
          if (p) p.style.transform = pupilTransform;
        }
        const lidTransform = `translateY(${lid.y.toFixed(2)}px)`;
        for (const l of lids) {
          if (l) l.style.transform = lidTransform;
        }
      };

      const aimAt = (px: number, py: number) => {
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height * 0.5;
        const denomX = rect.width * 1.6 || 1;
        const denomY = rect.height * 1.6 || 1;
        target.x = clamp((px - cx) / denomX, -1, 1);
        target.y = clamp((py - cy) / denomY, -1, 1);
      };

      const setExpr = (next: LookoutMood) => {
        if (next === expr) return;
        expr = next;
        lid.target = LID[next];
        browLeft.style.transform = BROWS[next].left;
        browRight.style.transform = BROWS[next].right;
        mouth.setAttribute("d", MOUTH[next]);
      };

      const tick = () => {
        raf = 0;
        if (pointerDirty) {
          pointerDirty = false;
          if (pointer && !focused && !peekTarget && !sleepy && mood === "auto") {
            aimAt(pointer.x, pointer.y);
          }
        }
        const lidGoal = lid.blinkTo !== null ? lid.blinkTo : lid.target;
        if (reduce.matches) {
          gaze.x = target.x;
          gaze.y = target.y;
          lid.y = lidGoal;
          paint();
          return;
        }
        gaze.x += (target.x - gaze.x) * 0.18;
        gaze.y += (target.y - gaze.y) * 0.18;
        lid.y += (lidGoal - lid.y) * (lid.blinkTo !== null ? 0.55 : 0.28);
        paint();
        const moving =
          Math.abs(target.x - gaze.x) > 0.002 ||
          Math.abs(target.y - gaze.y) > 0.002 ||
          Math.abs(lidGoal - lid.y) > 0.05;
        if (moving) {
          raf = requestAnimationFrame(tick);
        } else {
          gaze.x = target.x;
          gaze.y = target.y;
          lid.y = lidGoal;
          paint();
        }
      };

      const wake = () => {
        if (!raf) raf = requestAnimationFrame(tick);
      };

      const lookAway = () => {
        const f = focused ? focused.getBoundingClientRect() : null;
        const fieldIsRight = f
          ? f.left + f.width / 2 > rect.left + rect.width / 2
          : true;
        target.x = fieldIsRight ? -0.9 : 0.9;
        target.y = 0.55;
      };

      const restPose = () => {
        target.x = 0.45;
        target.y = 0.1;
      };

      const decide = () => {
        const secretField =
          focused instanceof HTMLInputElement && focused.type === "password";
        if (mood !== "auto") {
          setExpr(mood);
        } else if (peekTarget) {
          setExpr("peek");
        } else if (secretField) {
          setExpr("secret");
        } else if (focused) {
          setExpr("reading");
        } else if (sleepy) {
          setExpr("sleepy");
        } else {
          setExpr("neutral");
        }

        if (peekTarget) {
          aimAt(peekTarget.x, peekTarget.y);
        } else if (expr === "secret" || (mood === "secret" && !focused)) {
          lookAway();
        } else if (focused) {
          const p = caretPoint(focused);
          aimAt(p.x, p.y);
        } else if (expr === "sleepy") {
          target.x = 0;
          target.y = 0.5;
        } else if (pointer && mood === "auto") {
          aimAt(pointer.x, pointer.y);
        } else {
          restPose();
        }
        wake();
      };

      const scheduleDecide = () => {
        if (decideTimer) return;
        decideTimer = window.setTimeout(() => {
          decideTimer = 0;
          decide();
        }, 0);
      };

      const armIdle = (force = false) => {
        const now = performance.now();
        if (!force && now - lastArm < 800 && !sleepy) return;
        lastArm = now;
        window.clearTimeout(idleTimer);
        if (sleepy) {
          sleepy = false;
          scheduleDecide();
        }
        if (!reduce.matches) {
          idleTimer = window.setTimeout(() => {
            sleepy = true;
            scheduleDecide();
          }, 8000);
        }
      };

      const doBlink = () => {
        if (reduce.matches || document.hidden) return;
        lid.blinkTo = 0;
        wake();
        blinkBack = window.setTimeout(() => {
          lid.blinkTo = null;
          wake();
          if (Math.random() < 0.18) {
            blinkTimer = window.setTimeout(doBlink, 180);
          } else {
            scheduleBlink();
          }
        }, 110);
      };

      const scheduleBlink = () => {
        window.clearTimeout(blinkTimer);
        if (reduce.matches || document.hidden) return;
        const delay = firstBlink
          ? 6500 + Math.random() * 2500
          : 2500 + Math.random() * 3500;
        firstBlink = false;
        blinkTimer = window.setTimeout(doBlink, delay);
      };

      const peek = (at: { x: number; y: number }, ms = 1400) => {
        rect = host.getBoundingClientRect();
        peekTarget = at;
        scheduleDecide();
        window.clearTimeout(peekTimer);
        peekTimer = window.setTimeout(() => {
          peekTarget = null;
          scheduleDecide();
        }, ms);
      };

      const setMoodOverride = (next: LookoutMood | null) => {
        mood = next ?? "auto";
        if (next) armIdle(true);
        scheduleDecide();
      };

      apiRef.current.peek = peek;
      apiRef.current.setMoodOverride = setMoodOverride;

      const live = () => {
        if (mood === "secret") {
          mood = "auto";
          scheduleDecide();
        }
      };

      const onFocusIn = (e: FocusEvent) => {
        const t = e.target;
        if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) {
          focused = t;
          adoptFieldFont(focused);
          rect = host.getBoundingClientRect();
          armIdle(true);
          scheduleDecide();
        }
      };

      const onFocusOut = () => {
        focused = null;
        scheduleDecide();
      };

      const onInput = () => {
        armIdle();
        if (focused) scheduleDecide();
      };

      const onSelectionChange = () => {
        if (focused && document.activeElement === focused) scheduleDecide();
      };

      const onPointerMove = (e: PointerEvent) => {
        pointer = { x: e.clientX, y: e.clientY };
        pointerDirty = true;
        armIdle();
        wake();
      };

      const onLayoutChange = () => {
        rect = host.getBoundingClientRect();
        scheduleDecide();
      };

      card?.addEventListener("pointerdown", live, true);
      card?.addEventListener("focusin", live, true);
      form?.addEventListener("focusin", onFocusIn);
      form?.addEventListener("focusout", onFocusOut);
      form?.addEventListener("input", onInput);
      document.addEventListener("selectionchange", onSelectionChange);
      window.addEventListener("pointermove", onPointerMove, { passive: true });
      window.addEventListener("resize", onLayoutChange);
      window.addEventListener("scroll", onLayoutChange, { passive: true, capture: true });

      rect = host.getBoundingClientRect();
      armIdle(true);
      scheduleBlink();
      decide();
      paint();

      return () => {
        card?.removeEventListener("pointerdown", live, true);
        card?.removeEventListener("focusin", live, true);
        form?.removeEventListener("focusin", onFocusIn);
        form?.removeEventListener("focusout", onFocusOut);
        form?.removeEventListener("input", onInput);
        document.removeEventListener("selectionchange", onSelectionChange);
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("resize", onLayoutChange);
        window.removeEventListener("scroll", onLayoutChange, true);
        if (raf) cancelAnimationFrame(raf);
        window.clearTimeout(blinkTimer);
        window.clearTimeout(blinkBack);
        window.clearTimeout(idleTimer);
        window.clearTimeout(peekTimer);
        window.clearTimeout(decideTimer);
        mirror.remove();
      };
    }, [cardRef, formRef]);

    return (
      <div
        ref={hostRef}
        data-slot="lookout"
        className={cn("pointer-events-none inline-block select-none", className)}
        style={{ width: size, height: size }}
      >
        <svg
          viewBox="0 0 120 120"
          width={size}
          height={size}
          aria-hidden="true"
          focusable="false"
          className="block overflow-visible"
        >
          <defs>
            <clipPath id={clip0}>
              <ellipse cx="41" cy="64" rx="13.5" ry="15.5" />
            </clipPath>
            <clipPath id={clip1}>
              <ellipse cx="79" cy="64" rx="13.5" ry="15.5" />
            </clipPath>
          </defs>

          <circle
            cx="60"
            cy="62"
            r="52"
            fill="var(--surface)"
            stroke="var(--border-strong)"
            strokeWidth="1.5"
          />

          <g data-slot="eye">
            <ellipse
              cx="41"
              cy="64"
              rx="13.5"
              ry="15.5"
              fill="var(--lookout-sclera)"
              stroke="var(--border)"
              strokeWidth="1"
            />
            <g ref={pupil0Ref}>
              <circle cx="41" cy="64" r="7.5" fill="var(--lookout-iris)" />
              <circle cx="41" cy="64" r="3.6" fill="var(--lookout-pupil)" />
              <circle cx="38.4" cy="61" r="2" fill="var(--lookout-glint)" opacity="0.95" />
            </g>
            <g clipPath={`url(#${clip0})`}>
              <rect
                ref={lid0Ref}
                x="26"
                y="48"
                width="30"
                height="34"
                fill="var(--surface)"
                style={{ transform: `translateY(${LID.secret}px)` }}
              />
            </g>
          </g>

          <g data-slot="eye">
            <ellipse
              cx="79"
              cy="64"
              rx="13.5"
              ry="15.5"
              fill="var(--lookout-sclera)"
              stroke="var(--border)"
              strokeWidth="1"
            />
            <g ref={pupil1Ref}>
              <circle cx="79" cy="64" r="7.5" fill="var(--lookout-iris)" />
              <circle cx="79" cy="64" r="3.6" fill="var(--lookout-pupil)" />
              <circle cx="76.4" cy="61" r="2" fill="var(--lookout-glint)" opacity="0.95" />
            </g>
            <g clipPath={`url(#${clip1})`}>
              <rect
                ref={lid1Ref}
                x="64"
                y="48"
                width="30"
                height="34"
                fill="var(--surface)"
                style={{ transform: `translateY(${LID.secret}px)` }}
              />
            </g>
          </g>

          <path
            ref={browLeftRef}
            d="M30 44 Q41 38.5 52 44"
            fill="none"
            stroke="var(--fg)"
            strokeWidth="2.6"
            strokeLinecap="round"
            className="lookout-brow"
            style={{
              transform: BROWS.secret.left,
              transformOrigin: "41px 42px",
            }}
          />
          <path
            ref={browRightRef}
            d="M68 44 Q79 38.5 90 44"
            fill="none"
            stroke="var(--fg)"
            strokeWidth="2.6"
            strokeLinecap="round"
            className="lookout-brow"
            style={{
              transform: BROWS.secret.right,
              transformOrigin: "79px 42px",
            }}
          />

          <path
            ref={mouthRef}
            d={MOUTH.secret}
            fill="none"
            stroke="var(--fg)"
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="lookout-mouth"
          />
        </svg>
      </div>
    );
  },
);

LookoutMascot.displayName = "LookoutMascot";
