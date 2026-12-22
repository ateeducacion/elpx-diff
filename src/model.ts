import { decodeXML } from 'entities';

import { canonicalJson, ideviceLines } from './text.js';
import { ElpxError, readPackage, type ZipEntry } from './zip.js';

/**
 * Settings a teacher chooses for a page, a box or an iDevice, with the value eXeLearning gives them when
 * a file does not write them. A page's "different title on the page" (editableInPage) shows titlePage
 * instead of its name, so titlePage counts only while that is on: otherwise the editor keeps the name
 * there. The other properties (titleNode, identifier) are the editor's own bookkeeping and are not compared.
 */
export const SETTINGS: Record<string, string> = {
  visibility: 'true',
  teacherOnly: 'false',
  allowToggle: 'true',
  minimized: 'false',
  hidePageTitle: 'false',
  highlight: 'false',
  editableInPage: 'false',
  titlePage: '',
  cssClass: '',
};
/** Setting name → value, every setting present (defaults filled in). */
export type Settings = Record<string, string>;

export interface Idevice {
  id: string;
  type: string;
  settings: Settings;
  lines: string[];
  /** Source the lines come from (HTML and JSON), to notice changes the text does not show (formatting, settings). */
  raw: string;
}
export interface Block {
  id: string;
  name: string;
  settings: Settings;
  idevices: Idevice[];
}
export interface Page {
  id: string;
  parentId: string;
  title: string;
  depth: number;
  settings: Settings;
  blocks: Block[];
}
export interface Resource {
  size: number;
  crc: number;
}
export interface Project {
  title: string;
  meta: Map<string, string>;
  /** In navigation order (depth first). */
  pages: Page[];
  resources: Map<string, Resource>;
}

interface Node {
  name: string;
  children: Node[];
  text: string;
}

const TOKEN =
  /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<![^>]*>|<\/[^>]*>|<([^\s>/]+)(?:"[^"]*"|'[^']*'|[^>"'])*?(\/?)>|([^<]+)/g;

/** Characters XML 1.0 forbids, even inside CDATA: eXeLearning does not open a file that has one. */
// oxlint-disable-next-line no-control-regex
const FORBIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/;

const localName = (name: string): string => name.replace(/^.*:/, '');

/**
 * Minimal XML reader for content.xml: element names, text and CDATA (attributes are not needed).
 * It is not a validating parser, but elements that do not close where they should are refused:
 * eXeLearning does not open such a file, and what could be recovered from it would be compared as if
 * it were the project.
 */
function parseXml(xml: string): Node {
  const root: Node = { name: '', children: [], text: '' };
  const stack = [root];
  /** Qualified names of the open elements, as written, parallel to stack (without the root). */
  const open: string[] = [];
  const malformed = (what: string): ElpxError => new ElpxError(`content.xml is not well-formed: ${what}`);
  const forbidden = FORBIDDEN.exec(xml);
  if (forbidden)
    throw malformed(`forbidden character U+${forbidden[0].charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`);
  for (const m of xml.matchAll(TOKEN)) {
    const top = stack[stack.length - 1]!;
    if (m[1] !== undefined) top.text += m[1];
    else if (m[4] !== undefined) top.text += decodeXML(m[4]);
    else if (m[2] !== undefined) {
      if (top === root && root.children.length > 0) throw malformed('more than one root element');
      const node: Node = { name: localName(m[2]), children: [], text: '' };
      top.children.push(node);
      if (!m[3]) {
        stack.push(node);
        open.push(m[2]);
      }
    } else if (m[0].startsWith('</')) {
      const name = m[0].slice(2, -1).trim();
      const expected = open.pop();
      if (expected === undefined) throw malformed(`</${name}> closes nothing`);
      if (name !== expected) throw malformed(`<${expected}> is closed by </${name}>`);
      stack.pop();
    }
  }
  if (open.length > 0) throw malformed(`<${open[open.length - 1]}> is never closed`);
  if (root.text.trim() !== '') throw malformed('text outside the root element');
  return root;
}

const child = (node: Node | undefined, name: string): Node | undefined => node?.children.find((c) => c.name === name);
const children = (node: Node | undefined, name: string): Node[] => node?.children.filter((c) => c.name === name) ?? [];
const text = (node: Node | undefined, name: string): string => child(node, name)?.text.trim() ?? '';
const keyValues = (node: Node | undefined, item: string): [string, string][] =>
  children(node, item).map((n) => [text(n, 'key'), text(n, 'value')]);
/** The settings among a properties element's key/value items. */
const settings = (node: Node | undefined, container: string, item: string): Settings => {
  const values = new Map(keyValues(child(node, container), item));
  const out = Object.fromEntries(Object.entries(SETTINGS).map(([key, fallback]) => [key, values.get(key) ?? fallback]));
  if (out.editableInPage !== 'true') out.titlePage = SETTINGS.titlePage!;
  return out;
};

/** Files the author added (everything else in the package is generated by the export). */
const isResource = (name: string): boolean =>
  name.startsWith('content/resources/') || name.startsWith('custom/') || name === 'screenshot.png';
/** Rewritten on every save: they would make every comparison differ. */
const NOISE = new Set(['pp_modified', 'pp_screenshot']);

/** Reads a project from a file, or from the entries readPackage already found (to read a package once). */
export async function loadProject(input: Blob | Uint8Array | Map<string, ZipEntry>): Promise<Project> {
  const entries =
    input instanceof Map
      ? input
      : await readPackage(input instanceof Blob ? input : new Blob([input as Uint8Array<ArrayBuffer>]));
  const content = entries.get('content.xml');
  if (!content) {
    throw new ElpxError(
      entries.has('contentv3.xml')
        ? 'Legacy .elp project (eXeLearning 2.x): open it in eXeLearning and save it as .elpx first'
        : 'Not an eXeLearning project: content.xml is missing',
    );
  }
  const ode = child(parseXml(new TextDecoder().decode(await content.read())), 'ode');
  if (!ode) throw new ElpxError('content.xml is not an eXeLearning project');

  const meta = new Map<string, string>();
  for (const [key, value] of keyValues(child(ode, 'userPreferences'), 'userPreference')) meta.set(key, value);
  const version = keyValues(child(ode, 'odeResources'), 'odeResource').find(([key]) => key === 'exe_version');
  if (version) meta.set('exe_version', version[1]);
  for (const [key, value] of keyValues(child(ode, 'odeProperties'), 'odeProperty'))
    if (!NOISE.has(key)) meta.set(key, value);

  const flat = children(child(ode, 'odeNavStructures'), 'odeNavStructure').map((nav) => ({
    order: Number(text(nav, 'odeNavStructureOrder')) || 0,
    page: {
      id: text(nav, 'odePageId'),
      parentId: text(nav, 'odeParentPageId'),
      title: text(nav, 'pageName'),
      depth: 0,
      settings: settings(nav, 'odeNavStructureProperties', 'odeNavStructureProperty'),
      blocks: children(child(nav, 'odePagStructures'), 'odePagStructure')
        .map((block) => ({
          order: Number(text(block, 'odePagStructureOrder')) || 0,
          id: text(block, 'odeBlockId'),
          name: text(block, 'blockName'),
          settings: settings(block, 'odePagStructureProperties', 'odePagStructureProperty'),
          idevices: children(child(block, 'odeComponents'), 'odeComponent')
            .map((c) => {
              const html = child(c, 'htmlView')?.text ?? '';
              const json = child(c, 'jsonProperties')?.text ?? '';
              return {
                order: Number(text(c, 'odeComponentsOrder')) || 0,
                id: text(c, 'odeIdeviceId'),
                type: text(c, 'odeIdeviceTypeName'),
                settings: settings(c, 'odeComponentsProperties', 'odeComponentsProperty'),
                lines: ideviceLines(html, json),
                raw: [html.trim(), canonicalJson(json.trim())].filter(Boolean).join('\n'),
              };
            })
            .sort((x, y) => x.order - y.order)
            .map(({ order: _order, ...idevice }): Idevice => idevice),
        }))
        .sort((x, y) => x.order - y.order)
        .map(({ order: _order, ...block }): Block => block),
    } as Page,
  }));

  // The XML lists pages flat; the tree comes from the parent ids and the order among siblings.
  // An empty id is no id: a page without one is a root page, not the parent of every root page.
  const ids = new Set(flat.map((f) => f.page.id).filter(Boolean));
  const pages: Page[] = [];
  const visit = (parentId: string | undefined, depth: number): void => {
    for (const f of flat
      .filter((x) => (parentId === undefined ? !ids.has(x.page.parentId) : x.page.parentId === parentId))
      .sort((x, y) => x.order - y.order)) {
      if (pages.includes(f.page)) continue; // a cycle or a repeated id
      f.page.depth = depth;
      pages.push(f.page);
      if (f.page.id) visit(f.page.id, depth + 1);
    }
  };
  visit(undefined, 0);

  const resources = new Map<string, Resource>();
  for (const e of entries.values()) if (isResource(e.name)) resources.set(e.name, { size: e.size, crc: e.crc });
  return { title: meta.get('pp_title') ?? '', meta, pages, resources };
}
