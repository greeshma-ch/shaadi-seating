import QRCode from "qrcode";
import { useEffect, useState } from "react";
import type { CodeSheetEntry } from "./api";

export default function QrCardsView({
  eventId,
  entries,
  onClose,
}: {
  eventId: string;
  entries: CodeSheetEntry[];
  onClose: () => void;
}) {
  const [qrUrls, setQrUrls] = useState<Map<number, string>>(new Map());

  useEffect(() => {
    let cancelled = false;
    async function generateAll() {
      const origin = window.location.origin;
      const map = new Map<number, string>();
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        const targetUrl = `${origin}/?guest=1&event=${encodeURIComponent(eventId)}&code=${encodeURIComponent(entry.code)}`;
        const dataUrl = await QRCode.toDataURL(targetUrl, {
          width: 140,
          margin: 1,
          errorCorrectionLevel: "M",
        });
        if (cancelled) return;
        map.set(i, dataUrl);
      }
      if (!cancelled) setQrUrls(map);
    }
    void generateAll();
    return () => {
      cancelled = true;
    };
  }, [entries, eventId]);

  return (
    <section className="rounded-2xl border border-[#E2D0BA] bg-[#FFFBF5] p-4 shadow-sm space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EFE2D0] pb-3 print:hidden">
        <div>
          <h2 className="font-serif text-base font-bold text-[#5C162E]">
            Printable Guest QR Cards ({entries.length})
          </h2>
          <p className="text-xs font-medium text-[#8B1E24]">
            Sensitive: These check-in codes grant table access. Do not share or store screenshots publicly.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => window.print()}
            className="min-h-[44px] rounded-lg bg-[#5C162E] px-4 text-xs font-semibold text-[#FAF5EE]"
          >
            Print cards
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] rounded-lg border border-[#D4BFA8] bg-white px-4 text-xs font-semibold text-[#5C162E]"
          >
            Close
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {entries.map((entry, idx) => (
          <div
            key={`${entry.label}-${idx}`}
            className="flex items-center justify-between gap-3 rounded-xl border border-[#D4BFA8] bg-white p-3 break-inside-avoid"
          >
            <div className="space-y-1">
              <p className="font-serif text-sm font-bold text-[#5C162E]">{entry.label}</p>
              <p className="text-xs text-[#6E4942]">{entry.size} guests</p>
              <p className="font-mono text-xs font-bold tracking-wider text-[#2E131B]">
                {entry.code}
              </p>
            </div>
            {qrUrls.get(idx) ? (
              <img
                src={qrUrls.get(idx)}
                alt={`QR code for ${entry.label}`}
                width={88}
                height={88}
                className="h-[88px] w-[88px] shrink-0"
              />
            ) : (
              <div className="flex h-[88px] w-[88px] items-center justify-center rounded bg-[#FAF5EE] text-[10px] text-[#6E4942]">
                Generating…
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
