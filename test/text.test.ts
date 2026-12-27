import { expect, test } from 'bun:test';

import { readCorpusFile, summarize } from 'elpx-test-corpus';

import { canonicalJson, decryptDataGame, htmlToLines, ideviceLines, jsonToLines } from '../src/text.js';

const encrypt = (value: unknown): string =>
  escape([...JSON.stringify(value)].map((c) => String.fromCharCode(c.charCodeAt(0) ^ 146)).join(''));

test('one line per block element, entities decoded, whitespace collapsed', () => {
  expect(
    htmlToLines('<h2>T&iacute;tulo</h2><p>Uno   <b>dos</b><br>tres</p><ul><li>a</li><li>b &amp; c</li></ul>'),
  ).toEqual(['Título', 'Uno dos', 'tres', 'a', 'b & c']);
  expect(htmlToLines('')).toEqual([]);
  expect(htmlToLines('sin etiquetas')).toEqual(['sin etiquetas']);
});

test('scripts, styles and comments are dropped', () => {
  expect(
    htmlToLines('<p>a</p><script>alert("<p>x</p>")</script><style>p{color:red}</style><!-- <p>no</p> --><p>b</p>'),
  ).toEqual(['a', 'b']);
});

test('links show their target, except anchors and empty ones', () => {
  expect(htmlToLines('<a href="https://x.org">enlace</a>')).toEqual(['enlace ‹https://x.org›']);
  expect(htmlToLines("<a href='{{context_path}}/content/resources/guia.pdf'>guía</a>")).toEqual(['guía ‹guia.pdf›']);
  expect(htmlToLines('<a href="#top">arriba</a> <a>nada</a> <a name=x>ancla</a>')).toEqual(['arriba nada ancla']);
  expect(htmlToLines('texto</a> suelto')).toEqual(['texto suelto']); // a stray closing tag
});

test('images and media become visible markers', () => {
  expect(htmlToLines('<img src="{{context_path}}/content/resources/a.png" alt="Foto" title="a > b">')).toEqual([
    '[img: a.png — Foto]',
  ]);
  expect(htmlToLines('<img src=b.png>')).toEqual(['[img: b.png]']);
  expect(htmlToLines('<video controls><source src="v.mp4"><track src="s.vtt"></video>')).toEqual([
    '[media: v.mp4]',
    '[track: s.vtt]',
  ]);
  expect(htmlToLines('<audio src="a.mp3"></audio><iframe src="https://y.tv/1"></iframe>')).toEqual([
    '[audio: a.mp3]',
    '[iframe: https://y.tv/1]',
  ]);
  expect(htmlToLines('<object data="doc.pdf"></object><embed src="e.swf">')).toEqual([
    '[media: doc.pdf]',
    '[media: e.swf]',
  ]);
});

test('JSON strings in document order, without ids, interface messages or non-text', () => {
  expect(
    jsonToLines({
      ideviceId: 'x1',
      id: 'x2',
      title: 'Hola',
      msgs: { ok: 'Bien' },
      n: 3,
      on: true,
      none: null,
      list: ['<p>Uno</p><p>Dos</p>', '123', { deep: 'Tres' }],
    }),
  ).toEqual(['Hola', 'Uno', 'Dos', 'Tres']);
});

test('game data: obfuscated or plain JSON, unreadable data ignored', () => {
  expect(decryptDataGame(encrypt({ a: 'ñ€' }))).toBe('{"a":"ñ€"}'); // %XX and %uXXXX
  const data = { question: '¿Capital?', msgs: { ok: 'Bien' } };
  expect(ideviceLines(`<p>Juego</p><div class="quiz-DataGame js-hidden">${encrypt(data)}</div>`, '')).toEqual([
    'Juego',
    '¿Capital?',
  ]);
  expect(ideviceLines(`<div class='quiz-DataGame'>${JSON.stringify(data).replace(/"/g, '&quot;')}</div>`, '')).toEqual([
    '¿Capital?',
  ]);
  // A rubric only escapes its data.
  expect(ideviceLines(`<div class="exe-rubrics-DataGame">${escape(JSON.stringify({ a: 'Años…' }))}</div>`, '')).toEqual(
    ['Años…'],
  );
  expect(ideviceLines('<p>Juego</p><div class="quiz-DataGame">%%%</div>', '')).toEqual(['Juego']);
});

test('a rubric as the editor saves it: each text once and no interface messages', () => {
  const saved = summarize(readCorpusFile('valid/oa-con-evaluacion.elpx'));
  const rubric = saved.pages.flatMap((p) => p.blocks.flatMap((b) => b.idevices)).find((d) => d.type === 'rubric')!;
  const lines = ideviceLines(rubric.html, rubric.json);
  expect(lines.length).toBeGreaterThan(5);
  expect(lines.filter((line, i) => lines.indexOf(line) !== i)).toEqual([]);
  expect(lines.filter((line) => /%[0-9A-F]{2}|SCORM/.test(line))).toEqual([]);
  // Its data has its own copy of the instructions, with the addresses of the editor.
  const data = { typeGame: 'Rubric', table: { title: 'Diario' }, instructions: '<img src="asset://1.jpg">' };
  const page = `<img src="foto.jpg"><div class="exe-rubrics-DataGame">${escape(JSON.stringify(data))}</div>`;
  expect(ideviceLines(page, '')).toEqual(['[img: foto.jpg]', 'Diario']);
});

test('the answer of a game is listed although the page has the same text', () => {
  const page = (answers: string[]) => `<p>Agua</p><div class="x-DataGame">${encrypt({ answers })}</div>`;
  expect(ideviceLines(page(['Agua', 'Fuego']), '')).toEqual(['Agua', 'Agua', 'Fuego']);
});

test('iDevices without HTML use their JSON properties', () => {
  expect(ideviceLines('', '{"ideviceId":"x1","eXeFormInstructions":"<p>Completa</p>","n":3}')).toEqual(['Completa']);
  expect(ideviceLines('', '<p>no es JSON</p>')).toEqual(['no es JSON']);
  expect(ideviceLines('', '  ')).toEqual([]);
});

test('iDevices with HTML and JSON: the JSON adds what the HTML does not show', () => {
  // A text iDevice repeats its HTML in the JSON: nothing is shown twice.
  expect(
    ideviceLines('<p>Hola</p><p>Mundo</p>', '{"ideviceId":"x1","textTextarea":"<p>Hola</p><p>Mundo</p>"}'),
  ).toEqual(['Hola', 'Mundo']);
  // A true/false keeps its instructions in the HTML and its questions only in the JSON.
  const game = {
    typeGame: 'TrueOrFalse',
    eXeGameInstructions: '<p>Elige</p>',
    questionsGame: [{ question: '<p>El agua hierve a 100 °C</p>', feedback: '<p>A 1 atm</p>', solution: 1 }],
    msgs: { msgTrue: 'Verdadero' },
  };
  expect(ideviceLines('<div class="TOFP-instructions"><p>Elige</p></div>', JSON.stringify(game))).toEqual([
    'Elige',
    'El agua hierve a 100 °C',
    'A 1 atm',
  ]);
  // Damaged JSON next to readable HTML is not shown as text.
  expect(ideviceLines('<p>HTML</p>', '{"textTextarea":"<p>roto')).toEqual(['HTML']);
});

test('JSON settings and interface labels are not content lines', () => {
  const text = {
    textInfoDurationInput: '2 horas',
    textInfoDurationTextInput: 'Duración:',
    textInfoParticipantsTextInput: 'Agrupamiento:',
  };
  expect(jsonToLines({ typeGame: 'TrueOrFalse', ...text })).toEqual(['2 horas']);
});

test('a JSON line equal to an HTML line still shows when it is a second occurrence', () => {
  // The instructions and a question with the same words: the question is not hidden by the instructions.
  const json = JSON.stringify({ eXeGameInstructions: '<p>Elige</p>', questionsGame: [{ question: '<p>Elige</p>' }] });
  expect(ideviceLines('<p>Elige</p>', json)).toEqual(['Elige', 'Elige']);
});

test('canonicalJson ignores ids, interface messages, key order and escaping', () => {
  const a = '{"ideviceId":"x1","textTextarea":"<p>é</p>","msgs":{"ok":"Bien"},"q":[{"id":"1","b":2,"a":1}]}';
  const b = '{"q":[{"a":1,"b":2,"id":"9"}],"textTextarea":"<p>\\u00e9</p>","ideviceId":"y2"}';
  expect(canonicalJson(a)).toBe(canonicalJson(b));
  expect(canonicalJson('{"q":1}')).not.toBe(canonicalJson('{"q":2}'));
  expect(canonicalJson('no JSON')).toBe('no JSON');
});

test('a Fabric.js slide: the text and images of its SVG, not its markup or its canvas', () => {
  const svg =
    '<?xml version="1.0" encoding="UTF-8" standalone="no" ?>\n' +
    '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n' +
    '<svg viewBox="0 0 1280 720"><desc>Created with Fabric.js 7.4.0</desc>' +
    '<g><text xml:space="preserve"><tspan x="0">Bucles y</tspan><tspan x="0">automatización</tspan></text></g>' +
    '<g><text><tspan>2 sesiones</tspan></text></g>' +
    '<g><image xlink:href="{{context_path}}/content/resources/portada.png" x="0"></image></g></svg>';
  const json = JSON.stringify({
    ideviceId: 'x',
    version: 3,
    engine: 'fabric',
    background: '#ffffff',
    fabric: {
      version: '7.4.0',
      objects: [
        { type: 'Rect', originX: 'center', fill: '#FBF3E9', strokeLineCap: 'butt', fillRule: 'nonzero' },
        { type: 'Textbox', text: 'Bucles y\nautomatización', fontFamily: 'Arial' },
        { type: 'Image', src: '{{context_path}}/content/resources/portada.png', crossOrigin: 'anonymous' },
      ],
    },
    svg,
  });
  const lines = ['Bucles y', 'automatización', '2 sesiones', '[img: portada.png]'];
  expect(ideviceLines(`<section class="slide-export">${svg}</section>`, json)).toEqual(lines);
  expect(ideviceLines('', json)).toEqual(lines);
});
