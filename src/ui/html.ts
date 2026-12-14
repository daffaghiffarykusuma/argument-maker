const domIds = new Map<string, string>();
const htmlEntities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export const escapeHtml = (value: string): string => value.replace(/[&<>"]/g, (ch) => htmlEntities[ch]!);
export const escapeAttr = (value: string): string => value.replace(/[&<>"']/g, (ch) => htmlEntities[ch]!);

export function safeDomId(value: string): string {
  let id = domIds.get(value);
  if (id === undefined) {
    id = Array.from(value, (ch) => ch.codePointAt(0)!.toString(16)).join("-");
    if (domIds.size >= 4000) domIds.clear();
    domIds.set(value, id);
  }
  return id;
}
