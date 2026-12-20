// Summarize: prompts and the map-reduce plan (chunk → summarize each → combine) sized from the model's context length.
import { AiError, chunkText, estimateTokens, inputBudget, type ChatMessage, type ChatResult, type Provider } from "./ai.ts";

export type SumLength = "short" | "medium" | "detailed";
export type SumFormat = "paragraph" | "bullets" | "takeaways";

export interface SumOptions {
  length: SumLength;
  format: SumFormat;
  /** "" = the language of the text */
  language: string;
}

export const LENGTHS: { value: SumLength; label: string; desc: string }[] = [
  { value: "short", label: "Short", desc: "a few sentences" },
  { value: "medium", label: "Medium", desc: "about a page" },
  { value: "detailed", label: "Detailed", desc: "covers every main point" },
];
export const FORMATS: { value: SumFormat; label: string }[] = [
  { value: "paragraph", label: "Paragraph" },
  { value: "bullets", label: "Bullet points" },
  { value: "takeaways", label: "Key takeaways + action items" },
];
export const LANGUAGES = ["English", "German", "French", "Spanish", "Italian", "Portuguese", "Dutch", "Polish", "Russian", "Turkish", "Chinese", "Japanese", "Korean", "Arabic"];

const FINAL_TOKENS: Record<SumLength, number> = { short: 250, medium: 600, detailed: 1200 };
const PART_TOKENS: Record<SumLength, number> = { short: 150, medium: 250, detailed: 400 };

const LENGTH_TEXT: Record<SumFormat, Record<SumLength, string>> = {
  paragraph: { short: "Keep it to about 3 sentences (under 80 words).", medium: "Write 1 to 3 paragraphs (about 150 to 250 words).", detailed: "Write a thorough summary of about 400 to 600 words that covers every main point." },
  bullets: { short: "Use 3 to 5 bullet points.", medium: "Use 6 to 10 bullet points.", detailed: "Use 12 to 20 bullet points covering every main point." },
  takeaways: { short: "Give 3 key takeaways.", medium: "Give 5 to 8 key takeaways.", detailed: "Give 10 to 15 key takeaways." },
};

const FORMAT_TEXT: Record<SumFormat, string> = {
  paragraph: "Write flowing prose without bullet points or headings.",
  bullets: "Write bullet points, one per line, each starting with “- ”.",
  takeaways: "Write two parts. First a heading “Key takeaways” followed by a bullet list (each line starting with “- ”). Then a heading “Action items” followed by a bullet list of concrete tasks, with who and when if the text says so. If there are no action items, write “- None found”.",
};

const BASE = "You summarize texts faithfully. Use only what the text says: do not add facts, opinions or outside knowledge. Keep names, numbers, dates and decisions exact.";

export type Stage = "single" | "part" | "combine";

export function systemPrompt(o: SumOptions, stage: Stage): string {
  const lang = o.language ? `Write in ${o.language}.` : "Write in the language of the text.";
  if (stage === "part") {
    return `${BASE} The user gives you one part of a longer document. Summarize this part as short bullet points (each line starting with “- ”) that keep every important fact. ${lang} No introduction.`;
  }
  const src = stage === "combine" ? " The user gives you summaries of consecutive parts of one long document. Merge them into one coherent summary of the whole document, without repeating yourself and without mentioning the parts." : "";
  return `${BASE}${src} ${FORMAT_TEXT[o.format]} ${LENGTH_TEXT[o.format][o.length]} ${lang} Output only the summary.`;
}

export const userPrompt = (text: string, stage: Stage) => (stage === "combine" ? `Summaries of the parts:\n\n${text}` : `Text:\n\n${text}`);

export interface SumPlan {
  /** the text fits one request */
  direct: boolean;
  /** pieces for the first (map) step; one piece when `direct` */
  chunks: string[];
  budget: number;
  answerTokens: number;
}

/** How a text of this size is summarized with a model of `ctx` tokens. */
export function planSummary(text: string, ctx: number, o: SumOptions): SumPlan {
  const answerTokens = Math.min(FINAL_TOKENS[o.length], Math.floor(ctx / 3));
  const budget = inputBudget(ctx, estimateTokens(systemPrompt(o, "combine")) + 30, answerTokens);
  if (estimateTokens(text) <= budget) return { direct: true, chunks: [text], budget, answerTokens };
  const partAnswer = partTokens(ctx, o);
  const partBudget = inputBudget(ctx, estimateTokens(systemPrompt(o, "part")) + 30, partAnswer);
  return { direct: false, chunks: chunkText(text, partBudget), budget, answerTokens };
}

const partTokens = (ctx: number, o: SumOptions) => Math.min(PART_TOKENS[o.length], Math.max(48, Math.floor(ctx / 8)));

export interface SumProgress {
  done: number;
  total: number;
  label: string;
}

export interface SumHooks {
  onProgress?(p: SumProgress): void;
  /** pieces of the final summary as they arrive */
  onToken?(piece: string): void;
  signal?: AbortSignal;
}

export interface SumResult {
  text: string;
  /** requests sent to the model */
  calls: number;
  /** reduce rounds between the parts and the final summary */
  rounds: number;
  /** the final answer hit the answer limit */
  truncated: boolean;
  parts: number;
}

/** Summarize `text`; long texts go through map-reduce. The final answer streams through `onToken`. */
export async function runSummary(provider: Provider, model: string, text: string, ctx: number, o: SumOptions, h: SumHooks = {}): Promise<SumResult> {
  const plan = planSummary(text, ctx, o);
  let calls = 0;
  let done = 0;
  let total = plan.direct ? 1 : plan.chunks.length + 1;
  const report = (label: string) => h.onProgress?.({ done, total, label });
  const ask = async (stage: Stage, body: string, maxTokens: number, stream: boolean): Promise<ChatResult> => {
    const messages: ChatMessage[] = [{ role: "system", content: systemPrompt(o, stage) }, { role: "user", content: userPrompt(body, stage) }];
    calls++;
    return provider.chat(messages, { model, temperature: 0.2, maxTokens, signal: h.signal, onToken: stream ? h.onToken : undefined });
  };
  const final = async (body: string, stage: Stage): Promise<SumResult> => {
    report("Writing the summary…");
    const r = await ask(stage, body, plan.answerTokens, true);
    done = total;
    report("Done");
    return { text: r.text.trim(), calls, rounds, truncated: r.finish === "length", parts: plan.chunks.length };
  };
  let rounds = 0;
  if (plan.direct) return final(text, "single");

  const partMax = partTokens(ctx, o);
  const pieces = plan.chunks;
  let sums: string[] = [];
  for (let i = 0; i < pieces.length; i++) {
    report(`Summarizing part ${i + 1} of ${pieces.length}…`);
    sums.push((await ask("part", pieces[i], partMax, false)).text.trim());
    done++;
  }
  // combine until the partial summaries fit one request
  for (;;) {
    const joined = sums.join("\n\n");
    if (estimateTokens(joined) <= plan.budget) return final(joined, "combine");
    const groups = chunkText(joined, inputBudget(ctx, estimateTokens(systemPrompt(o, "combine")) + 30, partMax));
    if (groups.length >= sums.length || ++rounds > 8) {
      throw new AiError("protocol", "The model's context length is too small to combine the partial summaries. Raise the context length in Settings → AI or use a shorter text.");
    }
    total += groups.length;
    const next: string[] = [];
    for (let i = 0; i < groups.length; i++) {
      report(`Combining summaries (round ${rounds}, ${i + 1} of ${groups.length})…`);
      next.push((await ask("part", groups[i], partMax, false)).text.trim());
      done++;
    }
    sums = next;
  }
}
