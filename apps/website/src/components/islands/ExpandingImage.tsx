import { motion, useMotionTemplate, useReducedMotion, useScroll, useTransform } from "motion/react";
import { useRef } from "react";

/**
 * A framed photo that grows to full-bleed as the visitor scrolls past it,
 * with a slow counter-zoom on the image itself. The caption slides in once
 * the frame has opened up.
 */
export default function ExpandingImage({ src, srcSet, alt, kicker, caption }: { src: string; srcSet: string; alt: string; kicker: string; caption: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start end", "end start"] });
  const inset = useTransform(scrollYProgress, [0.05, 0.45], [9, 0]);
  const radius = useTransform(scrollYProgress, [0.05, 0.45], [28, 0]);
  const clip = useMotionTemplate`inset(0 ${inset}% round ${radius}px)`;
  const scale = useTransform(scrollYProgress, [0, 1], [1.18, 1]);
  const y = useTransform(scrollYProgress, [0, 1], ["-6%", "6%"]);
  const captionY = useTransform(scrollYProgress, [0.2, 0.45], [40, 0]);
  const captionO = useTransform(scrollYProgress, [0.2, 0.4], [0, 1]);

  return (
    <div ref={ref} className="relative h-[78vh] min-h-[28rem] w-full overflow-hidden sm:h-[92vh]">
      <motion.div className="absolute inset-0 overflow-hidden" style={reduce ? undefined : { clipPath: clip }}>
        <motion.img
          src={src}
          srcSet={srcSet}
          sizes="100vw"
          alt={alt}
          loading="lazy"
          decoding="async"
          className="absolute inset-0 h-full w-full object-cover"
          style={reduce ? undefined : { scale, y }}
        />
        <div className="absolute inset-0 bg-gradient-to-t from-ink via-ink/35 to-transparent" />
      </motion.div>
      <motion.div className="container-x absolute inset-x-0 bottom-0 pb-10 text-paper sm:pb-16" style={reduce ? undefined : { y: captionY, opacity: captionO }}>
        <p className="eyebrow !text-paper/70">{kicker}</p>
        <p className="display mt-3 max-w-3xl text-[clamp(1.8rem,4.4vw,3.6rem)] [text-shadow:0_2px_24px_rgba(0,0,0,0.6)]">{caption}</p>
      </motion.div>
    </div>
  );
}
