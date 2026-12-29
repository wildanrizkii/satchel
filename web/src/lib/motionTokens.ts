export const motionTokens = {
  blur: {
    subtle: 4,
    soft: 6,
  },
  duration: {
    instant: 0.12,
    fast: 0.14,
    standard: 0.2,
  },
  ease: {
    standard: [0.2, 0, 0, 1] as const,
    enter: [0.2, 0, 0, 1] as const,
  },
  spring: {
    // Non-bounce smooth layout transition matching Satchel's zero-bounce motion rules.
    smooth: {
      type: "tween" as const,
      duration: 0.22,
      ease: [0.2, 0, 0, 1] as const,
    },
    // Critically damped (zeta > 1): lands cleanly without overshooting or bouncing.
    snappy: {
      type: "spring" as const,
      stiffness: 500,
      damping: 46,
      mass: 1,
    },
  },
};
