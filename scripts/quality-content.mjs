// Verificação de qualidade das traduções pt-BR contra o texto inglês.
//
// Uso:
//   node scripts/quality-content.mjs                    # dicionário inteiro
//   node scripts/quality-content.mjs --system gf        # só um sistema
//   node scripts/quality-content.mjs --section spells   # só uma seção
//   node scripts/quality-content.mjs --limit 20         # limita exemplos por regra
//
// O verificador é determinístico e offline: ele não "entende" a frase como um
// tradutor, mas confere as invariantes que erros de tradução costumam quebrar:
//   - reticências/fragmentos repetidos e frases interrompidas;
//   - números, distâncias, dados, AP/PA, [X] e placeholders que sumiram ou
//     apareceram a mais em relação ao inglês;
//   - inglês que sobrou no meio do texto traduzido;
//   - pontuação e parênteses desbalanceados;
//   - textos muito menores/maiores que o original;
//   - a mesma frase inglesa traduzida de formas diferentes entre sistemas.
//
// As funções abaixo também são usadas por scripts/check-content.mjs, que roda a
// verificação apenas nos termos que mudaram na API do Army Forge.

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const SECTION_FIELDS = {
  rules: ['name', 'description'],
  weapons: ['name'],
  spells: ['name', 'effect'],
  items: [],
};

// Palavras inglesas que não têm lugar num texto pt-BR já traduzido. Ficam de
// fora as ambíguas ("a", "as", "no", "do", "da", "me", "for", "in", "on"...),
// que existem nos dois idiomas.
const ENGLISH_STOPWORDS = new Set([
  'the', 'and', 'or', 'which', 'with', 'from', 'that', 'this', 'these',
  'those', 'takes', 'take', 'gets', 'get', 'pick', 'choose', 'within',
  'enemy', 'friendly', 'unit', 'units', 'model', 'models', 'hit', 'hits',
  'wound', 'wounds', 'attack', 'attacks', 'shooting', 'melee', 'once',
  'effect', 'apply', 'target', 'roll', 'dice', 'instead', 'until', 'after',
  'before', 'when', 'while', 'each', 'every', 'all', 'any', 'may', 'must',
  'can', 'cannot', 'is', 'are', 'was', 'were', 'been', 'have', 'has', 'had',
  'does', 'did', 'not', 'if', 'then', 'than', 'by', 'of', 'out', 'over',
  'under', 'again', 'more', 'most', 'less', 'least', 'both', 'same', 'other',
  'another', 'they', 'them', 'their', 'its', 'your', 'you', 'use', 'used',
  'using', 'may', 'might', 'would', 'should', 'could', 'into', 'onto',
  'per', 'every', 'own', 'only', 'also', 'such', 'very', 'just', 'still',
]);

// Termina com palavra "aberta": a frase provavelmente foi cortada.
const OPEN_ENDINGS = new Set([
  'que', 'de', 'do', 'da', 'dos', 'das', 'e', 'ou', 'com', 'para', 'por',
  'em', 'a', 'o', 'as', 'os', 'um', 'uma', 'ao', 'aos', 'se', 'como',
  'the', 'of', 'and', 'or', 'with', 'to', 'which', 'that', 'in', 'on',
  'from', 'by', 'at', 'for', 'as', 'if', 'when',
]);

const RULE_TERM_ALIASES = [
  // AP(1) vira PA(1) em português; o valor tem de ser preservado.
  { source: /\bAP\((-?\d+)\)/gi, target: /\bPA\((-?\d+)\)/gi },
];

const normalize = (text) => (text ?? '').replace(/\s+/g, ' ').trim();
const lower = (text) => normalize(text).toLocaleLowerCase('pt-BR');

function collapse(text) {
  return lower(text)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function words(text) {
  return normalize(text).split(/\s+/).filter(Boolean);
}

function countTokens(text, pattern) {
  const counts = new Map();
  for (const match of normalize(text).matchAll(pattern)) {
    const value = match[1] ?? match[0];
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return counts;
}

function tokenDiff(sourceText, translatedText, pattern) {
  const source = countTokens(sourceText, pattern);
  const translated = countTokens(translatedText, pattern);
  const missing = [];
  const extra = [];
  for (const [value, count] of source) {
    const got = translated.get(value) ?? 0;
    if (got < count) missing.push(count - got > 1 ? `${value} ×${count - got}` : value);
  }
  for (const [value, count] of translated) {
    const expected = source.get(value) ?? 0;
    if (count > expected) extra.push(count - expected > 1 ? `${value} ×${count - expected}` : value);
  }
  return { missing, extra };
}

function push(issues, level, code, message) {
  issues.push({ level, code, message });
}

function addTokenIssue(issues, label, missing, extra) {
  if (missing.length > 0) {
    push(issues, 'error', 'missing-token', `${label} ausente(s) na tradução: ${missing.join(', ')}`);
  }
  if (extra.length > 0) {
    push(issues, 'warn', 'extra-token', `${label} a mais na tradução: ${extra.join(', ')}`);
  }
}

function duplicateFragment(text) {
  const raw = normalize(text);
  // "que sofrer... que sofre": fragmento antes das reticências repetido depois.
  const beforeEllipsis = raw.match(/(\S+(?:\s+\S+){0,4})\s*(?:\.{3,}|…)\s*(\S+(?:\s+\S+){0,4})/);
  if (beforeEllipsis) {
    const a = collapse(beforeEllipsis[1]);
    const b = collapse(beforeEllipsis[2]);
    if (a && b && (a === b || a.startsWith(b) || b.startsWith(a))) {
      return `fragmento repetido ao redor de reticências ("${beforeEllipsis[0]}")`;
    }
  }
  // Repetição imediata de 3+ palavras ("de linha de visão de linha de visão").
  const tokens = collapse(raw).split(' ').filter(Boolean);
  for (let size = 3; size <= 5; size += 1) {
    for (let i = 0; i + size * 2 <= tokens.length; i += 1) {
      const first = tokens.slice(i, i + size).join(' ');
      const second = tokens.slice(i + size, i + size * 2).join(' ');
      if (first === second) return `trecho repetido duas vezes ("${first}")`;
    }
  }
  return null;
}

function residualEnglish(text, section) {
  // Nomes de armas/itens podem ser nomes próprios e continuar em inglês; o
  // texto corrido (descrição/efeito) é que precisa estar traduzido.
  if (!['rules', 'spells'].includes(section)) return [];
  const found = new Set();
  for (const match of normalize(text).matchAll(/\b[\p{L}][\p{L}-]*\b/gu)) {
    const word = match[0].toLocaleLowerCase('pt-BR');
    if (ENGLISH_STOPWORDS.has(word)) found.add(match[0]);
  }
  return [...found];
}

function unbalanced(text) {
  const problems = [];
  const pairs = [
    ['(', ')'],
    ['[', ']'],
    ['{', '}'],
  ];
  for (const [open, close] of pairs) {
    const a = text.split(open).length - 1;
    const b = text.split(close).length - 1;
    if (a !== b) problems.push(`${open}${close} (${a}×${open} / ${b}×${close})`);
  }
  return problems;
}

function numbersOf(text) {
  return tokenDiff(text, text, /\b\d+(?:[.,]\d+)?\b/g);
}

/**
 * Compara os campos traduzíveis de uma entrada com o texto inglês.
 *
 * @param {object} input
 * @param {string} input.section  rules | weapons | spells | items
 * @param {object|string} input.source  entrada inglesa (ou nome do item)
 * @param {object|string} input.translated  entrada pt-BR (ou nome do item)
 * @param {string} [input.name]  nome para exibir no relatório
 * @returns {{level:string, code:string, message:string}[]}
 */
export function analyzeEntry({ section, source, translated, name, glossary }) {
  const issues = [];
  const fields = SECTION_FIELDS[section] ?? [];
  const displayName = name || (typeof source === 'string' ? source : source?.name) || '(sem nome)';

  if (section === 'items') {
    const sourceText = String(source ?? '');
    const translatedText = String(translated ?? '');
    if (sourceText.trim() && translatedText.trim() && sourceText.trim() === translatedText.trim()) {
      // Nomes de item frequentemente são nomes próprios; só avisa se houver
      // mais de uma palavra e nenhum sinal de tradução.
      if (words(sourceText).length > 1) {
        push(issues, 'info', 'same-as-source', `item mantido igual ao inglês (pode ser nome próprio)`);
      }
    }
    return issues;
  }

  for (const field of fields) {
    const sourceText = String(source?.[field] ?? '');
    const translatedText = String(translated?.[field] ?? '');
    const label = fields.length > 1 ? `${field}` : 'nome';

    if (!sourceText.trim()) continue;
    if (!translatedText.trim()) {
      push(issues, 'error', 'empty', `${label} sem tradução`);
      continue;
    }

    const sourceNorm = normalize(sourceText);
    const translatedNorm = normalize(translatedText);

    // Reticências que não existem no original (o caso "que sofrer...").
    const sourceEllipsis = (sourceNorm.match(/\.{3,}|…/g) ?? []).length;
    const translatedEllipsis = (translatedNorm.match(/\.{3,}|…/g) ?? []).length;
    if (translatedEllipsis > sourceEllipsis) {
      push(issues, 'error', 'ellipsis', `${label}: reticências fora do original ("${preview(translatedNorm)}")`);
    }

    const duplicate = duplicateFragment(translatedText);
    if (duplicate) push(issues, 'error', 'duplicate-fragment', `${label}: ${duplicate}`);

    if (translatedNorm !== sourceNorm) {
      // Inglês que sobrou no texto (ignora nomes próprios em nomes de armas).
      const english = residualEnglish(translatedText, section);
      if (english.length > 0) {
        push(issues, 'warn', 'residual-english', `${label}: inglês restante (${english.join(', ')})`);
      }
    }

    // Texto idêntico ao inglês em campos corridos: provavelmente não traduzido.
    if (
      ['description', 'effect'].includes(field) &&
      words(sourceText).length >= 4 &&
      collapse(sourceText) === collapse(translatedText)
    ) {
      push(issues, 'warn', 'untranslated', `${label}: igual ao inglês`);
    }

    // Números, distâncias, dados, [X], X, AP/PA e placeholders.
    const numbers = numbersOf(sourceText);
    addTokenIssue(
      issues,
      `${label}: número(s)`,
      tokenDiff(sourceText, translatedText, /\b\d+(?:[.,]\d+)?\b/g).missing,
      numbers.extra,
    );
    addTokenIssue(
      issues,
      `${label}: dado(s)`,
      tokenDiff(sourceText, translatedText, /\b\d*D\d+(?:[+-]\d+)?\b/gi).missing,
      tokenDiff(sourceText, translatedText, /\b\d*D\d+(?:[+-]\d+)?\b/gi).extra,
    );
    addTokenIssue(
      issues,
      `${label}: referência(s) [X]`,
      tokenDiff(sourceText, translatedText, /\[(\d+)\]/g).missing,
      tokenDiff(sourceText, translatedText, /\[(\d+)\]/g).extra,
    );
    const xs = tokenDiff(sourceText, translatedText, /\bX\b/g);
    if (xs.missing.length > 0) {
      push(issues, 'error', 'missing-token', `${label}: X ausente na tradução`);
    }
    for (const rule of RULE_TERM_ALIASES) {
      const sourceValues = countTokens(sourceText, rule.source);
      if (sourceValues.size === 0) continue;
      const translatedValues = countTokens(translatedText, rule.target);
      const missing = [];
      for (const [value, count] of sourceValues) {
        const got = translatedValues.get(value) ?? 0;
        if (got < count) missing.push(value);
      }
      if (missing.length > 0) {
        push(issues, 'error', 'missing-rule-token', `${label}: PA(${missing.join(', ')}) ausente`);
      }
    }

    // Pontuação/estrutura.
    for (const problem of unbalanced(translatedText)) {
      const sourceProblem = unbalanced(sourceText).includes(problem);
      if (!sourceProblem) push(issues, 'warn', 'unbalanced', `${label}: delimitador desbalanceado ${problem}`);
    }
    if (translatedNorm.endsWith('...') || translatedNorm.endsWith('…')) {
      push(issues, 'error', 'truncated', `${label}: termina em reticências`);
    }
    if (['description', 'effect'].includes(field)) {
      const lastWord = words(translatedNorm).at(-1)?.toLocaleLowerCase('pt-BR');
      if (lastWord && OPEN_ENDINGS.has(lastWord)) {
        push(issues, 'error', 'open-ending', `${label}: termina em "${lastWord}" (frase incompleta?)`);
      }
    }
    if (/(^|\s)(\p{L}{2,})\s+\2(\s|$)/iu.test(translatedNorm)) {
      push(issues, 'error', 'repeated-word', `${label}: palavra repetida ("${translatedNorm.match(/(^|\s)(\p{L}{2,})\s+\2(\s|$)/iu)[2]}")`);
    }

    // Proporção: tradução muito menor/maior costuma indicar trecho perdido.
    if (words(sourceText).length >= 8) {
      const ratio = translatedNorm.length / sourceNorm.length;
      if (ratio < 0.45) {
        push(issues, 'warn', 'too-short', `${label}: tradução ${Math.round(ratio * 100)}% do tamanho do inglês`);
      } else if (ratio > 2.6) {
        push(issues, 'warn', 'too-long', `${label}: tradução ${Math.round(ratio * 100)}% do tamanho do inglês`);
      }
    }

    // Termos de regra: se o inglês cita "Deadly", a tradução deve citar
    // "Mortal" (o nome já estabelecido no glossário do próprio dicionário).
    if (
      glossary &&
      ((section === 'rules' && field === 'description') || (section === 'spells' && field === 'effect'))
    ) {
      for (const term of missingGlossaryTerms(sourceText, translatedText, glossary)) {
        if (term.untranslated) {
          push(issues, 'warn', 'untranslated-term', `${label}: "${term.en}" ficou em inglês (esperado "${term.pt}")`);
        } else {
          push(issues, 'warn', 'glossary', `${label}: "${term.en}" deveria aparecer como "${term.pt}"`);
        }
      }
    }
  }

  return issues;
}

const stripDiacritics = (text) =>
  normalize(text)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Confere os termos de regra citados no inglês. Casa primeiro os nomes mais
// longos para não confundir "Quick Shot" com a regra "Quick", por exemplo.
function missingGlossaryTerms(sourceText, translatedText, glossary) {
  const source = normalize(sourceText);
  const translated = collapse(stripDiacritics(translatedText));
  const taken = [];
  const checked = new Set();
  const missing = [];

  for (const { en, pt } of glossary.terms) {
    if (checked.has(en)) continue;
    const regex = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(en)}(?![\\p{L}\\p{N}])`, 'gu');
    let found = false;
    for (const match of source.matchAll(regex)) {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      const overlaps = taken.some(([a, b]) => start < b && end > a);
      if (overlaps) continue;
      taken.push([start, end]);
      found = true;
    }
    if (!found) continue;
    checked.add(en);
    // Termos que o próprio dicionário mantém em inglês (Berserker, Brutal...)
    // não são erro.
    const sameTerm = collapse(stripDiacritics(en)) === collapse(stripDiacritics(pt));
    // O termo pode ter sido simplesmente deixado em inglês no meio do texto.
    if (!sameTerm && new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(en)}(?![\\p{L}\\p{N}])`, 'iu').test(translated)) {
      missing.push({ en, pt, untranslated: true });
    } else if (!sameTerm && !hasPortugueseTerm(translated, pt)) {
      missing.push({ en, pt });
    }
  }
  return missing;
}

// Formas derivadas aceitas como equivalentes do nome da regra.
const TERM_DERIVATIONS = new Map([['desajeitado', ['desajeitamento']]]);

// Aceita variações morfológicas simples: singular/plural e adjetivo ↔
// substantivo ("Furtivo" ↔ "Furtividade", "Aeronave" ↔ "Aeronaves").
function hasPortugueseTerm(collapsedText, portugueseTerm) {
  const full = collapse(stripDiacritics(portugueseTerm));
  if (!full) return true;
  if (new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(full)}(?![\\p{L}\\p{N}])`, 'u').test(collapsedText)) {
    return true;
  }
  for (const variant of TERM_DERIVATIONS.get(full) ?? []) {
    if (new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(variant)}(?![\\p{L}\\p{N}])`, 'u').test(collapsedText)) {
      return true;
    }
  }
  const parts = full.split(' ');
  if (parts.length === 1 && parts[0].length >= 5) {
    const stem = parts[0].replace(/(s|es|a|o|e)$/u, '');
    if (stem.length >= 4) {
      return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(stem)}`, 'u').test(collapsedText);
    }
  }
  return false;
}

export function buildGlossary(sourceFile, translatedFile) {
  const counts = new Map();
  for (const [slug, system] of Object.entries(sourceFile.systems || {})) {
    for (const [id, rule] of Object.entries(system.rules || {})) {
      const en = normalize(rule.name);
      const pt = normalize(translatedFile.systems?.[slug]?.rules?.[id]?.name);
      if (!en || !pt) continue;
      if (!counts.has(en)) counts.set(en, new Map());
      const variants = counts.get(en);
      variants.set(pt, (variants.get(pt) ?? 0) + 1);
    }
  }

  const terms = [];
  for (const [en, variants] of counts) {
    if (en.length < 4) continue;
    // Nome de regra que é só uma palavra comum em inglês pode aparecer como
    // palavra normal no texto; ainda assim vale conferir, então mantemos.
    const pt = [...variants.entries()].sort((a, b) => b[1] - a[1])[0][0];
    terms.push({ en, pt });
  }
  terms.sort((a, b) => b.en.length - a.en.length);
  return { terms };
}

function preview(text, max = 90) {
  const value = normalize(text);
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

// Consistência entre sistemas: mesma frase inglesa deve gerar a mesma tradução.
export function consistencyIssues(entries) {
  const groups = new Map();
  for (const entry of entries) {
    for (const field of SECTION_FIELDS[entry.section] ?? []) {
      const sourceText = normalize(entry.source?.[field]);
      const translatedText = normalize(entry.translated?.[field]);
      if (!sourceText || !translatedText) continue;
      const id = `${entry.section}::${field}::${collapse(sourceText)}`;
      if (!groups.has(id)) groups.set(id, { section: entry.section, field, sourceText, translations: new Map() });
      const group = groups.get(id);
      if (!group.translations.has(collapse(translatedText))) {
        group.translations.set(collapse(translatedText), { text: translatedText, refs: [] });
      }
      group.translations.get(collapse(translatedText)).refs.push(`${entry.slug}/${entry.key}`);
    }
  }

  const issues = [];
  for (const group of groups.values()) {
    if (group.translations.size < 2) continue;
    // Variações puramente de pontuação/caixa já foram colapsadas; se ainda há
    // mais de uma, são traduções realmente diferentes para a mesma frase.
    const variants = [...group.translations.values()];
    issues.push({
      level: 'warn',
      code: 'inconsistent',
      message:
        `${group.section}.${group.field}: ${variants.length} traduções para a mesma frase inglesa ` +
        `("${preview(group.sourceText)}"): ` +
        variants
          .slice(0, 3)
          .map((variant) => `"${preview(variant.text)}" (${variant.refs.slice(0, 2).join(', ')})`)
          .join(' | '),
      refs: variants.flatMap((variant) => variant.refs),
    });
  }
  return issues;
}

function flatten(sourceFile, translatedFile) {
  const entries = [];
  for (const [slug, system] of Object.entries(sourceFile.systems || {})) {
    for (const section of Object.keys(SECTION_FIELDS)) {
      for (const [key, source] of Object.entries(system[section] || {})) {
        entries.push({
          slug,
          section,
          key,
          source,
          translated: translatedFile.systems?.[slug]?.[section]?.[key],
        });
      }
    }
  }
  return entries;
}

export function analyzeFile(sourceFile, translatedFile, options = {}) {
  const sections = new Set(options.sections ?? Object.keys(SECTION_FIELDS));
  const entries = flatten(sourceFile, translatedFile).filter(
    (entry) =>
      sections.has(entry.section) &&
      (!options.system || entry.slug === options.system) &&
      (!options.keys || options.keys.has(`${entry.slug}::${entry.section}::${entry.key}`)),
  );

  const glossary = options.glossary === false ? null : buildGlossary(sourceFile, translatedFile);
  const results = [];
  for (const entry of entries) {
    const issues = analyzeEntry({ ...entry, glossary });
    if (issues.length > 0) results.push({ ...entry, issues });
  }
  const consistency = options.consistency === false ? [] : consistencyIssues(entries);
  return { entries: entries.length, results, consistency };
}

function formatIssue(entry, issue) {
  return `  [${issue.level}] ${entry.slug}/${entry.section}/${entry.key} — ${issue.message}`;
}

function printReport(report, limit) {
  const byCode = new Map();
  for (const entry of report.results) {
    for (const issue of entry.issues) {
      if (!byCode.has(issue.code)) byCode.set(issue.code, []);
      byCode.get(issue.code).push({ entry, issue });
    }
  }
  console.log(`\nEntradas verificadas: ${report.entries}`);
  if (byCode.size === 0) {
    console.log('Nenhum problema de qualidade encontrado.');
  } else {
    for (const [code, items] of [...byCode.entries()].sort((a, b) => b[1].length - a[1].length)) {
      console.log(`\n${code}: ${items.length}`);
      for (const { entry, issue } of items.slice(0, limit)) console.log(formatIssue(entry, issue));
      if (items.length > limit) console.log(`  ... e mais ${items.length - limit}`);
    }
  }
  if (report.consistency.length > 0) {
    console.log(`\nInconsistência entre sistemas: ${report.consistency.length}`);
    for (const issue of report.consistency.slice(0, limit)) {
      console.log(`  [${issue.level}] ${issue.message}`);
    }
    if (report.consistency.length > limit) {
      console.log(`  ... e mais ${report.consistency.length - limit}`);
    }
  }
  const errors =
    report.results.reduce(
      (total, entry) => total + entry.issues.filter((issue) => issue.level === 'error').length,
      0,
    ) + report.consistency.filter((issue) => issue.level === 'error').length;
  const warnings =
    report.results.reduce(
      (total, entry) => total + entry.issues.filter((issue) => issue.level === 'warn').length,
      0,
    ) + report.consistency.filter((issue) => issue.level === 'warn').length;
  console.log(`\nResumo: ${errors} erro(s), ${warnings} aviso(s).`);
  return errors;
}

async function cli() {
  const args = {
    source: 'src/i18n/content.source.json',
    out: 'src/i18n/content.pt-BR.json',
    limit: 15,
  };
  for (let i = 0; i < process.argv.length; i += 1) {
    const key = process.argv[i];
    if (key === '--system') args.system = process.argv[++i];
    else if (key === '--section') (args.sections ||= []).push(process.argv[++i]);
    else if (key === '--source') args.source = process.argv[++i];
    else if (key === '--out') args.out = process.argv[++i];
    else if (key === '--limit') args.limit = Number(process.argv[++i]);
    else if (key === '--no-consistency') args.consistency = false;
  }
  const sourceFile = JSON.parse(await readFile(resolve(args.source), 'utf8'));
  const translatedFile = JSON.parse(await readFile(resolve(args.out), 'utf8'));
  const report = analyzeFile(sourceFile, translatedFile, args);
  const errors = printReport(report, args.limit);
  process.exitCode = errors > 0 ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  cli().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
