import { decodeHTML } from 'entities';

/**
 * Turns iDevice content into the plain lines that are compared: one line per
 * block element, media and links as visible markers, markup dropped. Project
 * HTML is only ever read as text, never rendered.
 * ponytail: regex tokenizer, not an HTML parser; switch to parse5 if odd markup gives wrong lines.
 */

const BLOCK =
  /^(?:p|div|li|ul|ol|h[1-6]|tr|td|th|table|caption|br|hr|section|article|figure|figcaption|blockquote|pre|dt|dd|dl|header|footer|form|fieldset|option|label|summary|details|text|tspan)$/;
const MEDIA = /^(?:video|audio|source|iframe|embed|object|track)$/;
const TAG = /<(\/?)([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/g;

const attr = (attrs: string, name: string): string => {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(attrs);
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : '';
};

/** `{{context_path}}/content/resources/foto.jpg` -> `foto.jpg`; external URLs are kept whole. */
const shortUrl = (url: string): string =>
  url.replace(/^\{\{context_path\}\}\//, '').replace(/^content\/resources\//, '');

export function htmlToLines(html: string): string[] {
  const links: string[] = [];
  const text = html
    .replace(/<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<![a-zA-Z][^>]*>/g, '')
    // An SVG's <desc> is the drawing program's signature ("Created with Fabric.js"), not the author's text.
    .replace(/<(script|style|desc)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(TAG, (_all, close: string, rawName: string, attrs: string) => {
      const name = rawName.toLowerCase();
      if (name === 'a') {
        if (!close) {
          links.push(attr(attrs, 'href'));
          return '';
        }
        const href = links.pop() ?? '';
        return href && !href.startsWith('#') ? ` ‹${shortUrl(href)}› ` : '';
      }
      if (close) return BLOCK.test(name) ? '\n' : '';
      if (name === 'img' || name === 'image') {
        const alt = attr(attrs, 'alt');
        const src = attr(attrs, 'src') || attr(attrs, 'href') || attr(attrs, 'xlink:href');
        return ` [img: ${shortUrl(src)}${alt ? ` — ${alt}` : ''}] `;
      }
      if (MEDIA.test(name)) {
        const src = attr(attrs, 'src') || attr(attrs, 'data');
        return src
          ? `\n[${name === 'source' || name === 'embed' || name === 'object' ? 'media' : name}: ${shortUrl(src)}]\n`
          : '';
      }
      return BLOCK.test(name) ? '\n' : '';
    });
  return decodeHTML(text)
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

/**
 * Decodes a DataGame payload that is not plain JSON: legacy unescape(), then XOR 146 (upstream helpers.decrypt),
 * except in the rubric, which is only escaped.
 */
export function decryptDataGame(payload: string): string {
  const s = payload.replace(/%u([0-9a-fA-F]{4})|%([0-9a-fA-F]{2})/g, (_m, u: string, x: string) =>
    String.fromCharCode(Number.parseInt(u ?? x, 16)),
  );
  if (s.startsWith('{')) return s;
  let out = '';
  for (let i = 0; i < s.length; i++) out += String.fromCharCode(146 ^ s.charCodeAt(i));
  return out;
}

/** Keys that are not the author's content: ids, interface messages and the editor's labels, in its UI language. */
const NOT_CONTENT = /^(?:msgs|textInfo\w*TextInput|.*[iI][dD])$/;
/**
 * Also skipped as text: settings whose value is a word, and a slide's Fabric.js canvas (shapes,
 * colours, alignments), whose text and images its `svg` already has.
 */
const NOT_TEXT = /^(?:typeGame|engine|fabric)$/;
/** A colour such as `#ffffff` has letters but is not text. */
const COLOR = /^#[0-9a-f]{3,8}$/i;

/**
 * Text of every string in an iDevice's JSON, in document order.
 * ponytail: heuristic (skips ids, labels, interface messages and strings without letters), no per-iDevice schema.
 */
export function jsonToLines(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') {
    if (/\p{L}/u.test(value) && !COLOR.test(value)) out.push(...htmlToLines(value));
  } else if (Array.isArray(value)) {
    for (const item of value) jsonToLines(item, out);
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value))
      if (!NOT_CONTENT.test(key) && !NOT_TEXT.test(key)) jsonToLines(item, out);
  }
  return out;
}

/**
 * The JSON properties as compared for settings changes: without ids, labels and interface messages,
 * keys sorted, so regenerated ids, another editor language or a re-serialization are no change.
 * Text that is not JSON is returned as it is.
 */
export function canonicalJson(json: string): string {
  const clean = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(clean)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.entries(value)
              .filter(([key]) => !NOT_CONTENT.test(key))
              .sort(([a], [b]) => (a < b ? -1 : 1))
              .map(([key, item]) => [key, clean(item)]),
          )
        : value;
  try {
    return JSON.stringify(clean(JSON.parse(json)));
  } catch {
    return json;
  }
}

const DATAGAME = /<div[^>]*class\s*=\s*["'][^"']*-DataGame[^"']*["'][^>]*>([\s\S]*?)<\/div>/gi;

/** The HTML without the first element that starts with `open`. */
function without(html: string, open: string, close: string): string {
  const start = html.indexOf(open);
  const end = start < 0 ? -1 : html.indexOf(close, start);
  return end < 0 ? html : html.slice(0, start) + html.slice(end + close.length);
}

/**
 * Lines of one iDevice: its HTML (with game data decoded), then whatever its JSON properties add.
 * A text iDevice repeats its HTML in the JSON, so lines the HTML already has are not repeated; a
 * true/false keeps only its instructions in the HTML and its questions in the JSON.
 */
export function ideviceLines(htmlView: string, jsonProperties: string): string[] {
  const lines: string[] = [];
  // The page of a rubric also has its interface messages and an escaped copy of its instructions.
  const page = without(
    without(htmlView, '<ul class="exe-rubrics-strings', '</ul>'),
    '<div class="exe-rubrics-richtext-data',
    '</div>',
  );
  const html = page.replace(DATAGAME, (_all, body: string) => {
    const payload = decodeHTML(body.trim());
    try {
      const data = JSON.parse(payload.startsWith('{') ? payload : decryptDataGame(payload));
      // The rest of a rubric is its table again, for older versions, its messages, and instructions the page shows.
      jsonToLines(data.typeGame === 'Rubric' && data.table ? data.table : data, lines);
    } catch {
      // Unreadable game data: nothing to show for it.
    }
    return '';
  });
  lines.unshift(...htmlToLines(html));
  if (jsonProperties.trim()) {
    // Lines the HTML already shows, as many times as it shows them.
    const shown = new Map<string, number>();
    for (const line of lines) shown.set(line, (shown.get(line) ?? 0) + 1);
    let fromJson: string[];
    try {
      fromJson = jsonToLines(JSON.parse(jsonProperties));
    } catch {
      // Damaged JSON is only worth reading as text when there is nothing else to show.
      fromJson = lines.length === 0 ? htmlToLines(jsonProperties) : [];
    }
    for (const line of fromJson) {
      const left = shown.get(line) ?? 0;
      if (left > 0) shown.set(line, left - 1);
      else lines.push(line);
    }
  }
  return lines;
}
