import { XMLParser } from 'fast-xml-parser';
import { createTimeoutSignal } from './http.js';

const EUTILS_BASE = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils';

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  trimValues: true,
  parseTagValue: false,
  parseAttributeValue: false,
  htmlEntities: true,
});

export class PubMedError extends Error {
  constructor(message, { status = 0, code = 'PUBMED_ERROR' } = {}) {
    super(message);
    this.name = 'PubMedError';
    this.status = status;
    this.code = code;
  }
}

const asArray = (value) => {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
};

/** Recursively concatenate every text node below an XML node. */
export function textOf(node) {
  if (node === undefined || node === null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object') {
    let out = '';
    for (const [key, value] of Object.entries(node)) {
      if (key === '#text') out += String(value);
      else if (!key.startsWith('@_')) out += textOf(value);
    }
    return out;
  }
  return '';
}

const INLINE_MARKUP = /<\/?(?:i|b|em|strong|sup|sub|u|p|br|span|sc|small|mml:[a-z]+)\b[^>]*>/gi;

/** Collapse whitespace and drop simple inline markup (PubMed titles often include <i> etc.). */
const clean = (value) => String(value ?? '').replace(INLINE_MARKUP, '').replace(/\s+/g, ' ').trim();

/** Publication types that are notices/opinion rather than primary research or reviews. */
const EXCLUDED_PUB_TYPES = new Set([
  'retracted publication',
  'retraction of publication',
  'published erratum',
  'expression of concern',
  'comment',
  'editorial',
  'letter',
  'news',
  'newspaper article',
  'biography',
  'interview',
  'video-audio media',
  'congress',
  'meeting summary',
  'autobiography',
  'historical article',
  'personal narrative',
]);

const RETRACTION_REF_TYPES = new Set([
  'RetractionIn',
  'RetractionOf',
  'ExpressionOfConcernIn',
  'ExpressionOfConcernFor',
  'ErratumIn',
]);

function classifyStudy(pubTypes) {
  const types = pubTypes.map((t) => t.toLowerCase());
  const has = (needle) => types.some((t) => t.includes(needle));

  if (has('meta-analysis')) return 'Meta-analysis';
  if (has('systematic review')) return 'Systematic review';
  if (has('randomized controlled trial')) return 'Randomized controlled trial';
  if (has('clinical trial') || has('controlled clinical trial')) return 'Clinical trial';
  if (has('observational study')) return 'Observational study';
  if (has('review')) return 'Review';
  if (has('case reports')) return 'Case report';
  if (has('comparative study') || has('evaluation study') || has('validation study')) return 'Comparative study';
  return 'Journal article';
}

function formatAuthor(author) {
  if (!author || typeof author !== 'object') return null;
  const collective = clean(textOf(author.CollectiveName));
  if (collective) return collective;
  const last = clean(textOf(author.LastName));
  const fore = clean(textOf(author.ForeName));
  const initials = clean(textOf(author.Initials));
  const full = [fore, last].filter(Boolean).join(' ');
  return clean(full || [initials, last].filter(Boolean).join(' ')) || null;
}

function formatCitationAuthors(rawAuthors) {
  const formatted = rawAuthors.map((author) => {
    if (!author || typeof author !== 'object') return '';
    const collective = clean(textOf(author.CollectiveName));
    if (collective) return collective;
    const last = clean(textOf(author.LastName));
    const initials = clean(textOf(author.Initials));
    const fore = clean(textOf(author.ForeName));
    const initialBlock =
      initials ||
      fore
        .split(/\s+/)
        .filter(Boolean)
        .map((part) => `${part[0].toUpperCase()}.`)
        .join('');
    return clean([last, initialBlock].filter(Boolean).join(' '));
  }).filter(Boolean);

  if (formatted.length === 0) return '';
  const shown = formatted.slice(0, 3);
  return formatted.length > 3 ? `${shown.join(', ')}, et al.` : shown.join(', ');
}

function getArticleId(articleIdList, idType) {
  const ids = asArray(articleIdList?.ArticleId);
  const node = ids.find((item) => item?.['@_IdType'] === idType);
  return node ? clean(textOf(node)) : '';
}

function getDoi(article, articleIdList) {
  const fromIds = getArticleId(articleIdList, 'doi');
  if (fromIds) return fromIds;
  const locations = asArray(article.ELocationID);
  const eloc = locations.find((node) => node?.['@_EIdType'] === 'doi');
  return eloc ? clean(textOf(eloc)) : '';
}

function getPmcid(articleIdList) {
  return getArticleId(articleIdList, 'pmc');
}

function parseAbstract(article) {
  const abstractNode = article.Abstract?.AbstractText;
  if (abstractNode === undefined || abstractNode === null) return { sections: [], abstract: '' };

  const sections = asArray(abstractNode)
    .map((node) => {
      const text = clean(textOf(node));
      const label = clean(node?.['@_Label'] || node?.['@_NlmCategory'] || '');
      return { label, text };
    })
    .filter((section) => section.text);

  const abstract = sections
    .map(({ label, text }) => {
      if (!label) return text;
      const alreadyLabelled = new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[:.]?`, 'i').test(text);
      return alreadyLabelled ? text : `${label}: ${text}`;
    })
    .join('\n\n');

  return { sections, abstract };
}

function parseDate(article, citation) {
  const journalIssue = article.Journal?.JournalIssue || {};
  const pubDate = journalIssue.PubDate || {};
  let year = clean(textOf(pubDate.Year));
  const month = clean(textOf(pubDate.Month));
  const day = clean(textOf(pubDate.Day));
  const medlineDate = clean(textOf(pubDate.MedlineDate));

  if (!year && medlineDate) {
    const match = medlineDate.match(/\b(1[89]\d{2}|20\d{2})\b/);
    if (match) year = match[1];
  }
  if (!year) {
    const articleDates = asArray(article.ArticleDate);
    year = clean(textOf(articleDates[0]?.Year || ''));
  }
  if (!year) year = clean(textOf(citation.DateCompleted?.Year || citation.DateRevised?.Year || ''));
  return { year: year || '', month, day, medlineDate };
}

/** Parse an efetch PubMed XML payload into plain article records. */
export function parsePubmedXml(xml) {
  if (typeof xml !== 'string' || !xml.trim()) return [];
  let parsed;
  try {
    parsed = xmlParser.parse(xml);
  } catch {
    throw new PubMedError('PubMed returned an unreadable XML response.', { code: 'PUBMED_BAD_XML' });
  }

  const articleNodes = asArray(parsed?.PubmedArticleSet?.PubmedArticle).filter(
    (node) => node && typeof node === 'object',
  );
  return articleNodes
    .map((node) => {
    const citation = node?.MedlineCitation || {};
    const article = citation.Article || {};
    const journal = article.Journal || {};
    const journalIssue = journal.JournalIssue || {};

    const pmid = clean(textOf(citation.PMID));
    const title = clean(textOf(article.ArticleTitle)) || 'Untitled article';
    const { sections, abstract } = parseAbstract(article);
    const rawAuthors = asArray(article.AuthorList?.Author);
    const authors = rawAuthors.map(formatAuthor).filter(Boolean);
    const authorLine = formatCitationAuthors(rawAuthors);
    const pubTypes = asArray(article.PublicationTypeList?.PublicationType)
      .map((item) => clean(textOf(item)))
      .filter(Boolean);
    const meshTerms = asArray(citation.MeshHeadingList?.MeshHeading)
      .map((heading) => clean(textOf(heading?.DescriptorName)))
      .filter(Boolean);
    const { year, month, day, medlineDate } = parseDate(article, citation);

    // PubMed nests CommentsCorrectionsList under MedlineCitation; tolerate both shapes.
    const comments = [
      ...asArray(citation.CommentsCorrectionsList?.CommentsCorrections),
      ...asArray(article.CommentsCorrectionsList?.CommentsCorrections),
    ];
    const refTypes = comments.map((item) => clean(item?.['@_RefType'] || ''));
    const lowerTypes = pubTypes.map((t) => t.toLowerCase());

    const isRetracted =
      lowerTypes.includes('retracted publication') ||
      lowerTypes.includes('retraction of publication') ||
      lowerTypes.includes('expression of concern') ||
      refTypes.some((type) => RETRACTION_REF_TYPES.has(type));

    const isExcluded = isRetracted || lowerTypes.some((type) => EXCLUDED_PUB_TYPES.has(type));

    const volume = clean(textOf(journalIssue.Volume));
    // PubMed nests ArticleIdList under PubmedData; tolerate an older Article-level shape too.
    const articleIdList = node?.PubmedData?.ArticleIdList || article.ArticleIdList || {};
    const issue = clean(textOf(journalIssue.Issue));
    const pages = clean(textOf(article.Pagination?.MedlinePgn || article.Pagination?.StartPage || ''));
    const elocation = asArray(article.ELocationID)
      .map((item) => clean(textOf(item)))
      .find(Boolean) || '';

    return {
      pmid,
      title,
      abstract,
      abstractSections: sections,
      authors,
      authorLine,
      journal: clean(textOf(journal.Title)) || clean(textOf(journal.ISOAbbreviation)) || 'PubMed journal',
      journalAbbrev: clean(textOf(journal.ISOAbbreviation)) || clean(textOf(journal.Title)) || '',
      year,
      month,
      day,
      publishedAt: [month, day, year].filter(Boolean).join(' '),
      volume,
      issue,
      pages: pages || elocation,
      doi: getDoi(article, articleIdList),
      pmcid: getPmcid(articleIdList),
      pubTypes,
      meshTerms,
      studyDesign: classifyStudy(pubTypes),
      isRetracted,
      isExcluded,
      url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`,
    };
    })
    .filter((record) => record.pmid);
}

/** Remove retractions, errata, editorials, letters and records without abstracts. */
export function selectSources(records, limit = 10) {
  const seen = new Set();
  const usable = [];
  for (const record of records) {
    if (!record || !record.pmid || seen.has(record.pmid)) continue;
    seen.add(record.pmid);
    if (record.isExcluded || record.isRetracted) continue;
    if (!record.abstract || record.abstract.trim().length < 80) continue;
    usable.push(record);
  }
  return usable.slice(0, limit).map((record, index) => {
    const { isRetracted: _retracted, isExcluded: _excluded, abstractSections: _sections, meshTerms: _mesh, ...source } = record;
    return { ...source, id: index + 1 };
  });
}

/** Wrap a concept query with evidence-quality and safety filters. */
export function finalizeQuery(rawQuery) {
  const cleaned = String(rawQuery || '')
    .trim()
    .replace(/```[a-z]*|```/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^(?:pubmed\s+)?query\s*:\s*/i, '')
    .trim()
    .slice(0, 900);

  return `(${cleaned}) AND hasabstract[text] AND "journal article"[pt] NOT ("retracted publication"[pt] OR "retraction of publication"[pt] OR "published erratum"[pt] OR "expression of concern"[pt])`;
}

/** Build a simple AND-of-phrases fallback query from plain-language terms. */
export function fallbackTermsQuery(terms) {
  const safe = (Array.isArray(terms) ? terms : [])
    .map((term) => clean(term).replace(/["[\]]/g, '').replace(/[^\p{L}\p{N}\s\-']/gu, ' ').replace(/\s+/g, ' ').trim())
    .filter((term) => term.length >= 2 && term.length <= 60)
    .slice(0, 5);
  // De-duplicate case-insensitively, keeping the first spelling.
  const seen = new Set();
  const unique = [];
  for (const term of safe) {
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(term);
  }
  if (unique.length === 0) return '';
  return unique.map((term) => `"${term}"[Title/Abstract]`).join(' AND ');
}

async function eutilsFetch(endpoint, params, { signal, timeoutMs = 25000, fetchImpl = fetch } = {}) {
  const url = `${EUTILS_BASE}/${endpoint}?${params.toString()}`;
  const timeout = createTimeoutSignal(signal, timeoutMs);

  let body;
  try {
    const response = await fetchImpl(url, {
      signal: timeout.signal,
      headers: { Accept: 'application/json, application/xml;q=0.9, text/xml;q=0.8', 'User-Agent': 'MediCite/1.0 (PubMed evidence assistant)' },
    });
    body = await response.text();
    if (!response.ok) {
      throw new PubMedError(`PubMed returned an error (HTTP ${response.status}). Please try again shortly.`, {
        status: response.status,
        code: 'PUBMED_HTTP',
      });
    }
  } catch (error) {
    if (error instanceof PubMedError) throw error;
    if (signal?.aborted) {
      throw new PubMedError('Request was cancelled.', { code: 'ABORTED' });
    }
    if (timeout.timedOut || error?.name === 'TimeoutError') {
      throw new PubMedError('PubMed took too long to respond. Please try again.', { code: 'PUBMED_TIMEOUT', status: 504 });
    }
    throw new PubMedError('Could not reach PubMed. Check your network connection and try again.', { code: 'PUBMED_NETWORK', status: 502 });
  } finally {
    timeout.cleanup();
  }
  return body;
}

/** Run an esearch + efetch cycle and return the selected, normalized sources. */
export async function searchPubMed(rawQuery, {
  limit = 10,
  signal,
  fetchImpl = fetch,
  ncbiApiKey = '',
  ncbiEmail = '',
  timeoutMs = 25000,
} = {}) {
  const query = finalizeQuery(rawQuery);
  const eutilsParams = (extra = {}) => {
    const params = new URLSearchParams({ db: 'pubmed', tool: 'medicit', ...extra });
    if (ncbiEmail) params.set('email', ncbiEmail);
    if (ncbiApiKey) params.set('api_key', ncbiApiKey);
    return params;
  };
  const requestOptions = { signal, timeoutMs, fetchImpl };
  const esearchBody = await eutilsFetch(
    'esearch.fcgi',
    eutilsParams({ term: query, retmax: String(limit + 6), retmode: 'json', sort: 'relevance' }),
    requestOptions,
  );

  let esearch;
  try {
    esearch = JSON.parse(esearchBody);
  } catch {
    throw new PubMedError('PubMed returned an unexpected search response. Please try again.', { code: 'PUBMED_BAD_SEARCH' });
  }

  const result = esearch?.esearchresult;
  if (!result) {
    throw new PubMedError('PubMed returned an empty search response. Please try again.', { code: 'PUBMED_BAD_SEARCH' });
  }
  if (result.ERROR) {
    throw new PubMedError('PubMed could not interpret the search query. Please try rephrasing your question.', { code: 'PUBMED_QUERY_ERROR' });
  }

  const totalResults = Number.parseInt(result.count ?? '0', 10) || 0;
  const ids = asArray(result.idlist).map(String).filter(Boolean);
  if (ids.length === 0) {
    return { executedQuery: query, totalResults, retrieved: 0, sources: [] };
  }

  const xml = await eutilsFetch(
    'efetch.fcgi',
    eutilsParams({ id: ids.join(','), retmode: 'xml', rettype: 'abstract' }),
    requestOptions,
  );
  const records = parsePubmedXml(xml);
  const sources = selectSources(records, limit);

  return { executedQuery: query, totalResults, retrieved: sources.length, sources };
}
