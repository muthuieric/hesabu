import { RefObject, useEffect, useState } from 'react';

/** People who asked their device for less movement get the finished picture at once. */
export const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Turns true the first time enough of something is on the screen, and stays true. */
export function useSeen(ref: RefObject<Element | null>, part = 0.35) {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (!ref.current || seen) return;
    const w = new IntersectionObserver(([e]) => e.isIntersecting && setSeen(true), { threshold: part });
    w.observe(ref.current);
    return () => w.disconnect();
  }, [seen]);
  return seen;
}

/** Moves a copy of an amount from one place to another, so it is clear where a figure came from. */
export function fly(from: Element | null, to: Element | null, text: string) {
  if (!from || !to || calm()) return;
  const a = from.getBoundingClientRect(),
    b = to.getBoundingClientRect(),
    n = document.createElement('span');
  n.className = 'flying num';
  n.setAttribute('aria-hidden', 'true');
  n.textContent = text;
  document.body.append(n);
  const w = n.offsetWidth,
    x = b.right - a.right,
    y = b.top - a.top;
  n.style.left = `${a.right - w + window.scrollX}px`;
  n.style.top = `${a.top + window.scrollY}px`;
  n.animate(
    [
      { transform: 'translate(0, 0)', opacity: 0 },
      { transform: 'translate(0, -6px)', opacity: 1, offset: 0.15 },
      { transform: `translate(${x * 0.6}px, ${Math.min(0, y) - 26}px)`, opacity: 1, offset: 0.6 },
      { transform: `translate(${x}px, ${y}px)`, opacity: 0 },
    ],
    { duration: 720, easing: 'cubic-bezier(.4,0,.2,1)' },
  ).onfinish = () => n.remove();
}
