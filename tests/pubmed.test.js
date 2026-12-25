import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PubMedError,
  fallbackTermsQuery,
  finalizeQuery,
  parsePubmedXml,
  searchPubMed,
  selectSources,
  textOf,
} from '../server/pubmed.js';
import { SAMPLE_XML, makeSource } from './fixtures.js';

const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const xmlResponse = (body, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/xml' } });

function stubFetch(t, handler) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    const href = typeof url === 'string' ? url : url.url;
    calls.push({ url: href, options });
    return handler(href, calls.length);
  };
  t.after(() => {
    globalThis.fetch = original;
  });
  return calls;
}

test('textOf recursively concatenates text nodes and ignores attributes', () => {
  assert.equal(textOf('plain'), 'plain');
  assert.equal(textOf(42), '42');
  assert.equal(textOf({ '#text': 'a', '@_Label': 'ignored', b: [{ '#text': 'c' }, 'd'] }), 'acd');
  assert.equal(textOf(null), '');
});

test('parsePubmedXml extracts a complete record with entities, markup, authors and dates', () => {
  const records = parsePubmedXml(SAMPLE_XML);
  assert.equal(records.length, 5);
  const first = records[0];

  assert.equal(first.pmid, '39000001');
  assert.equal(first.title, 'Exercise and blood pressure: a meta-analysis of \u201cadults\u201d with hypertension.');
  assert.deepEqual(first.authors, ['Anna Müller', 'John Paul Smith', 'Min Lee', 'Luis Garcia', 'Exercise Consortium']);
  assert.equal(first.authorLine, 'Müller A, Smith JP, Lee M, et al.');
  assert.equal(first.journal, 'The Journal of Clinical Testing');
  assert.equal(first.journalAbbrev, 'J Clin Test');
  assert.equal(first.year, '2024');
  assert.equal(first.month, 'Jul');
  assert.equal(first.day, '15');
  assert.equal(first.publishedAt, 'Jul 15 2024');
  assert.equal(first.volume, '42');
  assert.equal(first.issue, '3');
  assert.equal(first.doi, '10.1000/test.1');
  assert.equal(first.pmcid, 'PMC1234567');
  assert.deepEqual(first.pubTypes, ['Meta-Analysis', 'Review']);
  assert.deepEqual(first.meshTerms, ['Hypertension']);
  assert.equal(first.studyDesign, 'Meta-analysis');
  assert.equal(first.isRetracted, false);
  assert.equal(first.isExcluded, false);
  assert.equal(first.url, 'https://pubmed.ncbi.nlm.nih.gov/39000001/');

  assert.equal(first.abstractSections.length, 2);
  assert.equal(first.abstractSections[0].label, 'BACKGROUND');
  assert.equal(
    first.abstract,
    'BACKGROUND: Hypertension affects adults worldwide.\n\nRESULTS: In 12 randomized trials (n=1,240), aerobic exercise lowered systolic blood pressure by 4.80 mmHg compared with control.',
  );
});

test('parsePubmedXml flags retracted, editorial and commented records', () => {
  const [, retractedByComment, editorial, comment, retractedPublication] = parsePubmedXml(SAMPLE_XML);

  assert.equal(retractedByComment.title, 'Effects of \u015eomething on blood pressure.');
  assert.equal(retractedByComment.year, '2023');
  assert.equal(retractedByComment.publishedAt, '2023');
  assert.equal(retractedByComment.studyDesign, 'Randomized controlled trial');
  assert.equal(retractedByComment.isRetracted, true);
  assert.equal(retractedByComment.isExcluded, true);

  assert.equal(editorial.studyDesign, 'Journal article');
  assert.equal(editorial.isRetracted, false);
  assert.equal(editorial.isExcluded, true);
  assert.equal(editorial.publishedAt, 'Feb 2024');
  assert.equal(editorial.abstract, '');
  assert.deepEqual(editorial.abstractSections, []);

  assert.equal(comment.isExcluded, true);
  assert.equal(comment.abstract, 'Short abstract.');
  assert.equal(comment.publishedAt, '2022');

  assert.equal(retractedPublication.isRetracted, true);
  assert.equal(retractedPublication.isExcluded, true);
  assert.equal(retractedPublication.pages, 'S0001');
});

test('parsePubmedXml tolerates labels already present in abstract text and handles empty input', () => {
  const xml = `<PubmedArticleSet><PubmedArticle><MedlineCitation><PMID>1</PMID><Article>
    <ArticleTitle>Label test</ArticleTitle>
    <Abstract><AbstractText Label="Methods">Methods: We enrolled 50 adults.</AbstractText></Abstract>
    <PublicationTypeList><PublicationType>Systematic Review</PublicationType></PublicationTypeList>
    <AuthorList><Author><LastName>Solo</LastName><Initials>Z</Initials></Author></AuthorList>
  </Article></MedlineCitation></PubmedArticle></PubmedArticleSet>`;
  const [record] = parsePubmedXml(xml);
  assert.equal(record.abstract, 'Methods: We enrolled 50 adults.');
  assert.equal(record.authorLine, 'Solo Z');
  assert.equal(record.studyDesign, 'Systematic review');
  assert.equal(record.journal, 'PubMed journal');
  assert.equal(record.journalAbbrev, '');
  assert.equal(record.publishedAt, '');
  assert.equal(record.doi, '');
  assert.equal(record.pmcid, '');

  assert.deepEqual(parsePubmedXml(''), []);
  assert.deepEqual(parsePubmedXml('   '), []);
  assert.deepEqual(parsePubmedXml(null), []);
  assert.deepEqual(parsePubmedXml('<PubmedArticleSet/>'), []);
});

test('parsePubmedXml supports a single AbstractText and single author element', () => {
  const xml = `<PubmedArticleSet><PubmedArticle><MedlineCitation><PMID>2</PMID><Article>
    <ArticleTitle>Single nodes</ArticleTitle>
    <Abstract><AbstractText>Just one abstract paragraph with enough detail to be useful.</AbstractText></Abstract>
    <AuthorList><Author><LastName>One</LastName><ForeName>Only</ForeName></Author></AuthorList>
    <PublicationTypeList><PublicationType>Review</PublicationType></PublicationTypeList>
  </Article></MedlineCitation></PubmedArticle></PubmedArticleSet>`;
  const [record] = parsePubmedXml(xml);
  assert.equal(record.abstract, 'Just one abstract paragraph with enough detail to be useful.');
  assert.equal(record.abstractSections.length, 1);
  assert.deepEqual(record.authors, ['Only One']);
  assert.equal(record.authorLine, 'One O.');
  assert.equal(record.studyDesign, 'Review');
});

test('selectSources filters excluded, duplicate and short records and assigns IDs', () => {
  const records = parsePubmedXml(SAMPLE_XML);
  const selected = selectSources(records, 10);
  assert.equal(selected.length, 1);
  assert.equal(selected[0].id, 1);
  assert.equal(selected[0].pmid, '39000001');
  assert.equal('isRetracted' in selected[0], false);
  assert.equal('isExcluded' in selected[0], false);
  assert.equal('abstractSections' in selected[0], false);
  assert.equal('meshTerms' in selected[0], false);

  const extraA = makeSource({ id: 0, pmid: '50000001', abstract: 'A'.repeat(120) });
  const extraB = makeSource({ id: 0, pmid: '50000002', abstract: 'B'.repeat(120) });
  const duplicated = selectSources([records[0], records[0], extraA, extraA, extraB], 10);
  assert.deepEqual(
    duplicated.map((source) => [source.id, source.pmid]),
    [
      [1, '39000001'],
      [2, '50000001'],
      [3, '50000002'],
    ],
  );
  assert.deepEqual(
    selectSources([records[0], extraA, extraB], 2).map((source) => source.id),
    [1, 2],
  );
  assert.deepEqual(selectSources([null, undefined, { pmid: '1' }]), []);
});

test('finalizeQuery wraps the query with evidence-quality and safety filters', () => {
  const raw = ' Query: ("exercise"[Title/Abstract])\nAND ("blood pressure"[Title/Abstract]) ';
  const query = finalizeQuery(raw);
  assert.ok(query.startsWith('(("exercise"[Title/Abstract]) AND ("blood pressure"[Title/Abstract])) AND hasabstract[text]'));
  assert.ok(query.includes('"journal article"[pt]'));
  assert.ok(query.includes('NOT ("retracted publication"[pt]'));
  assert.ok(query.includes('"retraction of publication"[pt]'));
  assert.ok(query.includes('"published erratum"[pt]'));
  assert.ok(query.includes('"expression of concern"[pt]'));
  assert.equal(query.includes('\n'), false);
  assert.ok(finalizeQuery(null).startsWith('() AND hasabstract[text]'));
  assert.ok(finalizeQuery('```\nexercise\n```').startsWith('(exercise) AND'));
});

test('fallbackTermsQuery builds deduplicated phrase queries and drops unsafe terms', () => {
  const query = fallbackTermsQuery([
    'Exercise',
    'exercise',
    'blood pressure',
    'x',
    '',
    'heart [disease]',
    'β-blocker',
    'a'.repeat(61),
    'sixth',
  ]);
  assert.equal(
    query,
    '"Exercise"[Title/Abstract] AND "blood pressure"[Title/Abstract] AND "heart disease"[Title/Abstract] AND "β-blocker"[Title/Abstract]',
  );
  assert.equal(fallbackTermsQuery([]), '');
  assert.equal(fallbackTermsQuery(null), '');
  assert.equal(fallbackTermsQuery(['x', ' ', '""[]']), '');
});

test('searchPubMed runs esearch then efetch and returns selected sources', async (t) => {
  const calls = stubFetch(t, (url) =>
    url.includes('esearch.fcgi')
      ? jsonResponse({ esearchresult: { count: '5', idlist: ['39000001', '39000002'] } })
      : xmlResponse(SAMPLE_XML),
  );

  const result = await searchPubMed('("exercise"[Title/Abstract]) AND ("blood pressure"[Title/Abstract])', { limit: 10 });
  assert.equal(calls.length, 2);
  const search = new URL(calls[0].url);
  assert.equal(search.pathname.endsWith('/esearch.fcgi'), true);
  assert.equal(search.searchParams.get('db'), 'pubmed');
  assert.equal(search.searchParams.get('tool'), 'medicit');
  assert.equal(search.searchParams.get('retmax'), '16');
  assert.equal(search.searchParams.get('retmode'), 'json');
  assert.equal(search.searchParams.get('sort'), 'relevance');
  assert.ok(search.searchParams.get('term').includes('hasabstract[text]'));

  const fetchUrl = new URL(calls[1].url);
  assert.equal(fetchUrl.pathname.endsWith('/efetch.fcgi'), true);
  assert.equal(fetchUrl.searchParams.get('id'), '39000001,39000002');
  assert.equal(fetchUrl.searchParams.get('retmode'), 'xml');
  assert.equal(fetchUrl.searchParams.get('rettype'), 'abstract');

  assert.equal(result.totalResults, 5);
  assert.equal(result.retrieved, 1);
  assert.equal(result.sources[0].pmid, '39000001');
  assert.equal(result.sources[0].id, 1);
});

test('searchPubMed returns no sources without calling efetch when nothing matched', async (t) => {
  const calls = stubFetch(t, () => jsonResponse({ esearchresult: { count: '0', idlist: [] } }));
  const result = await searchPubMed('"zzzz"[Title/Abstract]');
  assert.equal(calls.length, 1);
  assert.deepEqual(result.sources, []);
  assert.equal(result.totalResults, 0);
  assert.equal(result.retrieved, 0);
});

test('searchPubMed maps PubMed failures to typed errors', async (t) => {
  let mode = 'query-error';
  stubFetch(t, () => {
    if (mode === 'query-error') return jsonResponse({ esearchresult: { ERROR: 'Invalid query' } });
    if (mode === 'bad-json') return new Response('<html>oops</html>', { status: 200 });
    if (mode === 'http-error') return new Response('upstream down', { status: 500 });
    if (mode === 'network') throw new TypeError('fetch failed');
    return xmlResponse(SAMPLE_XML);
  });

  await assert.rejects(searchPubMed('bad'), (error) => error instanceof PubMedError && error.code === 'PUBMED_QUERY_ERROR');

  mode = 'bad-json';
  await assert.rejects(searchPubMed('bad'), (error) => error instanceof PubMedError && error.code === 'PUBMED_BAD_SEARCH');

  mode = 'http-error';
  await assert.rejects(searchPubMed('bad'), (error) => error instanceof PubMedError && error.code === 'PUBMED_HTTP' && error.status === 500);

  mode = 'network';
  await assert.rejects(searchPubMed('bad'), (error) => error instanceof PubMedError && error.code === 'PUBMED_NETWORK');

  mode = 'bad-search-shape';
  stubFetch(t, () => jsonResponse({ unexpected: true }));
  await assert.rejects(searchPubMed('bad'), (error) => error instanceof PubMedError && error.code === 'PUBMED_BAD_SEARCH');
});

test('searchPubMed reports an aborted request as ABORTED', async () => {
  const original = globalThis.fetch;
  const controller = new AbortController();
  controller.abort();
  globalThis.fetch = async () => {
    throw new DOMException('Aborted', 'AbortError');
  };
  try {
    await assert.rejects(
      searchPubMed('exercise', { signal: controller.signal }),
      (error) => error instanceof PubMedError && error.code === 'ABORTED',
    );
  } finally {
    globalThis.fetch = original;
  }
});
