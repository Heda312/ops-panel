import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";

export interface VoxelComboboxOption {
  value: string;
  label: string;
  meta?: string;
}

interface VoxelComboboxProps {
  value: string;
  onChange: (value: string) => void;
  options: VoxelComboboxOption[];
  placeholder?: string;
  required?: boolean;
  className?: string;
  emptyMessage?: string;
}

interface MenuCoords {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
}

/**
 * Tactile Warm Voxel themed combobox replacing native browser datalists.
 */
export function VoxelCombobox({
  value,
  onChange,
  options,
  placeholder = "",
  required = false,
  className = "",
  emptyMessage = "No matching options",
}: VoxelComboboxProps) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<MenuCoords | null>(null);
  const [highlightIndex, setHighlightIndex] = useState<number>(-1);

  const filteredOptions = useMemo(() => {
    const q = value.trim().toLowerCase();
    if (!q) return options;
    const matches = options.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        opt.value.toLowerCase().includes(q) ||
        (opt.meta ? opt.meta.toLowerCase().includes(q) : false),
    );
    return matches.length > 0 ? matches : options;
  }, [options, value]);

  const updatePosition = useCallback(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;
    const rect = wrapper.getBoundingClientRect();
    const gap = 6;
    const desiredMax = 220;
    const spaceBelow = window.innerHeight - rect.bottom - gap - 8;
    const spaceAbove = rect.top - gap - 8;
    const openUpward = spaceBelow < 180 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(110, Math.min(desiredMax, openUpward ? spaceAbove : spaceBelow));
    const estimatedHeight = Math.min(maxHeight, Math.max(44, filteredOptions.length * 38 + 10));
    const top = openUpward
      ? Math.max(8, rect.top - gap - estimatedHeight)
      : Math.min(window.innerHeight - 16, rect.bottom + gap);

    setCoords({
      top,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - rect.width - 8)),
      width: rect.width,
      maxHeight,
    });
  }, [filteredOptions.length]);

  useEffect(() => {
    if (!open) return;
    updatePosition();
    setHighlightIndex(filteredOptions.length > 0 ? 0 : -1);

    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (wrapperRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };

    const handleScrollOrResize = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) {
        return;
      }
      updatePosition();
    };

    document.addEventListener("mousedown", handleOutside);
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", handleScrollOrResize, true);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", handleScrollOrResize, true);
    };
  }, [filteredOptions.length, open, updatePosition]);

  const handleSelect = (nextValue: string) => {
    onChange(nextValue);
    setOpen(false);
    inputRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      if (filteredOptions.length > 0) {
        setHighlightIndex((prev) => (prev + 1) % filteredOptions.length);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      if (filteredOptions.length > 0) {
        setHighlightIndex((prev) => (prev <= 0 ? filteredOptions.length - 1 : prev - 1));
      }
    } else if (e.key === "Enter" && open && highlightIndex >= 0 && highlightIndex < filteredOptions.length) {
      e.preventDefault();
      handleSelect(filteredOptions[highlightIndex].value);
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    }
  };

  return (
    <div ref={wrapperRef} className="relative">
      <input
        ref={inputRef}
        type="text"
        required={required}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          if (!open) setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        className={`voxel-input pr-8 ${className}`}
        autoComplete="off"
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label="Toggle options"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          setOpen((prev) => !prev);
          inputRef.current?.focus();
        }}
        className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-ink-secondary hover:text-ink"
      >
        <ChevronDown
          className={`w-4 h-4 transition-transform duration-150 ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open &&
        coords &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            style={{
              top: `${coords.top}px`,
              left: `${coords.left}px`,
              width: `${coords.width}px`,
              maxHeight: `${coords.maxHeight}px`,
            }}
            className="fixed z-[400] bg-surface border-[1.5px] border-border-voxel rounded-control shadow-[0_4px_0_var(--shadow-voxel),0_12px_24px_rgba(74,55,40,0.12)] p-1 overflow-y-auto"
          >
            {filteredOptions.length === 0 ? (
              <div className="px-3 py-2 text-xs text-ink-secondary">{emptyMessage}</div>
            ) : (
              filteredOptions.map((opt, idx) => {
                const isSelected = opt.value === value;
                const isHighlighted = idx === highlightIndex;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => setHighlightIndex(idx)}
                    onClick={() => handleSelect(opt.value)}
                    className={`w-full text-left px-2.5 py-1.5 rounded-badge flex items-center justify-between gap-2 text-xs transition-colors ${
                      isSelected
                        ? "bg-voxel-green-tint text-voxel-green-deep font-bold"
                        : isHighlighted
                          ? "bg-surface-muted text-ink font-semibold"
                          : "text-ink font-medium hover:bg-surface-muted"
                    }`}
                  >
                    <span className="truncate font-metric">{opt.label}</span>
                    <span className="flex items-center gap-1.5 shrink-0">
                      {opt.meta && (
                        <span className="text-[10px] font-metric uppercase px-1.5 py-0.5 rounded bg-surface-muted text-ink-secondary border border-border-voxel">
                          {opt.meta}
                        </span>
                      )}
                      {isSelected && <Check className="w-3.5 h-3.5 text-voxel-green-deep" />}
                    </span>
                  </button>
                );
              })
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
