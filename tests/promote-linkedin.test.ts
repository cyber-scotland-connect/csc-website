import { describe, expect, it } from 'bun:test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  resolveLinkedinOrg,
  formatLinkedinMention,
} from '../src/utils/partner-registry';
import {
  extractLinkedinHandleFromUrl,
  extractLinkedinUrlFromHtml,
} from '../scripts/discover-linkedin-orgs';
import {
  validateAntiSlop,
  extractPersonalLinkedinHandle,
  validateAntiBanCompliance,
  validateFactualIntegrity,
  validateLittleTextFormat,
  shouldRunStreamOnDate,
  canPublishUnderRateAndIdempotencyLimits,
  computeContentSha256,
  resolveNextEvergreenPillar,
  resolveRotatingSponsorHighlights,
  selectContextualHashtags,
  classifyPromotionStream,
  resolveCscCadenceStep,
  parseRichEventMarkdown,
  buildCscCadencePost,
  buildWeeklyDigestPost,
  buildEvergreenOrgPost,
  selectWeeklyDigestEvents,
  formatShortDigestDate,
  formatAccessLabel,
  formatDigestEventBullet,
  normalizeUkEnglish,
  parseGeminiValidationResponse,
} from '../scripts/promote-linkedin';
import { renderLinkedinCardPng } from '../scripts/linkedin-card';

describe('LinkedIn Event Promotion & Anti-Slop Engine', () => {
  it('resolves LinkedIn handles and numeric API URNs for Official Partners, Sponsors, and Community Orgs', () => {
    const codebase = resolveLinkedinOrg('CodeBase Edinburgh');
    expect(codebase?.linkedinHandle).toBe('thisiscodebase');
    expect(codebase?.linkedinOrgId).toBe('5017421');
    expect(codebase?.apiUrnMention).toBe(
      '@[CodeBase Edinburgh](urn:li:organization:5017421)'
    );
    expect(formatLinkedinMention('CodeBase Edinburgh')).toBe('@CodeBase Edinburgh');
    expect(formatLinkedinMention('CodeBase Edinburgh', { useApiUrn: true })).toBe(
      '@[CodeBase Edinburgh](urn:li:organization:5017421)'
    );

    const riversafe = resolveLinkedinOrg('RiverSafe');
    expect(riversafe?.linkedinHandle).toBe('riversafe');
    expect(riversafe?.linkedinOrgId).toBe('1861942');
    expect(formatLinkedinMention('RiverSafe')).toBe('@RiverSafe');

    const hackThursday = resolveLinkedinOrg('Hack Thursday');
    expect(hackThursday?.linkedinHandle).toBe('hack-thursday');
    expect(formatLinkedinMention('Hack Thursday')).toBe('@Hack Thursday');

    const enusec = resolveLinkedinOrg('ENUSEC (Napier Cyber Security Society)');
    expect(enusec?.linkedinHandle).toBe('enusec');

    const abertayHackers = resolveLinkedinOrg('Abertay Hackers');
    expect(abertayHackers?.linkedinHandle).toBe('abertay-hackers');
  });

  it('extracts LinkedIn handles from company and school URLs and HTML', () => {
    expect(
      extractLinkedinHandleFromUrl('https://www.linkedin.com/company/thisiscodebase/')
    ).toBe('thisiscodebase');
    expect(
      extractLinkedinHandleFromUrl('https://uk.linkedin.com/school/abertay-university/')
    ).toBe('abertay-university');

    // Rejects spoofed / non-LinkedIn hostnames
    expect(
      extractLinkedinHandleFromUrl('https://evil-linkedin.com/company/fake/')
    ).toBeUndefined();
    expect(
      extractLinkedinHandleFromUrl('https://linkedin.com.attacker.com/company/fake/')
    ).toBeUndefined();

    // Personal LinkedIn handles
    expect(
      extractPersonalLinkedinHandle('https://www.linkedin.com/in/caleb-eghan-b60a2bba/')
    ).toBe('caleb-eghan-b60a2bba');
    expect(
      extractPersonalLinkedinHandle('https://evil-linkedin.com/in/attacker/')
    ).toBeUndefined();
    expect(
      extractPersonalLinkedinHandle('https://linkedin.com.attacker.org/in/attacker/')
    ).toBeUndefined();

    const sampleHtml = `<footer class="social"><a href="https://www.linkedin.com/company/scotlandis/">LinkedIn</a></footer>`;
    expect(extractLinkedinUrlFromHtml(sampleHtml)).toBe(
      'https://www.linkedin.com/company/scotlandis/'
    );
  });

  it('routes events into the three distinct LinkedIn streams (csc, partners, community)', () => {
    expect(
      classifyPromotionStream({
        isPartnerEvent: false,
        partnerName: 'Cyber Scotland Connect',
        title: 'Cyber Scotland Connect: Edinburgh Meetup at CodeBase',
      })
    ).toBe('csc');

    expect(
      classifyPromotionStream({
        isPartnerEvent: true,
        partnerName: 'DIGIT',
        title: 'DIGIT Expo 2026',
      })
    ).toBe('partners');

    expect(
      classifyPromotionStream({
        isPartnerEvent: true,
        partnerName: 'Cyber and Fraud Centre Scotland',
        title: 'Intro to Cyber Security',
      })
    ).toBe('partners');

    expect(
      classifyPromotionStream({
        isPartnerEvent: false,
        partnerName: 'Hack Thursday',
        title: 'Hack Thursday Glasgow: November Gathering',
      })
    ).toBe('community');
  });

  it('maps CSC countdown day offsets (launch, 14, 7, 4, 3, 2, 1, +1) accurately', () => {
    expect(resolveCscCadenceStep('2026-11-26', '2026-11-05', true).step).toBe('launch');
    expect(resolveCscCadenceStep('2026-11-26', '2026-11-12', false).step).toBe('t-14');
    expect(resolveCscCadenceStep('2026-11-26', '2026-11-19', false).step).toBe('t-7');
    expect(resolveCscCadenceStep('2026-11-26', '2026-11-22', false).step).toBe('t-4');
    expect(resolveCscCadenceStep('2026-11-26', '2026-11-23', false).step).toBe('t-3');
    expect(resolveCscCadenceStep('2026-11-26', '2026-11-24', false).step).toBe('t-2');
    expect(resolveCscCadenceStep('2026-11-26', '2026-11-25', false).step).toBe('t-1');
    expect(resolveCscCadenceStep('2026-11-26', '2026-11-27', false).step).toBe('plus-1');
  });

  it('rejects AI slop phrases and passes clean practitioner copy', () => {
    const slopSample =
      "We are thrilled to announce a game-changer meetup where we delve into the rapidly evolving threat landscape — not just a talk, it's a movement!";
    const slopResult = validateAntiSlop(slopSample);
    expect(slopResult.passed).toBe(false);
    expect(slopResult.violations.length).toBeGreaterThanOrEqual(4);

    const cleanSample =
      'Four practitioner talks on agentic SOC operations, malware config extraction, and API authorization at @CodeBase Edinburgh.';
    const cleanResult = validateAntiSlop(cleanSample);
    expect(cleanResult.passed).toBe(true);
    expect(cleanResult.violations).toHaveLength(0);
  });

  it('generates anti-slop validated posts across all CSC cadence steps and weekly digests', async () => {
    const cscPath = path.join(
      process.cwd(),
      'src/content/events/2026-11-26-edinburgh-codebase.md'
    );
    const cscEvent = parseRichEventMarkdown(cscPath);
    expect(cscEvent).not.toBeNull();
    expect(cscEvent!.speakers.length).toBe(4);
    expect(cscEvent!.hostVenueName).toBe('CodeBase Edinburgh');
    expect(cscEvent!.sponsorNames).toContain('RiverSafe');

    for (const step of [
      'launch',
      't-14',
      't-7',
      't-4',
      't-3',
      't-2',
      't-1',
      'plus-1',
    ] as const) {
      const post = await buildCscCadencePost(cscEvent!, step, {
        enableAi: false,
        referenceDate: '2026-11-12',
      });
      expect(post.antiSlopValidation.passed).toBe(true);
      expect(post.postBody).toContain('@CodeBase Edinburgh');
      expect(post.apiReadyPostBody).toContain(
        '@[CodeBase Edinburgh](urn:li:organization:5017421)'
      );
      expect(post.apiReadyPostBody).not.toContain('\\(');
      expect(post.resolvedSpeakerTags.length).toBe(4);
      expect(post.resolvedSpeakerTags[0].mention).toBe('@Gary Hunter');
      expect(post.firstComment).toContain(
        'https://cyberscotlandconnect.com/events/2026-11-26-edinburgh-codebase/'
      );
    }

    const digitEvent = parseRichEventMarkdown(
      path.join(process.cwd(), 'src/content/events/2026-11-19-digit-expo.md')
    );
    const partnerDigest = await buildWeeklyDigestPost('partners', [digitEvent!], {
      referenceDate: '2026-11-07',
    });
    expect(partnerDigest.antiSlopValidation.passed).toBe(true);
    expect(partnerDigest.postBody).toContain('@DIGIT');
    expect(partnerDigest.postBody).toContain('📅 Next 14 Days:');

    const hackThuEvent = parseRichEventMarkdown(
      path.join(
        process.cwd(),
        'src/content/events/2026-11-19-hack-thursday-glasgow-november.md'
      )
    );
    const communityDigest = await buildWeeklyDigestPost('community', [hackThuEvent!], {
      referenceDate: '2026-11-07',
    });
    expect(communityDigest.antiSlopValidation.passed).toBe(true);
    expect(communityDigest.postBody).toContain('@Hack Thursday');

    for (const pillar of [
      'directory',
      'discord',
      'mission',
      'speakers',
      'sponsors',
      'catalogue',
    ] as const) {
      const evergreen = await buildEvergreenOrgPost(pillar, 20);
      expect(evergreen.antiSlopValidation.passed).toBe(true);
      expect(evergreen.factualIntegrity.passed).toBe(true);
      expect(evergreen.antiBanCompliance.passed).toBe(true);
      expect(evergreen.publishReady).toBe(true);
      expect(evergreen.postBody).toContain('@Cyber Scotland Connect');
    }
  });

  it('enforces factual integrity, anti-ban tag/URL caps, and rate-limit / idempotency circuit breakers', async () => {
    const cscPath = path.join(
      process.cwd(),
      'src/content/events/2026-11-26-edinburgh-codebase.md'
    );
    const cscEvent = parseRichEventMarkdown(cscPath)!;

    // 1. Factual Integrity Gate: blocks Aberdeen CSC chapter claims, standalone CSC / #CyberScotland, stale dates, and AI-hallucinated digits
    const badFactCheck = validateFactualIntegrity({
      stream: 'csc',
      cadenceStep: 'launch',
      postBody: 'Join our CSC chapter meetup in Aberdeen on Thu, 26 Nov 2026! #CyberScotland',
      firstComment: 'https://cyberscotlandconnect.com/events/',
      events: [cscEvent],
      referenceDate: '2026-12-01', // after event date -> stale event
      aiHook: 'Over 450 practitioners attended last week.', // 450 is not in source data -> hallucinated number
    });
    expect(badFactCheck.passed).toBe(false);
    expect(badFactCheck.violations.some((v) => v.includes('Aberdeen'))).toBe(true);
    expect(badFactCheck.violations.some((v) => v.includes('#CyberScotlandConnect'))).toBe(true);
    expect(badFactCheck.violations.some((v) => v.includes('abbreviated "CSC"'))).toBe(true);
    expect(badFactCheck.violations.some((v) => v.includes('stale/past event'))).toBe(true);
    expect(badFactCheck.violations.some((v) => v.includes('450'))).toBe(true);

    // 2. Anti-Ban Gate: blocks raw URLs in postBody, >6 org mentions, and missing/excessive hashtags
    const sevenOrgs = [
      'Org1',
      'Org2',
      'Org3',
      'Org4',
      'Org5',
      'Org6',
      'Org7',
    ].map((name) => ({ name, mention: `@${name}`, linkedinHandle: name.toLowerCase() }));

    const badBanCheck = validateAntiBanCompliance({
      postBody:
        'Check out https://example.com with @Org1 @Org2 @Org3 @Org4 @Org5 @Org6 @Org7 right now in Edinburgh for Scottish security practitioners.',
      firstComment: 'http://insecure-link.example.com',
      resolvedTags: sevenOrgs,
      resolvedSpeakerTags: [],
    });
    expect(badBanCheck.passed).toBe(false);
    expect(badBanCheck.violations.some((v) => v.includes('raw URL found in main postBody'))).toBe(
      true
    );
    expect(
      badBanCheck.violations.some((v) => v.includes('excessive organization @mentions'))
    ).toBe(true);
    expect(badBanCheck.violations.some((v) => v.includes('non-HTTPS URL'))).toBe(true);

    // 3. Rate-limit & Idempotency Circuit Breaker: blocks duplicate keys, duplicate SHA-256, and >2 posts/24h
    const validPost = await buildCscCadencePost(cscEvent, 'launch', {
      enableAi: false,
      referenceDate: '2026-11-07',
    });
    expect(validPost.publishReady).toBe(true);

    const sha = computeContentSha256(validPost.postBody, validPost.firstComment);
    const duplicateKeyCheck = canPublishUnderRateAndIdempotencyLimits(
      validPost,
      [
        {
          key: validPost.ledgerKey,
          stream: 'csc',
          eventSlugs: [cscEvent.slug],
          contentSha256: 'different-hash',
          postedAt: '2026-11-01T10:00:00Z',
          mode: 'live',
        },
      ],
      '2026-11-07T10:00:00Z'
    );
    expect(duplicateKeyCheck.allowed).toBe(false);
    expect(duplicateKeyCheck.reason).toContain('idempotency block');

    const cooldownCheck = canPublishUnderRateAndIdempotencyLimits(
      validPost,
      [
        {
          key: 'evergreen:directory:2026-11',
          stream: 'evergreen',
          eventSlugs: [],
          contentSha256: 'other-hash',
          postedAt: '2026-11-07T08:30:00Z', // 1.5 hours ago (< 4h cooldown)
          mode: 'live',
        },
      ],
      '2026-11-07T10:00:00Z'
    );
    expect(cooldownCheck.allowed).toBe(false);
    expect(cooldownCheck.reason).toContain('cooldown block');

    const dupShaCheck = canPublishUnderRateAndIdempotencyLimits(
      validPost,
      [
        {
          key: 'different-key',
          stream: 'csc',
          eventSlugs: [],
          contentSha256: sha,
          postedAt: '2026-11-01T10:00:00Z',
          mode: 'live',
        },
      ],
      '2026-11-07T10:00:00Z'
    );
    expect(dupShaCheck.allowed).toBe(false);
    expect(dupShaCheck.reason).toContain('duplicate content block');
  });

  it('auto-rotates Evergreen pillars, rotates sponsor @tags within anti-spam limits, and derives contextual hashtags', () => {
    // 1. Ledger-driven next-pillar rotation
    expect(
      resolveNextEvergreenPillar('2026-11-07', [
        {
          key: 'evergreen:directory:2026-11',
          stream: 'evergreen',
          evergreenPillar: 'directory',
          eventSlugs: [],
          contentSha256: 'abc',
          postedAt: '2026-11-01T10:00:00Z',
          mode: 'live',
        },
      ])
    ).toBe('speakers');

    // 2. Date-driven fortnight rotation when ledger has no prior evergreen entries
    const firstHalfPillar = resolveNextEvergreenPillar('2026-11-01', []);
    const secondHalfPillar = resolveNextEvergreenPillar('2026-11-15', []);
    expect(firstHalfPillar).not.toBe(secondHalfPillar);

    // 3. Rotating sponsor & venue highlights stay <= 5 active @Org tags while crediting all 9 supporters
    const rotA = resolveRotatingSponsorHighlights('2026-11-01');
    const rotB = resolveRotatingSponsorHighlights('2026-11-15');
    expect(rotA.taggedHosts.length).toBe(2);
    expect(rotA.taggedSponsors.length).toBe(2);
    expect(rotA.taggedHosts.length + rotA.plainHosts.length).toBe(4);
    expect(rotA.taggedSponsors.length + rotA.plainSponsors.length).toBe(5);
    expect(rotA.taggedSponsors).not.toEqual(rotB.taggedSponsors);

    // 4. Contextual hashtag taxonomy (3-4 tags: Brand + Region + Topic)
    const edinburghSocTags = selectContextualHashtags({
      stream: 'csc',
      city: 'Edinburgh',
      corpus: 'The Path to an Agentic SoC and SIEM detection engineering',
    });
    expect(edinburghSocTags).toContain('#CyberScotlandConnect');
    expect(edinburghSocTags).toContain('#EdinburghTech');
    expect(edinburghSocTags).toContain('#SecOps');
    expect(edinburghSocTags.length).toBeLessThanOrEqual(4);

    const glasgowOffsecTags = selectContextualHashtags({
      stream: 'community',
      city: 'Glasgow',
      corpus: '2600 Glasgow informal hacker and reverse engineering CTF',
    });
    expect(glasgowOffsecTags).toContain('#CyberScotlandConnect');
    expect(glasgowOffsecTags).toContain('#GlasgowTech');
    expect(glasgowOffsecTags).toContain('#OffSec');
  });

  it('enforces the LinkedIn Little Text Format Linter and catches every truncation/parser trigger', () => {
    // 1. Valid payload passes
    const validCheck = validateLittleTextFormat({
      stream: 'partners',
      postBody: '🏴󠁧󠁢󠁳󠁣󠁴󠁿 2 Scottish cyber partner sessions coming up across Edinburgh:',
      apiReadyPostBody: [
        '🏴󠁧󠁢󠁳󠁣󠁴󠁿 2 Scottish cyber partner sessions coming up across Edinburgh:',
        '',
        '📅 Next 14 Days:',
        '• Thu, 26 Nov 2026 — Intro to Cyber Security · Edinburgh · @[Cyber and Fraud Centre Scotland](urn:li:organization:18583194) · Student/Academic',
        '',
        '#CyberScotlandConnect #ScottishTech #InfoSec',
      ].join('\n'),
      firstComment: '🔗 Full calendar: https://cyberscotlandconnect.com/events/',
    });
    expect(validCheck.passed).toBe(true);
    expect(validCheck.validUrnMentions).toEqual([
      '@[Cyber and Fraud Centre Scotland](urn:li:organization:18583194)',
    ]);

    // 2. Unescaped parenthesis (causes LinkedIn /rest/posts silent truncation) is blocked
    const parenCheck = validateLittleTextFormat({
      stream: 'partners',
      postBody: 'Test',
      apiReadyPostBody:
        '🏴󠁧󠁢󠁳󠁣󠁴󠁿 6 Scottish cyber partner sessions coming up (Edinburgh):\n📅 Next 14 Days:\n• Thu, 26 Nov 2026 — Intro\n#CyberScotlandConnect',
      firstComment: 'https://cyberscotlandconnect.com/events/',
    });
    expect(parenCheck.passed).toBe(false);
    expect(parenCheck.violations.some((v) => v.includes('unescaped parenthesis'))).toBe(true);

    // 3. Unescaped square brackets [Student/Academic] (causes parser fallback to raw text) is blocked
    const bracketCheck = validateLittleTextFormat({
      stream: 'partners',
      postBody: 'Test',
      apiReadyPostBody:
        '🏴󠁧󠁢󠁳󠁣󠁴󠁿 6 Scottish cyber partner sessions coming up across Edinburgh:\n📅 Next 14 Days:\n• Thu, 26 Nov 2026 — Intro [Student/Academic]\n#CyberScotlandConnect',
      firstComment: 'https://cyberscotlandconnect.com/events/',
    });
    expect(bracketCheck.passed).toBe(false);
    expect(bracketCheck.violations.some((v) => v.includes('unescaped square bracket'))).toBe(true);

    // 4. Invalid curly-brace @{urn:...} mention syntax is blocked
    const braceCheck = validateLittleTextFormat({
      stream: 'partners',
      postBody: 'Test',
      apiReadyPostBody:
        '🏴󠁧󠁢󠁳󠁣󠁴󠁿 6 Scottish cyber partner sessions coming up across Edinburgh:\n📅 Next 14 Days:\n• Thu, 26 Nov 2026 — Intro @{urn:li:organization:18583194|CFC}\n#CyberScotlandConnect',
      firstComment: 'https://cyberscotlandconnect.com/events/',
    });
    expect(braceCheck.passed).toBe(false);
    expect(braceCheck.violations.some((v) => v.includes('curly brace'))).toBe(true);

    // 5. Bare @ mention without a numeric URN is blocked
    const bareAtCheck = validateLittleTextFormat({
      stream: 'community',
      postBody: 'Test',
      apiReadyPostBody:
        '🏴󠁧󠁢󠁳󠁣󠁴󠁿 5 Scottish cyber meetups coming up across Glasgow:\n📅 Next 14 Days:\n• Wed, 9 Dec 2026 — GAUG · @Glasgow Azure User Group\n#CyberScotlandConnect',
      firstComment: 'https://cyberscotlandconnect.com/events/',
    });
    expect(bareAtCheck.passed).toBe(false);
    expect(bareAtCheck.violations.some((v) => v.includes('bare "@"'))).toBe(true);

    // 6. Backslash escape \( \) is blocked
    const backslashCheck = validateLittleTextFormat({
      stream: 'partners',
      postBody: 'Test',
      apiReadyPostBody:
        '🏴󠁧󠁢󠁳󠁣󠁴󠁿 6 Scottish cyber partner sessions coming up across Edinburgh:\n📅 Next 14 Days:\n• Thu, 26 Nov 2026 \\(Edinburgh\\) — Intro\n#CyberScotlandConnect',
      firstComment: 'https://cyberscotlandconnect.com/events/',
    });
    expect(backslashCheck.passed).toBe(false);
    expect(backslashCheck.violations.some((v) => v.includes('escape/markup character'))).toBe(true);

    // 7. Day-of-week and fortnight schedule routing for automated --live --stream all runs
    expect(shouldRunStreamOnDate('csc', '2026-11-24')).toBe(true);
    expect(shouldRunStreamOnDate('partners', '2026-11-24')).toBe(true); // Tuesday
    expect(shouldRunStreamOnDate('partners', '2026-11-25')).toBe(false); // Wednesday
    expect(shouldRunStreamOnDate('community', '2026-11-26')).toBe(true); // Thursday
    expect(shouldRunStreamOnDate('community', '2026-11-24')).toBe(false); // Tuesday
    expect(shouldRunStreamOnDate('evergreen', '2026-11-01')).toBe(true); // 1st
    expect(shouldRunStreamOnDate('evergreen', '2026-11-15')).toBe(true); // 15th
    expect(shouldRunStreamOnDate('evergreen', '2026-11-24')).toBe(false); // 24th
  });

  it('skips empty digests when all further-out events are already in the ledger', () => {
    const futureEvent = parseRichEventMarkdown(
      path.join(process.cwd(), 'src/content/events/2027-01-12-cyberfraud-centre-mission-2027.md')
    )!;
    const filtered = selectWeeklyDigestEvents([futureEvent], '2026-12-22', [
      {
        key: 'digest:partners:2026-12-15',
        stream: 'partners',
        eventSlugs: [futureEvent.slug],
        contentSha256: 'already-sent',
        postedAt: '2026-12-15T14:00:00Z',
        mode: 'live',
      },
    ]);
    expect(filtered.next14DaysEvents).toHaveLength(0);
    expect(filtered.newlyTrackedFurtherOut).toHaveLength(0);
    expect(filtered.combinedEvents).toHaveLength(0);
  });

  it('normalizes American spellings to British English in AI-generated prose', () => {
    expect(
      normalizeUkEnglish(
        'Four defense sessions from an organization analyzing regional cyber programs.'
      )
    ).toBe('Four defence sessions from an organisation analysing regional cyber programmes.');
    expect(normalizeUkEnglish('Scottish cyber center organizers recognize this.')).toBe(
      'Scottish cyber centre organisers recognise this.'
    );
  });

  it('parses Gemini validator JSON verdicts and enforces the approval score threshold', () => {
    const approved = parseGeminiValidationResponse(
      '```json\n{"approved": true, "score": 9, "issues": [], "ukSpellingFixes": [], "suggestedLead": null}\n```',
      'gemini-4-hydrogen',
      7
    );
    expect(approved.status).toBe('approved');
    expect(approved.score).toBe(9);

    const lowScore = parseGeminiValidationResponse(
      '{"approved": true, "score": 5, "issues": ["Too robotic"], "ukSpellingFixes": ["defense -> defence"], "suggestedLead": "Sharper opening."}',
      'gemini-4-hydrogen',
      7
    );
    expect(lowScore.status).toBe('rejected');
    expect(lowScore.issues).toContain('Too robotic');
    expect(lowScore.ukSpellingFixes).toContain('defense -> defence');

    const badOutput = parseGeminiValidationResponse('not json at all', 'gemini-4-hydrogen', 7);
    expect(badOutput.status).toBe('error');
  });

  it('renders a branded 1200x627 LinkedIn PNG card when ImageMagick is available', () => {
    const tmpOut = path.join(os.tmpdir(), `csc-card-test-${Date.now()}.png`);
    const result = renderLinkedinCardPng({
      stream: 'partners',
      eyebrow: 'Weekly Partner Radar',
      headline: '4 Upcoming Cyber Sessions',
      subline: 'Curated from Official CSC Partners',
      rows: [
        {
          dateLabel: 'Tue 12 Jan',
          title: 'Welcome to The Cyberfraud Centre – Our Mission for 2027',
          meta: 'Virtual',
        },
        {
          dateLabel: 'Thu 21 Jan',
          title: 'Cyber Executive Education',
          meta: 'Edinburgh',
        },
      ],
      outputPath: tmpOut,
    });
    if (result) {
      expect(fs.existsSync(result)).toBe(true);
      expect(fs.statSync(result).size).toBeGreaterThan(10000);
      fs.unlinkSync(result);
    }
  });

  it('deduplicates weekly digest bullets, formats short dates, and maps access labels cleanly', async () => {
    expect(formatShortDigestDate('2027-01-04')).toBe('Mon 4 Jan');
    expect(formatAccessLabel('Open/Public')).toBe('');
    expect(formatAccessLabel('Restricted/Civil Service')).toBe('Public sector');
    expect(formatAccessLabel('Student/Academic')).toBe('Student & academic');

    const baseEvent = {
      slug: 'test',
      filePath: 'test.md',
      title: '',
      date: '2027-01-04',
      location: 'Edinburgh',
      city: 'Edinburgh',
      isPartnerEvent: false,
      partnerName: '',
      organizerType: 'community',
      accessType: 'Open/Public',
      speakers: [],
      agenda: [],
      sponsorNames: [],
      bodyText: '',
    };

    // 1. DEF CON Edinburgh (DC44131) — no duplicate Edinburgh or org suffix
    const defconBullet = formatDigestEventBullet(
      {
        ...baseEvent,
        title: 'DEF CON Edinburgh · DC44131 — January Meetup',
        city: 'Edinburgh',
        partnerName: 'DEF CON Edinburgh · DC44131',
      },
      { singleOrganiser: false }
    );
    expect(defconBullet).toBe('• Mon 4 Jan — @DEF CON Edinburgh (DC44131): January Meetup');

    // 2. Scottish Microsoft Security Community — inline @mention, Virtual -> Online, no duplicate org
    const msBullet = formatDigestEventBullet(
      {
        ...baseEvent,
        date: '2027-01-19',
        title: 'Scottish Microsoft Security Community — Inaugural Online Meetup',
        city: 'Virtual',
        partnerName: 'Scottish Microsoft Security Community',
      },
      { singleOrganiser: false }
    );
    expect(msBullet).toContain('@Scottish Microsoft Security Community');
    expect(msBullet.match(/Scottish Microsoft Security Community/g)?.length).toBe(1);
    expect(msBullet).not.toContain('Virtual');
    expect(msBullet).toContain('Online');

    // 3. Hack Thursday Glasgow — inline @Hack Thursday, no trailing Glasgow or @Hack Thursday
    const hackThuBullet = formatDigestEventBullet(
      {
        ...baseEvent,
        date: '2027-01-21',
        title: 'Hack Thursday Glasgow: January Gathering',
        city: 'Glasgow',
        partnerName: 'Hack Thursday',
      },
      { singleOrganiser: false }
    );
    expect(hackThuBullet).toBe('• Thu 21 Jan — @Hack Thursday Glasgow: January Gathering');

    // 4. Restricted/Civil Service -> Public sector
    const holyroodBullet = formatDigestEventBullet(
      {
        ...baseEvent,
        date: '2027-01-26',
        title: 'Public Sector Cyber Security Scotland 2027',
        city: 'Edinburgh',
        partnerName: 'Holyrood Connect',
        accessType: 'Restricted/Civil Service',
      },
      { singleOrganiser: false }
    );
    expect(holyroodBullet).toBe(
      '• Tue 26 Jan — Public Sector Cyber Security Scotland 2027 · Edinburgh · @Holyrood Connect · Public sector'
    );

    // 5. Digest post has blank lines between bullets and passes all validators
    const digest = await buildWeeklyDigestPost(
      'community',
      [
        {
          ...baseEvent,
          slug: '2027-01-04-defcon',
          date: '2027-01-04',
          title: 'DEF CON Edinburgh · DC44131 — January Meetup',
          city: 'Edinburgh',
          partnerName: 'DEF CON Edinburgh · DC44131',
        },
        {
          ...baseEvent,
          slug: '2027-01-21-hack-thu',
          date: '2027-01-21',
          title: 'Hack Thursday Glasgow: January Gathering',
          city: 'Glasgow',
          partnerName: 'Hack Thursday',
        },
        {
          ...baseEvent,
          slug: '2027-01-26-holyrood',
          date: '2027-01-26',
          title: 'Public Sector Cyber Security Scotland 2027',
          city: 'Edinburgh',
          partnerName: 'Holyrood Connect',
          accessType: 'Restricted/Civil Service',
        },
      ],
      { referenceDate: '2026-12-24', enableAi: false }
    );
    expect(digest.postBody).toContain('🆕 Newly Listed:\n\n• ');
    expect(digest.postBody).toContain('Public sector');
    expect(digest.postBody).not.toContain('Restricted/Civil Service');
    expect(digest.antiSlopValidation.passed).toBe(true);
    expect(digest.factualIntegrity.passed).toBe(true);
    expect(digest.antiBanCompliance.passed).toBe(true);
    expect(digest.littleTextValidation.passed).toBe(true);
    expect(digest.publishReady).toBe(true);
  });

  it('renders 5-row and overflow (4 rows + overflowNote) LinkedIn PNG cards cleanly', () => {
    const tmpFive = path.join(os.tmpdir(), `csc-card-5row-${Date.now()}.png`);
    const tmpOverflow = path.join(os.tmpdir(), `csc-card-overflow-${Date.now()}.png`);

    const fiveRows = [
      { dateLabel: 'Mon 4 Jan', title: 'DEF CON Edinburgh (DC44131): January Meetup', meta: 'Edinburgh' },
      { dateLabel: 'Tue 19 Jan', title: 'Scottish Microsoft Security Community: Inaugural Online Meetup', meta: 'Online' },
      { dateLabel: 'Thu 21 Jan', title: 'Hack Thursday Glasgow: January Gathering', meta: 'Glasgow' },
      { dateLabel: 'Tue 26 Jan', title: 'Public Sector Cyber Security Scotland 2027', meta: 'Edinburgh' },
      { dateLabel: 'Wed 27 Jan', title: 'Public Sector Cyber Security West 2027', meta: 'Glasgow' },
    ];

    const resFive = renderLinkedinCardPng({
      stream: 'community',
      eyebrow: 'Scottish Community Radar',
      headline: '5 Upcoming Cyber Sessions',
      subline: 'Meetups, briefings & community sessions across Scotland',
      rows: fiveRows,
      outputPath: tmpFive,
    });
    const resOverflow = renderLinkedinCardPng({
      stream: 'community',
      eyebrow: 'Scottish Community Radar',
      headline: '6 Upcoming Cyber Sessions',
      subline: 'Meetups, briefings & community sessions across Scotland',
      rows: fiveRows.slice(0, 4),
      overflowNote: '+2 more sessions — full list in post & first comment',
      outputPath: tmpOverflow,
    });

    if (resFive) {
      expect(fs.existsSync(resFive)).toBe(true);
      expect(fs.statSync(resFive).size).toBeGreaterThan(10000);
      fs.unlinkSync(resFive);
    }
    if (resOverflow) {
      expect(fs.existsSync(resOverflow)).toBe(true);
      expect(fs.statSync(resOverflow).size).toBeGreaterThan(10000);
      fs.unlinkSync(resOverflow);
    }
  });
});
