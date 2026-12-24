"use client";

import { useId, type ReactNode } from 'react';

interface AccordionSectionProps {
  title: string;
  open: boolean;
  onToggle: () => void;
  /** Extra header controls (badges, buttons) rendered beside the toggle. */
  headerExtra?: ReactNode;
  /** Extra class on the body wrapper (e.g. flex-fill for the console). */
  bodyClassName?: string;
  /** Extra class on the section root (e.g. flex-fill for the console section). */
  className?: string;
  children: ReactNode;
}

/**
 * One collapsible section of the workbench accordion. Content stays MOUNTED
 * when closed (CSS-hidden) so imperative state — the console's polling and
 * autoscroll, form values — survives collapse/expand cycles.
 */
export function AccordionSection({ title, open, onToggle, headerExtra, bodyClassName, className, children }: AccordionSectionProps) {
  const id = useId();
  return (
    <div className={`qs-accordion-section${open ? ' qs-accordion-open' : ''}${className ? ` ${className}` : ''}`}>
      <div className="qs-accordion-header">
        <button
          type="button"
          className="qs-accordion-toggle"
          aria-expanded={open}
          aria-controls={id}
          onClick={onToggle}
        >
          <span className="qs-accordion-caret" aria-hidden="true">{open ? '\u25BE' : '\u25B8'}</span>
          <span className="qs-accordion-title">{title}</span>
        </button>
        {headerExtra}
      </div>
      <div
        id={id}
        className={`qs-accordion-body${bodyClassName ? ` ${bodyClassName}` : ''}${open ? '' : ' qs-accordion-hidden'}`}
      >
        {children}
      </div>
    </div>
  );
}