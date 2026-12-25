// Shared fixtures for backend unit tests.

export function makeSource(overrides = {}) {
  const id = overrides.id ?? 1;
  return {
    id,
    pmid: overrides.pmid ?? `1000000${id}`,
    title: overrides.title ?? `Test article ${id}`,
    abstract:
      overrides.abstract ??
      'This randomised trial enrolled 200 adults with hypertension and found that exercise lowered systolic blood pressure by 5 mmHg compared with usual care.',
    authors: ['Doe J'],
    authorLine: 'Doe J',
    journal: 'Journal of Test Medicine',
    journalAbbrev: 'J Test Med',
    year: '2024',
    month: 'Jan',
    day: '1',
    publishedAt: 'Jan 1 2024',
    volume: '10',
    issue: '2',
    pages: '100-110',
    doi: `10.1000/test.${id}`,
    pmcid: '',
    pubTypes: ['Journal Article'],
    meshTerms: [],
    studyDesign: overrides.studyDesign ?? 'Randomized controlled trial',
    url: `https://pubmed.ncbi.nlm.nih.gov/${overrides.pmid ?? `1000000${id}`}/`,
    ...overrides,
    id,
  };
}

const ABSTRACT_LONG =
  'Hypertension is common in adults. In this randomised trial of 240 adults, a twelve-week aerobic exercise programme lowered systolic blood pressure by 4.8 mmHg compared with usual care, with no serious adverse events reported.';

/** PubMed efetch XML covering a meta-analysis, a retracted trial, an editorial and a short record. */
export const SAMPLE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PubmedArticleSet>
  <PubmedArticle>
    <MedlineCitation Status="MEDLINE" Owner="NLM">
      <PMID Version="1">39000001</PMID>
      <Article PubModel="Print">
        <Journal>
          <ISOAbbreviation>J Clin Test</ISOAbbreviation>
          <Title>The Journal of Clinical Testing</Title>
          <JournalIssue CitedMedium="Internet">
            <Volume>42</Volume>
            <Issue>3</Issue>
            <PubDate><Year>2024</Year><Month>Jul</Month><Day>15</Day></PubDate>
          </JournalIssue>
        </Journal>
        <ArticleTitle>Exercise and blood pressure: a &lt;i&gt;meta-analysis&lt;/i&gt; of &#x201c;adults&#x201d; with hypertension.</ArticleTitle>
        <Abstract>
          <AbstractText Label="BACKGROUND">Hypertension affects adults worldwide.</AbstractText>
          <AbstractText Label="RESULTS">In 12 randomized trials (n=1,240), aerobic exercise lowered systolic blood pressure by 4.80 mmHg compared with control.</AbstractText>
        </Abstract>
        <AuthorList CompleteYN="Y">
          <Author ValidYN="Y"><LastName>M&#xFC;ller</LastName><ForeName>Anna</ForeName><Initials>A</Initials></Author>
          <Author ValidYN="Y"><LastName>Smith</LastName><ForeName>John Paul</ForeName><Initials>JP</Initials></Author>
          <Author ValidYN="Y"><LastName>Lee</LastName><ForeName>Min</ForeName><Initials>M</Initials></Author>
          <Author ValidYN="Y"><LastName>Garcia</LastName><ForeName>Luis</ForeName><Initials>L</Initials></Author>
          <Author ValidYN="Y"><CollectiveName>Exercise Consortium</CollectiveName></Author>
        </AuthorList>
        <PublicationTypeList>
          <PublicationType UI="D016428">Meta-Analysis</PublicationType>
          <PublicationType UI="D016454">Review</PublicationType>
        </PublicationTypeList>
      </Article>
      <MeshHeadingList>
        <MeshHeading><DescriptorName UI="D006973">Hypertension</DescriptorName></MeshHeading>
      </MeshHeadingList>
    </MedlineCitation>
    <PubmedData>
      <ArticleIdList>
        <ArticleId IdType="pubmed">39000001</ArticleId>
        <ArticleId IdType="doi">10.1000/test.1</ArticleId>
        <ArticleId IdType="pmc">PMC1234567</ArticleId>
      </ArticleIdList>
    </PubmedData>
  </PubmedArticle>
  <PubmedArticle>
    <MedlineCitation Status="MEDLINE" Owner="NLM">
      <PMID Version="1">39000002</PMID>
      <Article PubModel="Electronic">
        <Journal>
          <ISOAbbreviation>J Retracted Test</ISOAbbreviation>
          <Title>Journal of Retracted Testing</Title>
          <JournalIssue CitedMedium="Internet">
            <Volume>7</Volume>
            <PubDate><MedlineDate>2023 Nov-Dec</MedlineDate></PubDate>
          </JournalIssue>
        </Journal>
        <ArticleTitle>Effects of &#x15e;omething on blood pressure.</ArticleTitle>
        <Abstract>
          <AbstractText>${ABSTRACT_LONG}</AbstractText>
        </Abstract>
        <AuthorList CompleteYN="Y">
          <Author ValidYN="Y"><LastName>Retracted</LastName><ForeName>Rita</ForeName><Initials>R</Initials></Author>
        </AuthorList>
        <PublicationTypeList>
          <PublicationType UI="D016449">Randomized Controlled Trial</PublicationType>
          <PublicationType UI="D016440">Journal Article</PublicationType>
        </PublicationTypeList>
      </Article>
      <CommentsCorrectionsList>
        <CommentsCorrections RefType="RetractionIn">
          <RefSource>J Retracted Test. 2024 Jan 1;7:e1.</RefSource>
          <PMID Version="1">39000099</PMID>
        </CommentsCorrections>
      </CommentsCorrectionsList>
    </MedlineCitation>
    <PubmedData>
      <ArticleIdList>
        <ArticleId IdType="pubmed">39000002</ArticleId>
      </ArticleIdList>
    </PubmedData>
  </PubmedArticle>
  <PubmedArticle>
    <MedlineCitation Status="MEDLINE" Owner="NLM">
      <PMID Version="1">39000003</PMID>
      <Article PubModel="Print">
        <Journal>
          <ISOAbbreviation>J Editorial</ISOAbbreviation>
          <Title>Journal of Editorial Testing</Title>
          <JournalIssue CitedMedium="Internet">
            <Volume>1</Volume>
            <PubDate><Year>2024</Year><Month>Feb</Month></PubDate>
          </JournalIssue>
        </Journal>
        <ArticleTitle>Exercise for everyone: an editorial.</ArticleTitle>
        <AuthorList CompleteYN="Y">
          <Author ValidYN="Y"><LastName>Editor</LastName><ForeName>Ed</ForeName><Initials>E</Initials></Author>
        </AuthorList>
        <PublicationTypeList>
          <PublicationType UI="D016469">Editorial</PublicationType>
        </PublicationTypeList>
      </Article>
    </MedlineCitation>
    <PubmedData>
      <ArticleIdList>
        <ArticleId IdType="pubmed">39000003</ArticleId>
      </ArticleIdList>
    </PubmedData>
  </PubmedArticle>
  <PubmedArticle>
    <MedlineCitation Status="MEDLINE" Owner="NLM">
      <PMID Version="1">39000004</PMID>
      <Article PubModel="Print">
        <Journal>
          <ISOAbbreviation>J Brief</ISOAbbreviation>
          <Title>Journal of Brief Records</Title>
          <JournalIssue CitedMedium="Internet">
            <Volume>2</Volume>
            <PubDate><Year>2022</Year></PubDate>
          </JournalIssue>
        </Journal>
        <ArticleTitle>Exercise and blood pressure: a comment.</ArticleTitle>
        <Abstract>
          <AbstractText>Short abstract.</AbstractText>
        </Abstract>
        <AuthorList CompleteYN="Y">
          <Author ValidYN="Y"><LastName>Comment</LastName><ForeName>Carl</ForeName><Initials>C</Initials></Author>
        </AuthorList>
        <PublicationTypeList>
          <PublicationType UI="D016440">Journal Article</PublicationType>
          <PublicationType UI="D016442">Comment</PublicationType>
        </PublicationTypeList>
      </Article>
    </MedlineCitation>
  </PubmedArticle>
  <PubmedArticle>
    <MedlineCitation Status="MEDLINE" Owner="NLM">
      <PMID Version="1">39000005</PMID>
      <Article PubModel="Electronic">
        <Journal>
          <ISOAbbreviation>J Stroke Test</ISOAbbreviation>
          <Title>Journal of Stroke Testing</Title>
          <JournalIssue CitedMedium="Internet">
            <Volume>12</Volume>
            <Issue>4</Issue>
            <PubDate><Year>2021</Year><Month>Oct</Month></PubDate>
          </JournalIssue>
        </Journal>
        <ArticleTitle>Retracted publication: exercise and blood pressure.</ArticleTitle>
        <Abstract>
          <AbstractText>${ABSTRACT_LONG}</AbstractText>
        </Abstract>
        <PublicationTypeList>
          <PublicationType UI="D016441">Retracted Publication</PublicationType>
        </PublicationTypeList>
        <ELocationID EIdType="pii">S0001</ELocationID>
      </Article>
    </MedlineCitation>
  </PubmedArticle>
</PubmedArticleSet>`;

/** Wrap single articles from SAMPLE_XML so efetch stubs can honour the requested IDs. */
const singleArticleXml = (blocks) =>
  `<?xml version="1.0" encoding="UTF-8"?><PubmedArticleSet>${blocks.join('')}</PubmedArticleSet>`;
const articleBlocks = SAMPLE_XML.split('<PubmedArticle>')
  .slice(1)
  .map((part) => `<PubmedArticle>${part.slice(0, part.indexOf('</PubmedArticle>'))}</PubmedArticle>`);

export const META_ANALYSIS_ONLY_XML = singleArticleXml([articleBlocks[0]]);
export const RETRACTED_ONLY_XML = singleArticleXml([articleBlocks[1]]);
