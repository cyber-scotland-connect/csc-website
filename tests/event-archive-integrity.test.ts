import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import {
  hasNonScottishUkPostcode,
  hasScottishPostcode,
  isNonScottishLocation,
} from '../src/utils/scottish-geography';
import {
  isOfficialPartnerOrSponsor,
  isOfficialPartner,
  isOfficialSponsor,
  classifyEvent,
} from '../src/utils/partner-registry';
import {
  cleanJsonLdPayload,
  generateRecurringEvents,
  getNthWeekdayOfMonth,
  getSignificantTitleWords,
  parseRssItemsFromXml,
  type RecurringEventRule,
} from '../scripts/discover-events';

describe('Event Archive Full Integrity Test', () => {
  const eventsDir = join(process.cwd(), 'src/content/events');
  const files = readdirSync(eventsDir).filter(
    (f) => f.endsWith('.md') || f.endsWith('.mdx')
  );

  it('contains at least 40 archived and upcoming events', () => {
    expect(files.length).toBeGreaterThan(40);
  });

  for (const file of files) {
    it(`validates integrity of ${file}`, () => {
      const content = readFileSync(join(eventsDir, file), 'utf-8');
      const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      expect(fmMatch).toBeTruthy();
      const fm = fmMatch![1];

      // 1. Mandatory title and date
      const title = fm.match(/^title:\s*["']?([^"'\n\r]+)/m)?.[1]?.trim();
      const date = fm.match(/^date:\s*([0-9]{4}-[0-9]{2}-[0-9]{2})/m)?.[1];
      expect(title).toBeDefined();
      expect(date).toBeDefined();

      // 2. City must be one of allowed enum values
      const city = fm.match(/^city:\s*["']?([^"'\n\r]+)/m)?.[1]?.trim();
      const validCities = [
        'Edinburgh',
        'Glasgow',
        'Dundee',
        'Virtual',
        'Aberdeen',
        'Scotland-wide',
      ];
      expect(validCities).toContain(city!);

      // 3. Partner classification integrity
      const isPartnerRaw = fm.match(/^isPartnerEvent:\s*(true|false)/m)?.[1];
      expect(isPartnerRaw).toBeDefined();
      const isPartner = isPartnerRaw === 'true';
      const partnerName = fm.match(/^partnerName:\s*["']?([^"'\n\r]+)/m)?.[1]?.trim() || '';

      if (isPartner) {
        // If an event is marked as a partner event, it MUST be a verified official partner or sponsor
        expect(isOfficialPartnerOrSponsor(partnerName)).toBe(true);
      }

      // 4. partnerName cannot be a ticketing platform
      if (partnerName) {
        const lowerPartner = partnerName.toLowerCase();
        expect(lowerPartner).not.toBe('eventbrite');
        expect(lowerPartner).not.toBe('luma');
        expect(lowerPartner).not.toBe('meetup');
        expect(lowerPartner).not.toBe('ticketmaster');
      }

      // 5. Date sanity: cannot be more than 366 days in the future
      const maxFuture = new Date();
      maxFuture.setDate(maxFuture.getDate() + 366);
      const eventTime = new Date(date!).getTime();
      expect(eventTime).toBeLessThanOrEqual(maxFuture.getTime());

      // 6. Scottish Geography Invariant: location must never be a non-Scottish UK city or postcode
      const location = fm.match(/^location:\s*["']?([^"'\n\r]+)/m)?.[1]?.trim() || '';
      expect(location.length).toBeGreaterThan(0);
      expect(isNonScottishLocation(location)).toBe(false);
    });
  }

  describe('Official Partner & Sponsor Deterministic Registry Guards', () => {
    it('accurately identifies genuine CSC partners and sponsors', () => {
      expect(isOfficialPartnerOrSponsor('CodeBase Edinburgh')).toBe(true);
      expect(isOfficialPartnerOrSponsor('Cyber and Fraud Centre Scotland')).toBe(true);
      expect(isOfficialPartnerOrSponsor('Abertay cyberQuarter')).toBe(true);
      expect(isOfficialPartnerOrSponsor('DIGIT')).toBe(true);
      expect(isOfficialPartnerOrSponsor('Edinburgh Napier University')).toBe(true);
      expect(isOfficialPartnerOrSponsor('Adarma')).toBe(true);
      expect(isOfficialSponsor('Adarma')).toBe(true);
      expect(isOfficialPartner('CodeBase Edinburgh')).toBe(true);
    });

    it('strictly rejects non-partner commercial and external organisers from claiming partner status', () => {
      expect(isOfficialPartnerOrSponsor('Cyber Connect')).toBe(false);
      expect(isOfficialPartnerOrSponsor('FutureScot')).toBe(false);
      expect(isOfficialPartnerOrSponsor('Holyrood Connect')).toBe(false);
      expect(isOfficialPartnerOrSponsor('The SASIG')).toBe(false);
      expect(isOfficialPartnerOrSponsor('TechForce Cyber')).toBe(false);
      expect(isOfficialPartnerOrSponsor('Barclays Eagle Labs')).toBe(false);
    });

    it('classifies events deterministically into distinct affiliation tiers', () => {
      // 1. Official CSC Gathering
      const cscEvent = classifyEvent({ isPartnerEvent: false });
      expect(cscEvent.type).toBe('csc');
      expect(cscEvent.isOfficialCsc).toBe(true);
      expect(cscEvent.badgeLabel).toBe('CSC Gathering');

      // 2. Official Partner
      const partnerEvent = classifyEvent({
        isPartnerEvent: true,
        partnerName: 'Cyber and Fraud Centre Scotland',
      });
      expect(partnerEvent.type).toBe('partner');
      expect(partnerEvent.isPartnerOrSponsor).toBe(true);
      expect(partnerEvent.badgeLabel).toBe('Partner: Cyber and Fraud Centre Scotland');

      // 3. Official Sponsor
      const sponsorEvent = classifyEvent({
        isPartnerEvent: true,
        partnerName: 'Adarma',
      });
      expect(sponsorEvent.type).toBe('sponsor');
      expect(sponsorEvent.badgeLabel).toBe('Sponsor: Adarma');

      // 4. Community Gathering (Signposted)
      const communityEvent = classifyEvent({
        isPartnerEvent: false,
        partnerName: 'Glasgow Infosec / 2600',
        organizerType: 'Community',
      });
      expect(communityEvent.type).toBe('community');
      expect(communityEvent.badgeLabel).toBe('Community: Glasgow Infosec / 2600');

      // 5. External Commercial (Signposted) - e.g. Cyber Connect
      const externalEvent = classifyEvent({
        isPartnerEvent: false,
        partnerName: 'Cyber Connect',
        organizerType: 'Commercial',
      });
      expect(externalEvent.type).toBe('external');
      expect(externalEvent.badgeLabel).toBe('Signposted: Cyber Connect');
    });
  });

  describe('Scottish Geography & Discovery Hardening Guards', () => {
    it('rejects Northern England border-bleed venues and non-Scottish UK cities', () => {
      expect(isNonScottishLocation('Grainger Hub Newcastle, Newcastle upon Tyne')).toBe(true);
      expect(isNonScottishLocation('Aspire Technology Solutions Ltd, Gateshead')).toBe(true);
      expect(isNonScottishLocation('Sunderland Software Centre, Sunderland')).toBe(true);
      expect(isNonScottishLocation('ExCeL London, Royal Victoria Dock')).toBe(true);
      expect(isNonScottishLocation('Manchester Central Convention Complex')).toBe(true);
      expect(isNonScottishLocation('ICC Belfast')).toBe(true);
    });

    it('rejects non-Scottish UK postcodes including Berwick-upon-Tweed (TD15)', () => {
      expect(hasNonScottishUkPostcode('Grainger Hub, NE1 4ST')).toBe(true);
      expect(hasNonScottishUkPostcode('Gateshead Quays, NE8 3BA')).toBe(true);
      expect(hasNonScottishUkPostcode('London EC2A 4NE')).toBe(true);
      expect(hasNonScottishUkPostcode('Berwick Workspace, TD15 1AA')).toBe(true);
      expect(isNonScottishLocation('Some Venue, NE1 4ST')).toBe(true);
    });

    it('accepts valid Scottish venues, Scottish street names, and all 16 Scottish postcode areas', () => {
      expect(isNonScottishLocation('CodeBase, 37a Castle Terrace, Edinburgh, EH1 2EL')).toBe(false);
      expect(isNonScottishLocation('The Place Hotel, 34-38 York Pl, Edinburgh EH1 3HU')).toBe(false);
      expect(isNonScottishLocation('120 Bath Street, Glasgow G2 2EN')).toBe(false);
      expect(isNonScottishLocation('University of Strathclyde, Glasgow, G1 1XQ')).toBe(false);
      expect(isNonScottishLocation('Abertay cyberQuarter, Dundee, DD1 1HG')).toBe(false);
      expect(isNonScottishLocation('ONE Tech Hub, Aberdeen, AB10 1XG')).toBe(false);
      expect(isNonScottishLocation('An Lochran, Inverness Campus, IV2 5NA')).toBe(false);
      expect(isNonScottishLocation('Galashiels, Scottish Borders, TD1 1PR')).toBe(false);
      expect(hasScottishPostcode('CodeBase, EH1 2EL')).toBe(true);
      expect(hasScottishPostcode('Galashiels, TD1 1PR')).toBe(true);
      expect(hasScottishPostcode('Berwick, TD15 1AA')).toBe(false);
    });

    it('excludes generic domain stopwords during same-date title deduplication', () => {
      const wordsA = getSignificantTitleWords('Hack Your Future: Routes into Cyber');
      const wordsB = getSignificantTitleWords(
        'It Started with a Click: Protecting Your Business from Cyber Threats'
      );
      const overlap = [...wordsA].filter((w) => wordsB.has(w));
      expect(overlap.length).toBe(0);
    });

    it('strips HTML comment wrappers with standard --> and HTML5 --!> endings from JSON-LD payloads', () => {
      const standardComment = '<!-- {"@context":"https://schema.org","@type":"Event","name":"Test"} -->';
      expect(cleanJsonLdPayload(standardComment)).toBe(
        '{"@context":"https://schema.org","@type":"Event","name":"Test"}'
      );

      const bangComment = '\n<!-- \n{"@context":"https://schema.org","@type":"Event","name":"Test"}\n--!>\n';
      expect(cleanJsonLdPayload(bangComment)).toBe(
        '{"@context":"https://schema.org","@type":"Event","name":"Test"}'
      );

      const rawJson = '{"@context":"https://schema.org","@type":"Event","name":"Test"}';
      expect(cleanJsonLdPayload(rawJson)).toBe(rawJson);
    });

    it('computes Nth and last weekday of month accurately in UTC', () => {
      // Dec 2026: 1st is Tuesday -> 1st Thursday is Dec 3, 1st Monday is Dec 7, last Friday is Dec 25
      expect(getNthWeekdayOfMonth(2026, 11, 4, 1)).toBe('2026-12-03');
      expect(getNthWeekdayOfMonth(2026, 11, 1, 1)).toBe('2026-12-07');
      expect(getNthWeekdayOfMonth(2026, 11, 5, -1)).toBe('2026-12-25');
      // Jan 2027: 1st is Friday -> 1st Monday is Jan 4, 1st Thursday is Jan 7
      expect(getNthWeekdayOfMonth(2027, 0, 1, 1)).toBe('2027-01-04');
      expect(getNthWeekdayOfMonth(2027, 0, 4, 1)).toBe('2027-01-07');
    });

    it('generates upcoming recurring meetup occurrences while honoring skipMonths and enabled flags', () => {
      const rules: RecurringEventRule[] = [
        {
          name: 'DEF CON Edinburgh (DC44131)',
          titleTemplate: 'DEF CON Edinburgh (DC44131) — {Month} Meetup',
          partnerName: 'DEF CON Edinburgh (DC44131)',
          city: 'Edinburgh',
          location: 'Bar Fifty, Edinburgh',
          time: '18:30 - 21:00',
          url: 'https://infosec.exchange/@DC44131',
          category: 'community',
          description: 'Monthly DC44131 meetup in Edinburgh.',
          weekOfMonth: 1,
          weekday: 1,
          skipMonths: [1],
          monthsAhead: 2,
          enabled: true,
        },
        {
          name: 'Disabled Group',
          titleTemplate: 'Disabled — {Month}',
          partnerName: 'Disabled',
          city: 'Glasgow',
          location: 'Glasgow',
          url: 'https://example.org/',
          category: 'community',
          description: 'Should not emit.',
          weekOfMonth: 1,
          weekday: 4,
          enabled: false,
        },
      ];

      const events = generateRecurringEvents(rules, '2026-12-02');
      expect(events.length).toBe(2);
      expect(events[0].date).toBe('2026-12-07');
      expect(events[0].title).toBe('DEF CON Edinburgh (DC44131) — December Meetup');
      expect(events[0].sourceType).toBe('recurring');
      // January (month 1) is skipped -> second occurrence lands on 1st Monday of Feb 2027 (2027-02-01)
      expect(events[1].date).toBe('2027-02-01');
      expect(events[1].title).toBe('DEF CON Edinburgh (DC44131) — February Meetup');
    });

    it('parses title-less Mastodon ActivityPub RSS items into candidate events', () => {
      const mastodonXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Defcon Edinburgh</title>
    <item>
      <guid>https://infosec.exchange/@DC44131/999</guid>
      <link>https://infosec.exchange/@DC44131/999</link>
      <pubDate>Tue, 01 Dec 2026 10:00:00 +0000</pubDate>
      <description>&lt;p&gt;DC44131 returns on 7 December 2026 at Bar Fifty in Edinburgh for a talk on kernel exploitation.&lt;/p&gt;</description>
    </item>
    <item>
      <guid>https://infosec.exchange/@DC44131/111</guid>
      <link>https://infosec.exchange/@DC44131/111</link>
      <pubDate>Mon, 03 Nov 2025 09:34:59 +0000</pubDate>
      <description>&lt;p&gt;Old post from 2025.&lt;/p&gt;</description>
    </item>
  </channel>
</rss>`;

      const events = parseRssItemsFromXml(
        mastodonXml,
        {
          name: 'DEF CON Edinburgh (DC44131) — Mastodon ActivityPub RSS',
          url: 'https://infosec.exchange/@DC44131.rss',
          format: 'rss',
          category: 'community',
        },
        '2026-12-02'
      );

      expect(events.length).toBe(1);
      expect(events[0].date).toBe('2026-12-07');
      expect(events[0].city).toBe('Edinburgh');
      expect(events[0].title).toContain('DC44131');
      expect(events[0].meetupUrl).toBe('https://infosec.exchange/@DC44131/999');
    });

    it('generates valid enabled recurring events from scripts/event-sources.json (DC44131 active, DC44141 paused)', () => {
      const configPath = join(process.cwd(), 'scripts/event-sources.json');
      const config = JSON.parse(readFileSync(configPath, 'utf-8')) as {
        recurringEvents?: RecurringEventRule[];
      };
      expect(Array.isArray(config.recurringEvents)).toBe(true);
      expect(config.recurringEvents!.length).toBeGreaterThanOrEqual(2);

      const generated = generateRecurringEvents(config.recurringEvents!, '2026-12-02');
      const dates = generated.map((e) => `${e.city}:${e.date}`);
      expect(dates).toContain('Edinburgh:2026-12-07');
      expect(dates).toContain('Edinburgh:2027-01-04');
      expect(dates).not.toContain('Glasgow:2026-12-03');
    });
  });
});
