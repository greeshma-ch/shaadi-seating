import { useEffect, useRef } from "react";
import { splitCaptionEmojiParts } from "./captions";
import { getNextTrapElement } from "./delightUtils";

export function CaptionWithHiddenEmojis({ caption }: { caption: string }) {
  const parts = splitCaptionPartsSafe(caption);
  return (
    <>
      {parts.map((part, idx) =>
        part.isFlowerEmoji ? (
          <span key={idx} aria-hidden="true">
            {part.text}
          </span>
        ) : (
          <span key={idx}>{part.text}</span>
        )
      )}
    </>
  );
}

function splitCaptionPartsSafe(caption: string) {
  return splitCaptionEmojiParts(caption);
}

export function WelcomeDialog({
  open,
  familyName,
  familySize,
  tableLabel,
  caption,
  onClose,
}: {
  open: boolean;
  familyName: string;
  familySize: number;
  tableLabel: string;
  caption: string;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const chaloRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    chaloRef.current?.focus();

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === "Tab" && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        );
        const next = getNextTrapElement(
          focusables,
          document.activeElement as HTMLElement | null,
          e.shiftKey
        );
        if (next) {
          e.preventDefault();
          next.focus();
        }
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#24101C]/75 p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="guest-welcome-title"
        className="w-full max-w-md rounded-2xl border-2 border-[#D4AF37] bg-[#FFFBF5] p-6 text-center shadow-2xl space-y-4"
      >
        <p className="text-xs font-semibold uppercase tracking-widest text-[#B58D4C]">
          Shubh Vivah · Welcome
        </p>
        <h2
          id="guest-welcome-title"
          className="font-serif text-2xl font-bold text-[#5C162E]"
        >
          Welcome, {familyName}
        </h2>
        <p className="text-sm font-medium text-[#6E4942]">
          {familySize} {familySize === 1 ? "guest" : "guests"} ·{" "}
          <span className="font-bold text-[#5C162E]">Table {tableLabel}</span>
        </p>
        <p className="rounded-xl border border-[#EFE2D0] bg-[#FAF5EE] px-4 py-3 text-sm leading-relaxed text-[#2E131B]">
          <CaptionWithHiddenEmojis caption={caption} />
        </p>
        <button
          ref={chaloRef}
          type="button"
          onClick={onClose}
          className="min-h-[44px] w-full rounded-xl bg-[#5C162E] px-6 text-base font-semibold text-[#FAF5EE] transition hover:bg-[#741D3B] focus:outline-none focus:ring-2 focus:ring-[#D4AF37] focus:ring-offset-2"
        >
          Chalo!
        </button>
      </div>
    </div>
  );
}
