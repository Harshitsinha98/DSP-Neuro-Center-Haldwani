import { motion, useReducedMotion, useScroll, useTransform, type MotionValue } from "motion/react";
import { useRef } from "react";

function Word({ children, progress, range }: { children: string; progress: MotionValue<number>; range: [number, number] }) {
  const opacity = useTransform(progress, range, [0.16, 1]);
  return (
    <span className="relative mr-[0.26em] inline-block">
      <motion.span style={{ opacity }}>{children}</motion.span>
    </span>
  );
}

/** A large statement whose words light up one by one as it scrolls through the viewport. */
export default function Statement({ text, eyebrow }: { text: string; eyebrow: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const reduce = useReducedMotion();
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start 0.85", "end 0.45"] });
  const words = text.split(" ");
  return (
    <div className="container-x py-28 sm:py-40">
      <p className="eyebrow">{eyebrow}</p>
      <p ref={ref} className="display mt-8 max-w-5xl text-[clamp(1.9rem,4.6vw,4rem)] leading-[1.18] text-ink">
        {reduce
          ? text
          : words.map((w, i) => (
              <Word key={i} progress={scrollYProgress} range={[i / words.length, (i + 1) / words.length]}>
                {w}
              </Word>
            ))}
      </p>
    </div>
  );
}
