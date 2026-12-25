"use client";

import type { ReactNode } from "react";
import { useId, useMemo, useRef, useState } from "react";

import { filterSelectOptions, nextActiveOptionIndex, type SelectOption } from "./data-entry-state";

export function SearchableSelect({
  label,
  name,
  options,
  value,
  onValueChange,
  placeholder = "Search and select",
  required = true,
  disabled = false,
  quickCreate,
}: {
  label: string;
  name: string;
  options: readonly SelectOption[];
  value: string;
  onValueChange: (value: string) => void;
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  quickCreate?: ReactNode;
}) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const selected = options.find((option) => option.value === value);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState(selected?.label ?? "");
  const [activeIndex, setActiveIndex] = useState(-1);
  const filtered = useMemo(() => filterSelectOptions(options, query), [options, query]);

  function choose(option: SelectOption) {
    onValueChange(option.value);
    setQuery(option.label);
    setOpen(false);
    setActiveIndex(-1);
  }

  return (
    <div className="relative min-w-0 text-sm font-medium">
      <div className="flex items-end justify-between gap-2">
        <label htmlFor={`${id}-input`}>{label}</label>
        {quickCreate}
      </div>
      <input name={name} type="hidden" value={value} />
      <input
        aria-activedescendant={activeIndex >= 0 ? `${id}-option-${activeIndex}` : undefined}
        aria-controls={`${id}-listbox`}
        aria-expanded={open}
        aria-required={required}
        autoComplete="off"
        data-field={name}
        className="mt-1 min-h-11 w-full rounded-lg border border-[var(--control-border)] bg-white px-3"
        disabled={disabled}
        id={`${id}-input`}
        onChange={(event) => {
          setQuery(event.target.value);
          setOpen(true);
          setActiveIndex(-1);
          if (value) onValueChange("");
        }}
        onFocus={() => {
          setQuery("");
          setOpen(true);
        }}
        onKeyDown={(event) => {
          const direction =
            event.key === "ArrowDown"
              ? "next"
              : event.key === "ArrowUp"
                ? "previous"
                : event.key === "Home"
                  ? "first"
                  : event.key === "End"
                    ? "last"
                    : null;
          if (direction) {
            event.preventDefault();
            setOpen(true);
            setActiveIndex((current) => nextActiveOptionIndex(current, direction, filtered.length));
          } else if (event.key === "Enter" && open) {
            // Round-10: type the A.S.I code (167, 10091) and press Enter, like FoxPro: the exact
            // code (or the only match) is chosen and the cursor moves on to the next box.
            event.preventDefault();
            const option =
              activeIndex >= 0 ? filtered[activeIndex] : exactCodeMatch(filtered, query);
            if (option) {
              choose(option);
              focusNextControl(inputRef.current);
            }
          } else if (event.key === "Escape") {
            event.preventDefault();
            setOpen(false);
            setQuery(selected?.label ?? "");
            setActiveIndex(-1);
          }
        }}
        placeholder={placeholder}
        ref={inputRef}
        required={required}
        role="combobox"
        value={open ? query : (selected?.label ?? "")}
      />
      {open ? (
        <div
          className="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border border-[var(--control-border)] bg-white p-1 shadow-lg"
          id={`${id}-listbox`}
          role="listbox"
        >
          {!required && value ? (
            <button
              className="min-h-11 w-full rounded-md px-3 text-left text-[var(--muted)] hover:bg-[var(--surface)]"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose({ value: "", label: "" })}
              type="button"
            >
              Clear selection
            </button>
          ) : null}
          {filtered.length ? (
            filtered.map((option, index) => (
              <button
                aria-selected={option.value === value}
                className={`min-h-11 w-full rounded-md px-3 text-left hover:bg-[var(--accent-soft)] ${
                  index === activeIndex ? "bg-[var(--accent-soft)]" : ""
                }`}
                id={`${id}-option-${index}`}
                key={option.value}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(option)}
                role="option"
                type="button"
              >
                {option.label}
              </button>
            ))
          ) : (
            <p className="px-3 py-3 text-sm text-[var(--muted)]">No matching options</p>
          )}
        </div>
      ) : null}
    </div>
  );
}

/** The option whose code is exactly what was typed, or the only option left. */
function exactCodeMatch(options: readonly SelectOption[], query: string) {
  const typed = query.trim().toLocaleLowerCase();
  if (!typed) return undefined;
  const code = (option: SelectOption) =>
    (option.code ?? option.label.split(/\s+[·—-]\s+|\s+/)[0] ?? "").toLocaleLowerCase();
  return (
    options.find((option) => code(option) === typed) ??
    (options.length === 1 ? options[0] : undefined)
  );
}

/** Moves the cursor to the next box of the form, as Enter did in the old software. */
export function focusNextControl(from: HTMLElement | null) {
  const form = from?.closest("form");
  if (!form || !from) return;
  const controls = Array.from(
    form.querySelectorAll<HTMLElement>(
      "input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button[type=submit]",
    ),
  ).filter((element) => element.offsetParent !== null);
  controls[controls.indexOf(from) + 1]?.focus();
}
