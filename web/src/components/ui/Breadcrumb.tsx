import { ChevronRight } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type { DragEvent, MouseEvent } from "react";
import { motionTokens } from "../../lib/motionTokens";
import { cn } from "../../lib/utils";
import styles from "./breadcrumb.module.css";

export interface BreadcrumbItem {
  label: string;
  href?: string;
  /** Runs when the crumb is chosen. Without an href the crumb renders as a button, for paths that live in local state. */
  onClick?: (event: MouseEvent<HTMLElement>) => void;
  onDragOver?: (event: DragEvent<HTMLElement>) => void;
  onDragLeave?: (event: DragEvent<HTMLElement>) => void;
  onDrop?: (event: DragEvent<HTMLElement>) => void;
  isDropTarget?: boolean;
}

export interface BreadcrumbProps {
  items: BreadcrumbItem[];
  ariaLabel?: string;
  className?: string;
}

/** Crumbs present on first render stay still; crumbs added later slide in from the path before them. */
export function Breadcrumb({ items, ariaLabel = "Breadcrumb", className }: BreadcrumbProps) {
  const reduced = useReducedMotion() ?? false;
  const still = { duration: 0 };
  const path = items.map((item) => item.label).join("/");

  return (
    <nav aria-label={ariaLabel} className={cn("min-w-0", className)}>
      <ol className={styles.list}>
        <AnimatePresence mode="popLayout" initial={false}>
          {items.map((item, index) => {
            const current = index === items.length - 1;
            return (
              <motion.li
                key={`${item.label}-${index}`}
                className={styles.item}
                layout={reduced ? false : "position"}
                layoutDependency={path}
                initial={
                  reduced
                    ? false
                    : { opacity: 0, x: -8, filter: `blur(${motionTokens.blur.subtle}px)` }
                }
                animate={{ opacity: 1, x: 0, filter: "blur(0px)" }}
                exit={
                  reduced
                    ? { opacity: 0, transition: still }
                    : {
                        opacity: 0,
                        x: -4,
                        filter: `blur(${motionTokens.blur.subtle}px)`,
                        transition: {
                          duration: motionTokens.duration.instant,
                          ease: [...motionTokens.ease.standard],
                        },
                      }
                }
                transition={
                  reduced
                    ? still
                    : {
                        duration: motionTokens.duration.standard,
                        ease: [...motionTokens.ease.enter],
                        layout: motionTokens.spring.smooth,
                      }
                }
              >
                {index > 0 && (
                  <ChevronRight className={styles.separator} size={16} aria-hidden="true" />
                )}
                {!current && item.href ? (
                  <a
                    href={item.href}
                    className={styles.link}
                    data-label={item.label}
                    data-drop-target={item.isDropTarget ? "true" : undefined}
                    onClick={item.onClick}
                    onDragOver={item.onDragOver}
                    onDragLeave={item.onDragLeave}
                    onDrop={item.onDrop}
                  >
                    {item.label}
                  </a>
                ) : !current && item.onClick ? (
                  <button
                    type="button"
                    className={styles.link}
                    data-label={item.label}
                    data-drop-target={item.isDropTarget ? "true" : undefined}
                    onClick={item.onClick}
                    onDragOver={item.onDragOver}
                    onDragLeave={item.onDragLeave}
                    onDrop={item.onDrop}
                  >
                    {item.label}
                  </button>
                ) : (
                  <span
                    aria-current={current ? "page" : undefined}
                    className={styles.current}
                    data-label={item.label}
                  >
                    {item.label}
                  </span>
                )}
              </motion.li>
            );
          })}
        </AnimatePresence>
      </ol>
    </nav>
  );
}
