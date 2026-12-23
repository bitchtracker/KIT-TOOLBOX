/**
 * The picture shown on the "after" side of an image preview: the original itself when the tool keeps it, else
 * the encoded result. The original's URL object is never stored as the result, so revoking the result slot
 * can't revoke the URL the "before" side still uses.
 */
export function afterSide<T>(before: T | null, after: T | null, keptOriginal: boolean): T | null {
  return keptOriginal ? before : after;
}
