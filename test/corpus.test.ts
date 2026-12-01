// The shared corpus of .elpx packages (https://github.com/ateeducacion/elpx-test-corpus): every package
// compared with itself, and pairs made of a package and a variant with one known change.
import { describe, expect, test } from 'bun:test';

import { loadIndex, readCorpusFile } from 'elpx-test-corpus';

import { diffElpx, type ElpxDiff } from '../src/diff.js';
import { loadProject } from '../src/model.js';
import { ElpxError } from '../src/zip.js';

const index = loadIndex();
const { cases, pairs } = index;
const caseById = (id: string) => cases.find((c) => c.id === id);
const pairById = (id: string) => pairs.find((p) => p.id === id);

test('the corpus index has the schema this test reads', () => expect(index.schemaVersion).toBe(1));

/** Something a learner or teacher sees changed: content, navigation or metadata (not only files). */
const contentChanged = (d: ElpxDiff): boolean =>
  d.metadata.length > 0 || d.pages.some((p) => p.status !== 'unchanged' || p.moved);

// A gap with an open issue. test.failing turns red when it is fixed: move the pair to the others then.
const CHANGE_NOT_SEEN_YET = ['pairs/teacher-only-exposed']; // #4
/** Files elpx-diff lists as resources (src/model.ts isResource); other package files are not compared. */
const isResource = (path: string): boolean =>
  path.startsWith('content/resources/') || path.startsWith('custom/') || path === 'screenshot.png';

describe('a package compared with itself', () => {
  // Every package eXeLearning opens and that is safe to read, wrapped and nested ones included.
  const readable = cases.filter((c) => c.expected.fingerprint);
  test.each(readable.map((c) => [c.id, c.file] as const))('%s has no differences', async (_, file) => {
    const bytes = readCorpusFile(file);
    expect((await diffElpx(bytes, bytes)).identical).toBe(true);
  });
});

describe('a file that is not a readable package', () => {
  const unreadable = cases.filter(
    (c) => !c.expected.opens && c.expected.errors.some((e) => /^(ZIP_|CONTENT_XML_|XML_|NESTED_)/.test(e)),
  );
  test.each(unreadable.map((c) => [c.id, c.file] as const))('%s is refused', async (_, file) => {
    const bytes = readCorpusFile(file);
    await expect(diffElpx(bytes, bytes)).rejects.toBeInstanceOf(ElpxError);
  });
  test('every kind of unreadable file is covered', () =>
    expect(new Set(unreadable.flatMap((c) => c.expected.errors)).size).toBe(4));
});

describe('packages eXeLearning would refuse or mishandle, read without harm', () => {
  test('invalid/zip-slip: compared as a project; the climbing entry is not listed', async () => {
    const bytes = readCorpusFile(caseById('invalid/zip-slip')!.file);
    expect((await diffElpx(bytes, bytes)).identical).toBe(true);
    expect([...(await loadProject(bytes)).resources.keys()].some((name) => name.includes('..'))).toBe(false);
  });

  test('invalid/missing-page-id: the page without an id is still compared', async () => {
    const bytes = readCorpusFile(caseById('invalid/missing-page-id')!.file);
    expect((await loadProject(bytes)).pages.map((p) => p.title)).toEqual(['Anonymous']);
    expect((await diffElpx(bytes, bytes)).identical).toBe(true);
  });
});

describe('a package and a variant with one known change', () => {
  const diffOf = (p: (typeof pairs)[number]): Promise<ElpxDiff> =>
    diffElpx(readCorpusFile(p.base), readCorpusFile(p.file));
  const seen = pairs.filter((p) => !CHANGE_NOT_SEEN_YET.includes(p.id));

  test.each(seen.map((p) => [p.id, p] as const))('%s: a change is reported exactly when there is one', async (_, p) => {
    const diff = await diffOf(p);
    expect(contentChanged(diff)).toBe(!p.expected.equal);
    // Files that changed are listed as resources, whether or not the content did.
    const files = p.expected.filesChanged.filter(isResource);
    expect(diff.resources.flatMap((r) => (r.oldPath ? [r.oldPath, r.path] : [r.path])).sort()).toEqual(files);
    expect(diff.identical).toBe(p.expected.equal && files.length === 0);
  });

  // Looked up and diffed outside test.failing, so that only the missing report can make it fail.
  test.each(CHANGE_NOT_SEEN_YET)('%s exists and is compared', async (id) => {
    expect(pairById(id)).toBeDefined();
    await diffOf(pairById(id)!);
  });
  test.failing.each(CHANGE_NOT_SEEN_YET)('%s: the change is reported', async (id) => {
    const diff = await diffOf(pairById(id)!).catch(() => undefined);
    if (!diff) return; // reported by the test above
    expect(contentChanged(diff)).toBe(true);
  });

  test('a reworded question shows the old and the new statement (#3)', async () => {
    const diff = await diffOf(pairs.find((p) => p.id === 'pairs/question-text-changed')!);
    const lines = diff.pages[0]!.blocks[0]!.idevices[0]!.lines.filter((l) => l.op !== ' ').map((l) => l.op + l.text);
    expect(lines).toEqual([
      '-The Earth is the third planet from the Sun.',
      '+The Earth is the fourth planet from the Sun.',
    ]);
  });

  test('a flipped answer marks the iDevice as modified, also inside an obfuscated game (#3)', async () => {
    for (const id of ['pairs/answer-changed', 'pairs/encrypted-answer-changed']) {
      const idevice = (await diffOf(pairs.find((p) => p.id === id)!)).pages[0]!.blocks[0]!.idevices[0]!;
      expect([id, idevice.status]).toEqual([id, 'modified']);
    }
  });
});
