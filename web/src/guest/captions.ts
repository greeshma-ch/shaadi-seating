export const PLAYFUL_CAPTIONS: readonly string[] = [
  "Chalo! Table {table} par aapki kursi aur garam chai wait kar rahi hai. 🌸",
  "Shaadi ki shaan aap se hai - Table {table} aapke intezar mein hai! 🌼",
  "Swagat hai! Table {table} par baithiye, dulha-dulhan ki entry shuru hone wali hai.",
  "Aap aa gaye, toh raunak aa gayi! Seedha Table {table} ki taraf chaliye. 💐",
  "Table {table} par aapki jagah taiyaar hai - ab bas mithai aur dance baaki hai!",
  "Khushiyan double ho gayi! Aapki family ke liye Table {table} sajaya gaya hai. 🌺",
  "Barat ke shor se seedha Table {table} ke sukoon tak - aapka swagat hai!",
  "Table {table} aapka adda hai aaj shaam - milte hain mandap ke paas! 🌸",
  "Genda phool aur khushiyan - aapki seat Table {table} par reserved hai. 🌼",
  "Aa jaiye! Table {table} par baithkar shaadi ki har rasam ka maza lijiye.",
  "Sangeet ka josh aur pyari baatein - Table {table} par aapka intezar hai! 💐",
  "Bade pyar se Table {table} aapke liye chuna gaya hai - chaliye chalte hain! 🌸",
];

export const CALM_CAPTIONS: readonly string[] = [
  "Aapka hardik swagat hai. Aapke liye aaramdayak jagah Table {table} par rakhi hai. 🌸",
  "Kripya Table {table} par aaram se baithiye - aane-jaane ka rasta saaf aur aasan hai.",
  "Aapki suvidha hamari prathmikta hai. Aapki seat Table {table} par tay hai. 🌼",
];

const FLOWER_RE = /(🌸|🌼|💐|🌺)/g;

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function selectGuestCaption(params: {
  tableLabel: string;
  needs: ReadonlyArray<string>;
  isDemo: boolean;
  sessionKey?: string;
  sessionCache?: Map<string, string>;
}): string {
  const isPriority =
    params.needs.includes("elderly") || params.needs.includes("wheelchair");
  const pool = isPriority ? CALM_CAPTIONS : PLAYFUL_CAPTIONS;

  let template: string;
  if (params.isDemo) {
    const idx = hashString(params.tableLabel) % pool.length;
    template = pool[idx];
  } else if (params.sessionKey && params.sessionCache?.has(params.sessionKey)) {
    template = params.sessionCache.get(params.sessionKey)!;
  } else {
    const idx = Math.floor(Math.random() * pool.length);
    template = pool[idx];
    if (params.sessionKey && params.sessionCache) {
      params.sessionCache.set(params.sessionKey, template);
    }
  }

  return template.replace(/\{table\}/g, params.tableLabel);
}

/** Split caption text so flower emojis can be wrapped in `aria-hidden="true"` spans. */
export function splitCaptionEmojiParts(
  caption: string
): Array<{ text: string; isFlowerEmoji: boolean }> {
  const parts: Array<{ text: string; isFlowerEmoji: boolean }> = [];
  let lastIdx = 0;
  for (const match of caption.matchAll(FLOWER_RE)) {
    const idx = match.index ?? 0;
    if (idx > lastIdx) {
      parts.push({ text: caption.slice(lastIdx, idx), isFlowerEmoji: false });
    }
    parts.push({ text: match[0], isFlowerEmoji: true });
    lastIdx = idx + match[0].length;
  }
  if (lastIdx < caption.length) {
    parts.push({ text: caption.slice(lastIdx), isFlowerEmoji: false });
  }
  return parts;
}
