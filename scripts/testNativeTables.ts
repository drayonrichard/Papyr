/**
 * Tests for the native gridless table rebuild (server/nativeTables.ts) and its integration in the PDF pipeline.
 * Run with: npm run test:tables
 */
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import {
  detectGridlessTables,
  replaceBlockWithTable,
  tableRowsToGfm,
  type NativeTextItem,
  type RebuiltTable,
} from '../server/nativeTables.ts';
import { __setNativeTableRebuildForTests, extractRawPdfWithDiagnostics } from '../server/scraper.ts';

const H = 8;
const item = (str: string, x: number, y: number, fontKey?: string): NativeTextItem => ({
  str,
  x,
  y,
  width: str.length * 4.2,
  height: H,
  fontKey,
});

/** One visual line of a table: [x, text] per cell. */
function tableLines(startY: number, pitch: number, lines: Array<Array<[number, string]>>): NativeTextItem[] {
  const out: NativeTextItem[] = [];
  lines.forEach((cells, i) => {
    for (const [x, text] of cells) out.push(item(text, x, startY + i * pitch));
  });
  return out;
}

const COLS = [50, 130, 210, 290];
const staff: Array<Array<[number, string]>> = [
  [[COLS[0], 'Name'], [COLS[1], 'Role'], [COLS[2], 'City'], [COLS[3], 'Score']],
  [[COLS[0], 'Ana'], [COLS[1], 'Engineer'], [COLS[2], 'Lima'], [COLS[3], '10']],
  [[COLS[0], 'Bruno'], [COLS[1], 'Designer'], [COLS[2], 'Quito'], [COLS[3], '20']],
  [[COLS[0], 'Carla'], [COLS[1], 'Analyst'], [COLS[2], 'Bogota'], [COLS[3], '30']],
  [[COLS[0], 'Diego'], [COLS[1], 'Manager'], [COLS[2], 'Santiago'], [COLS[3], '40']],
  [[COLS[0], 'Elena'], [COLS[1], 'Director'], [COLS[2], 'Caracas'], [COLS[3], '50']],
  [[COLS[0], 'Fabio'], [COLS[1], 'Intern'], [COLS[2], 'Montevideo'], [COLS[3], '60']],
];

const words = (md: string) =>
  md
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .sort();

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  await fn();
  passed++;
  console.log(`  [OK] ${name}`);
}

function detect(items: NativeTextItem[], options = {}): { tables: RebuiltTable[]; rejected: string[] } {
  const rejected: string[] = [];
  const tables = detectGridlessTables(items, { ...options, onReject: (r) => rejected.push(r) });
  return { tables, rejected };
}

async function main(): Promise<void> {
  console.log('\n1. Detecção de tabelas sem grade');

  await test('reconstrói linhas e colunas de uma tabela simples', () => {
    const { tables } = detect(tableLines(200, 11, staff));
    assert.equal(tables.length, 1);
    assert.equal(tables[0].columns, 4);
    assert.equal(tables[0].rows.length, 7);
    assert.deepEqual(tables[0].rows[0], ['Name', 'Role', 'City', 'Score']);
    assert.deepEqual(tables[0].rows[6], ['Fabio', 'Intern', 'Montevideo', '60']);
  });

  await test('une células de várias linhas (continuação com a primeira coluna vazia)', () => {
    const lines = [...staff];
    lines.splice(3, 0, [[COLS[1], 'Senior']]); // linha extra só com a coluna 2, logo após a linha de Bruno
    lines.splice(2, 0, [[COLS[0], 'Bruno'], [COLS[1], 'Designer'], [COLS[2], 'Quito'], [COLS[3], '20']]);
    lines.splice(3, 1); // mantém uma única linha de Bruno
    const { tables } = detect(tableLines(200, 11, lines));
    assert.equal(tables.length, 1);
    const bruno = tables[0].rows.find((r) => r[0] === 'Bruno');
    assert.ok(bruno);
    assert.equal(bruno[1], 'Designer Senior');
    assert.equal(tables[0].rows.length, 7);
  });

  await test('células com dois itens ("OS" + "LM") ficam na mesma coluna', () => {
    const lines: Array<Array<[number, string]>> = staff.map((cells, i) =>
      i === 0 ? cells : cells.map(([x, t]) => (x === COLS[2] ? [x, t] : [x, t]) as [number, string])
    );
    const items = tableLines(200, 11, lines);
    items.push(item('OS', 250, 211), item('LM', 256, 211)); // 2 itens separados por um vão pequeno (1.8pt)
    const { tables } = detect(items);
    assert.equal(tables.length, 1);
    assert.ok(tables[0].rows.flat().some((c) => c.includes('OS') && c.includes('LM')));
  });

  await test('tabela pequena (4 linhas) só é aceita com legenda "Table N" por perto', () => {
    const small = tableLines(200, 11, staff.slice(0, 4));
    const without = detect(small);
    assert.equal(without.tables.length, 0);
    assert.ok(without.rejected.includes('tabela pequena sem legenda'));
    const withCaption = detect([...small, item('Table 1. Staff overview', 50, 180)]);
    assert.equal(withCaption.tables.length, 1);
  });

  console.log('\n2. Proteção contra falsos positivos');

  await test('texto em duas colunas (prosa) nunca vira tabela', () => {
    const items: NativeTextItem[] = [];
    for (let i = 0; i < 40; i++) {
      items.push(item('the quick brown fox jumps over the lazy dog and keeps running far', 50, 100 + i * 11));
      items.push(item('another long sentence that fills the second column of this page', 300, 100 + i * 11));
    }
    assert.equal(detect(items).tables.length, 0);
  });

  await test('região dominada por fonte matemática é ignorada', () => {
    const items = tableLines(200, 11, staff).map((it) => ({ ...it, fontKey: 'g_d0_f1' }));
    const { tables, rejected } = detect(items, { mathFontKeys: new Set(['g_d0_f1']) });
    assert.equal(tables.length, 0);
    assert.ok(rejected.includes('regiao dominada por fonte matematica'));
  });

  await test('coluna só de marcadores (•) indica lista com bolinhas, não tabela', () => {
    const lines: Array<Array<[number, string]>> = [
      [[50, 'Area'], [100, '•'], [130, 'Item'], [300, 'Owner']],
      ...['One', 'Two', 'Three', 'Four', 'Five', 'Six'].map(
        (n, i) => [[50, `Area ${i}`], [100, '•'], [130, `Thing ${n}`], [300, `Team ${n}`]] as Array<[number, string]>
      ),
    ];
    assert.equal(detect(tableLines(200, 11, lines)).tables.length, 0);
  });

  await test('primeira linha com citação ou texto longo não é cabeçalho (tabela continuada)', () => {
    const lines = [...staff];
    lines[0] = [[COLS[0], 'Study [12]'], [COLS[1], 'Lima'], [COLS[2], 'Quito'], [COLS[3], '7']];
    const { tables, rejected } = detect(tableLines(200, 11, lines));
    assert.equal(tables.length, 0);
    assert.ok(rejected.some((r) => r.includes('cabecalho')));
  });

  await test('duas citações na mesma célula (registros colados) recusam a tabela', () => {
    const lines = [...staff];
    lines[2] = [[COLS[0], 'Bruno'], [COLS[1], 'Designer [3] Planner [4]'], [COLS[2], 'Quito'], [COLS[3], '20']];
    const { tables, rejected } = detect(tableLines(200, 11, lines));
    assert.equal(tables.length, 0);
    assert.ok(rejected.includes('duas citacoes na mesma celula'));
  });

  await test('tabela recusada não vira tabela parcial (a região inteira é pulada)', () => {
    const lines = [...staff];
    lines[3] = [[COLS[0], 'Carla'], [COLS[1], 'x'.repeat(260)], [COLS[2], 'Bogota'], [COLS[3], '30']];
    assert.equal(detect(tableLines(200, 11, lines)).tables.length, 0);
  });

  console.log('\n3. Substituição no Markdown (só reformata palavras que já existem)');

  const plainMd = [
    'The table below lists staff and their scores for each city in the study.',
    '',
    'Table 1. Staff overview',
    'Name Role City Score',
    'Ana Engineer Lima 10',
    'Bruno Designer Quito 20',
    'Carla Analyst Bogota 30',
    'Diego Manager Santiago 40',
    'Elena Director Caracas 50',
    'Fabio Intern Montevideo 60',
    '',
    'As shown above, the Engineer and Designer roles score differently by city.',
  ].join('\n');
  const staffTable = detect(tableLines(200, 11, staff)).tables[0];

  await test('troca as linhas soltas por uma tabela GFM e preserva a prosa vizinha', () => {
    const res = replaceBlockWithTable(plainMd, staffTable);
    assert.ok(res);
    assert.ok(res.markdown.includes('| Name | Role | City | Score |'));
    assert.ok(res.markdown.includes('| --- | --- | --- | --- |'));
    assert.ok(res.markdown.includes('| Fabio | Intern | Montevideo | 60 |'));
    assert.ok(res.markdown.includes('The table below lists staff'));
    assert.ok(res.markdown.includes('As shown above, the Engineer and Designer roles'));
    assert.ok(res.markdown.includes('Table 1. Staff overview'));
    assert.deepEqual(words(res.markdown), words(plainMd), 'nenhuma palavra criada ou perdida');
  });

  await test('prosa que cita os mesmos termos NÃO é engolida pela tabela', () => {
    const noisy = [
      'Engineer and Designer roles in Lima and Quito reach a Score of 10 and 20 for the Name Ana.',
      'Carla, Diego and Elena work as Analyst, Manager and Director in Bogota, Santiago and Caracas.',
      '',
      ...plainMd.split('\n').slice(2, 10),
    ].join('\n');
    const res = replaceBlockWithTable(noisy, staffTable);
    assert.ok(res);
    assert.ok(res.markdown.includes('Engineer and Designer roles in Lima and Quito'));
    assert.ok(res.markdown.includes('Carla, Diego and Elena work as'));
    assert.deepEqual(words(res.markdown), words(noisy));
  });

  await test('se o bloco não contém as palavras da tabela, a página fica intacta', () => {
    assert.equal(replaceBlockWithTable('Just a paragraph about something completely different here and there.', staffTable), null);
    const partial = plainMd.split('\n').slice(0, 6).join('\n');
    assert.equal(replaceBlockWithTable(partial, staffTable), null);
  });

  await test('não toca em tabela que o @pdf2md já converteu', () => {
    const already = [
      'Table 1. Staff overview',
      '| Name | Role | City | Score |',
      '| --- | --- | --- | --- |',
      ...staff.slice(1).map((r) => `| ${r.map((c) => c[1]).join(' | ')} |`),
    ].join('\n');
    assert.equal(replaceBlockWithTable(already, staffTable), null);
  });

  await test('escapa "|" dentro das células e mantém o número de colunas', () => {
    const gfm = tableRowsToGfm([
      ['A', 'B'],
      ['x | y', 'z'],
    ]);
    assert.equal(gfm.split('\n')[2], '| x \\| y | z |');
    assert.equal(gfm.split('\n')[1], '| --- | --- |');
  });

  console.log('\n4. PDF de ponta a ponta (tabela sem grade, célula de várias linhas)');

  await test('o pipeline devolve uma tabela GFM e não perde nenhuma palavra', async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedStandardFont(StandardFonts.Helvetica);
    const page = pdf.addPage([595, 842]);
    const draw = (text: string, x: number, yFromTop: number, size = 10) =>
      page.drawText(text, { x, y: 842 - yFromTop, size, font });
    draw('A Study of Teams', 50, 60, 16);
    draw('This paper compares staff roles across several cities and reports scores for each of them.', 50, 90);
    draw('Table 1. Staff overview', 50, 130);
    const header = ['ID', 'Role', 'City', 'Model', 'Score'];
    const colX = [50, 100, 220, 330, 450];
    header.forEach((h, i) => draw(h, colX[i], 160));
    const rows: string[][] = [
      ['P1', 'Engineer', 'Lima', 'OS LM', '10'],
      ['P2', 'Designer', 'Quito', 'CS LM', '20'],
      ['P3', 'Analyst', 'Bogota', 'OS VLM', '30'],
      ['P4', 'Manager', 'Santiago', 'CS LM', '40'],
      ['P5', 'Director', 'Caracas', 'OS LM', '50'],
    ];
    let y = 176;
    rows.forEach((r) => {
      r.forEach((cell, i) => {
        if (i === 3) {
          const [a, b] = cell.split(' ');
          draw(a, colX[i], y);
          draw(b, colX[i] + 22, y); // second item of the same cell, a small gap away
        } else draw(cell, colX[i], y);
      });
      y += 14;
    });
    draw('wrapped', colX[1], y - 14 + 12); // second line of the last Role cell
    draw('Scores were collected during the second semester of the study in every city.', 50, y + 30);
    const buf = Buffer.from(await pdf.save());

    __setNativeTableRebuildForTests(false);
    const plain = await extractRawPdfWithDiagnostics(buf);
    __setNativeTableRebuildForTests(true);
    const rebuilt = await extractRawPdfWithDiagnostics(buf);

    const pipeRows = (md: string) => (md.match(/^\|.*\|\s*$/gm) || []).length;
    assert.equal(pipeRows(plain.rawMarkdown), 0, 'sem a reconstrução a tabela fica em linhas soltas');
    assert.ok(rebuilt.diagnostics.nativeTablesRebuilt && rebuilt.diagnostics.nativeTablesRebuilt >= 1);
    assert.ok(pipeRows(rebuilt.rawMarkdown) >= 7, 'cabeçalho + separador + 5 linhas');
    assert.ok(rebuilt.rawMarkdown.includes('| ID | Role | City | Model | Score |'));
    assert.match(rebuilt.rawMarkdown, /\| P3 \| Analyst( wrapped)? \| Bogota \| OS VLM \| 30 \|/);
    assert.deepEqual(words(rebuilt.rawMarkdown), words(plain.rawMarkdown), 'mesmas palavras, só formatadas');
    assert.ok(rebuilt.rawMarkdown.includes('A Study of Teams'));
    assert.ok(rebuilt.rawMarkdown.includes('Scores were collected during the second semester'));
  });

  console.log(`\nAll ${passed} native table tests passed.\n`);
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error('FAIL: native table tests failed:\n', err);
    process.exit(1);
  }
);
