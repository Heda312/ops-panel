import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";

export interface VoxelSelectOption {
  value: string;
  label: string;
  description?: string;
}

interface VoxelSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: VoxelSelectOption[];
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  ariaLabel?: string;
  emptyMessage?: string;
}

interface MenuCoords {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
}

/**
 * Tactile Warm Voxel themed dropdown select rendered via portal to avoid modal clipping.
 */
export function VoxelSelect({
  value,
  onChange,
  options,
  placeholder = "Select an option...",
  disabled = false,
  className = "",
  ariaLabel,
  emptyMessage = "No options available",
}: VoxelSelectProps) {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<MenuCoords | null>(null);
  const [highlightIndex, setHighlightIndex] = useState<number>(-1);

  const selectedOption = options.find((opt) => opt.value === value);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const gap = 6;
    const desiredMax = 240;
    const spaceBelow = window.innerHeight - rect.bottom - gap - 8;
    const spaceAbove = rect.top - gap - 8;
    const openUpward = spaceBelow < 220 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(120, Math.min(desiredMax, openUpward ? spaceAbove : spaceBelow));
    const estimatedHeight = Math.min(maxHeight, Math.max(44, options.length * 42 + 10));
    const top = openUpward
      ? Math.max(8, rect.top - gap - estimatedHeight)
      : Math.min(window.innerHeight - 16, rect.bottom + gap);

    setCoords({
      top,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - rect.width - 8)),
      width: rect.width,
      maxHeight,
    });
  }, [options.length]);

  useEffect(() => {
    if (!open) return;
    updatePosition();
    const selectedIdx = options.findIndex((opt) => opt.value === value);
    setHighlightIndex(selectedIdx >= 0 ? selectedIdx : options.length > 0 ? 0 : -1);

    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) {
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
  }, [open, options, updatePosition, value]);

  const selectValue = (nextVal: string) => {
    onChange(nextVal);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      if (options.length > 0) {
        setHighlightIndex((prev) => (prev + 1) % options.length);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      if (options.length > 0) {
        setHighlightIndex((prev) => (prev <= 0 ? options.length - 1 : prev - 1));
      }
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
      } else if (highlightIndex >= 0 && highlightIndex < options.length) {
        selectValue(options[highlightIndex].value);
      } else {
        setOpen(false);
      }
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    }
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => !disabled && setOpen((prev) => !prev)}
        onKeyDown={handleKeyDown}
        className={`voxel-input flex items-center justify-between gap-2 text-left cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed ${className}`}
      >
        <span className={selectedOption ? "text-ink truncate" : "text-ink-secondary/80 truncate"}>
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <ChevronDown
          className={`w-4 h-4 shrink-0 text-ink-secondary transition-transform duration-150 ${
            open ? "rotate-180" : ""
          }`}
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
            {options.length === 0 ? (
              <div className="px-3 py-2 text-xs text-ink-secondary">{emptyMessage}</div>
            ) : (
              options.map((opt, idx) => {
                const isSelected = opt.value === value;
                const isHighlighted = idx === highlightIndex;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onMouseEnter={() => setHighlightIndex(idx)}
                    onClick={() => selectValue(opt.value)}
                    className={`w-full text-left px-2.5 py-2 rounded-badge flex items-center justify-between gap-2 text-xs transition-colors ${
                      isSelected
                        ? "bg-voxel-green-tint text-voxel-green-deep font-bold"
                        : isHighlighted
                          ? "bg-surface-muted text-ink font-semibold"
                          : "text-ink font-medium hover:bg-surface-muted"
                    }`}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{opt.label}</span>
                      {opt.description && (
                        <span className="block text-[11px] text-ink-secondary truncate font-normal">
                          {opt.description}
                        </span>
                      )}
                    </span>
                    {isSelected && <Check className="w-3.5 h-3.5 shrink-0 text-voxel-green-deep" />}
                  </button>
                );
              })
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
