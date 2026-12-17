/**
 * Tests for the document reader helpers (src/utils/readerOutline.ts). Run with: npm run test:reader
 */
import assert from 'node:assert/strict';
import {
  clampZoom,
  currentOutlineId,
  DEFAULT_READER_PREFS,
  extractOutline,
  isNoiseHeading,
  outlineFromHeadings,
  plainHeadingText,
  READER_ZOOM_MAX,
  READER_ZOOM_MIN,
  sanitizeReaderPrefs,
  slugifyHeading,
} from '../src/utils/readerOutline.ts';

let passed = 0;
function test(name: string, fn: () => void): void {
  fn();
  passed++;
  console.log(`  [OK] ${name}`);
}

console.log('\n1. Índice de títulos');

test('extrai níveis, texto e linha, ignorando títulos dentro de blocos de código', () => {
  const md = [
    '# Título do Artigo',
    '',
    'texto',
    '## 1. Introdução',
    '```python',
    '# isto é um comentário, não um título',
    '```',
    '### 1.1 Contexto',
    '#### 1.1.1 Detalhe',
    '##### não entra (nível 5)',
    '## 2. Método',
  ].join('\n');
  const outline = extractOutline(md);
  assert.deepEqual(
    outline.map((o) => [o.level, o.text, o.line]),
    [
      [1, 'Título do Artigo', 1],
      [2, '1. Introdução', 4],
      [3, '1.1 Contexto', 8],
      [4, '1.1.1 Detalhe', 9],
      [2, '2. Método', 11],
    ]
  );
});

test('ids são estáveis e únicos mesmo com títulos repetidos', () => {
  const outline = extractOutline('## Results\n\ntext\n\n## Results\n\n## Results\n');
  assert.deepEqual(outline.map((o) => o.id), ['results', 'results-2', 'results-3']);
  assert.equal(new Set(outline.map((o) => o.id)).size, 3);
  assert.deepEqual(outline.map((o) => o.id), extractOutline('## Results\n\ntext\n\n## Results\n\n## Results\n').map((o) => o.id));
});

test('remove formatação, links e delimitadores matemáticos do texto do título', () => {
  assert.equal(plainHeadingText('**Bold** and `code` and [link](http://x.y) $E=mc^2$'), 'Bold and code and link E=mc^2');
  assert.equal(plainHeadingText('Title ##'), 'Title');
});

test('slug remove acentos e símbolos e nunca fica vazio', () => {
  assert.equal(slugifyHeading('Introdução & Método!'), 'introducao-metodo');
  assert.equal(slugifyHeading('???'), 'secao');
  assert.equal(slugifyHeading('a'.repeat(200)).length, 60);
});

test('marcadores de página não contam como seção', () => {
  assert.equal(isNoiseHeading('Page 3'), true);
  assert.equal(isNoiseHeading('Página 12'), true);
  assert.equal(isNoiseHeading('Introduction'), false);
});

test('limita a quantidade de entradas e aceita CRLF', () => {
  const many = Array.from({ length: 1000 }, (_, i) => `## Seção ${i}`).join('\r\n');
  assert.equal(extractOutline(many).length, 400);
  assert.equal(extractOutline('# A\r\n## B\r\n').length, 2);
});

test('título atual: o último que já passou do topo da área de leitura', () => {
  const pos = [
    { id: 'a', top: -300 },
    { id: 'b', top: -20 },
    { id: 'c', top: 400 },
  ];
  assert.equal(currentOutlineId(pos, 0), 'b');
  assert.equal(currentOutlineId([{ id: 'a', top: 200 }], 0), 'a', 'antes do primeiro título usa o primeiro');
  assert.equal(currentOutlineId([], 0), null);
});

test('índice vindo do DOM mantém o alinhamento com os títulos renderizados', () => {
  const rendered = [
    { level: 1, text: 'Paper' },
    { level: 2, text: 'Page 2' },
    { level: 2, text: 'Results' },
    { level: 2, text: '' },
    { level: 3, text: 'Results' },
    { level: 6, text: 'Deep' },
  ];
  const { ids, entries } = outlineFromHeadings(rendered);
  assert.equal(ids.length, rendered.length, 'um id por título renderizado, na mesma ordem');
  assert.deepEqual(ids, ['paper', 'page-2', 'results', 'secao', 'results-2', 'deep']);
  assert.deepEqual(entries.map((e) => e.text), ['Paper', 'Results', 'Results', 'Deep'], 'sem título vazio nem marcador de página');
  assert.deepEqual(entries.map((e) => e.id), ['paper', 'results', 'results-2', 'deep']);
  assert.equal(entries[3].level, 4, 'nível é limitado a 1-4');
  assert.equal(new Set(ids).size, ids.length);
});

console.log('\n2. Preferências de leitura');

test('zoom é limitado ao intervalo e arredondado ao passo', () => {
  assert.equal(clampZoom(10), READER_ZOOM_MIN);
  assert.equal(clampZoom(900), READER_ZOOM_MAX);
  assert.equal(clampZoom(114), 110);
  assert.equal(clampZoom(Number.NaN), DEFAULT_READER_PREFS.zoom);
});

test('valores inválidos do armazenamento caem nos padrões, sem lançar erro', () => {
  assert.deepEqual(sanitizeReaderPrefs(null), DEFAULT_READER_PREFS);
  assert.deepEqual(sanitizeReaderPrefs('lixo'), DEFAULT_READER_PREFS);
  assert.deepEqual(sanitizeReaderPrefs({ zoom: 'grande', width: 'gigante', showOutline: 'sim' }), DEFAULT_READER_PREFS);
  assert.deepEqual(sanitizeReaderPrefs({ zoom: 140, width: 'wide', showOutline: false }), {
    zoom: 140,
    width: 'wide',
    showOutline: false,
  });
});

console.log(`\nAll ${passed} reader tests passed.\n`);
