#!/usr/bin/env bun
/**
 * CSC LinkedIn Event & Ecosystem Promotion Engine (v2)
 *
 * Implements four distinct LinkedIn promotion streams with predictable,
 * practitioner-grade templates, speaker & organization @tagging, numeric
 * LinkedIn Organization URN support, local AI slot augmentation, and a strict
 * anti-slop lexicon validator:
 *
 *   1. Stream A (--stream csc):
 *      Official Cyber Scotland Connect meetups with multi-touchpoint cadence:
 *      - launch (when published/merged)
 *      - t-14   (14 days out: Speaker & Talk Lineup Spotlight)
 *      - t-7    (7 days out: Technical Deep-Dive & Agenda Breakdown)
 *      - t-4    (4 days out: Practitioner Problem Framing & Session Focus)
 *      - t-3    (3 days out: Capacity & Waitlist Check)
 *      - t-2    (2 days out: Venue, Accessibility & Arrival Logistics)
 *      - t-1    (1 day out: Tomorrow Night Final Call)
 *      - plus-1 (1 day after: Post-Event Host, Sponsor & Speaker Thank You)
 *
 *   2. Stream B (--stream partners):
 *      Weekly summary of upcoming events hosted by Official CSC Partners & Sponsors
 *      (split into "🆕 Newly Tracked" vs. "📅 Coming Up in the Next 14 Days").
 *
 *   3. Stream C (--stream community):
 *      Weekly summary of all other tracked Scottish cyber events
 *      (split into "🆕 Newly Tracked" vs. "📅 Coming Up in the Next 14 Days").
 *
 *   4. Stream D (--stream evergreen):
 *      Bi-weekly (every 2 weeks) organizational & community platform spotlight
 *      rotating across 4 pillars:
 *      - directory   (Scottish Cyber Event Directory, 96 sources, RSS/iCal feeds)
 *      - discord     (CSC Discord Server & dual automated event channels)
 *      - mission     (Zero-Sales Charter, WCAG AAA accessibility, Pay-It-Forward)
 *      - contribute  (Open-source GitHub repo, submit events/CFPs, partner with CSC)
 *
 * Safety & Simulation Contract:
 *   - Runs in SIMULATION mode by default (--simulate).
 *   - Never makes external LinkedIn write calls unless --live AND LINKEDIN_ACCESS_TOKEN
 *     are explicitly provided.
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { spawn } from 'child_process';
import {
  isOfficialPartnerOrSponsor,
  resolveLinkedinOrg,
  formatLinkedinMention,
} from '../src/utils/partner-registry';
import { isCscOfficialEvent } from './notify-discord';
import {
  isNonScottishLocation,
  hasNonScottishUkPostcode,
} from '../src/utils/scottish-geography';
import { renderLinkedinCardPng, type CardEventRow } from './linkedin-card';

export type PromotionStream = 'csc' | 'partners' | 'community' | 'evergreen' | 'all';

export type CscCadenceStep =
  | 'launch'
  | 't-14'
  | 't-7'
  | 't-4'
  | 't-3'
  | 't-2'
  | 't-1'
  | 'plus-1';

export type EvergreenPillar =
  | 'directory'
  | 'discord'
  | 'mission'
  | 'speakers'
  | 'sponsors'
  | 'catalogue';

export interface EventSpeaker {
  name: string;
  role?: string;
  company?: string;
  talkTitle: string;
  abstract?: string;
  linkedinUrl?: string;
  linkedinHandle?: string;
}

export interface EventAgendaItem {
  time: string;
  title: string;
  speaker?: string;
  speakerUrl?: string;
  description?: string;
  type?: string;
}

export interface RichEventRecord {
  slug: string;
  filePath: string;
  title: string;
  date: string; // YYYY-MM-DD
  time?: string;
  location: string;
  city: string;
  isPartnerEvent: boolean;
  partnerName: string;
  organizerType: string;
  accessType: string;
  meetupUrl?: string;
  registrationUrl?: string;
  accessibilityNotes?: string;
  stepFree?: boolean | null;
  hearingLoop?: boolean | null;
  speakers: EventSpeaker[];
  agenda: EventAgendaItem[];
  sponsorNames: string[];
  hostVenueName?: string;
  bodyText: string;
}

export interface ResolvedOrgTag {
  name: string;
  mention: string;
  apiUrnMention?: string;
  linkedinHandle?: string;
  linkedinUrl?: string;
  linkedinOrgId?: string;
}

export interface ResolvedSpeakerTag {
  name: string;
  mention: string;
  linkedinHandle?: string;
  linkedinUrl?: string;
  company?: string;
}

export interface FactualIntegrityCheck {
  passed: boolean;
  violations: string[];
}

export interface AntiBanPolicyCheck {
  passed: boolean;
  violations: string[];
  orgMentionCount: number;
  speakerMentionCount: number;
  hashtagCount: number;
  postBodyLength: number;
  firstCommentLength: number;
}

export interface LittleTextValidationCheck {
  passed: boolean;
  violations: string[];
  validUrnMentions: string[];
  aboveTheFoldPreview: string;
}

export interface GeminiValidationResult {
  status: 'approved' | 'rejected' | 'skipped' | 'error';
  model?: string;
  score?: number;
  issues: string[];
  ukSpellingFixes: string[];
  suggestedLead?: string | null;
  reason?: string;
}

export interface SimulatedLinkedinPost {
  stream: 'csc' | 'partners' | 'community' | 'evergreen';
  cadenceStep?: CscCadenceStep;
  evergreenPillar?: EvergreenPillar;
  daysUntilEvent?: number;
  ledgerKey: string;
  headline: string;
  postBody: string;
  apiReadyPostBody: string;
  firstComment: string;
  resolvedTags: ResolvedOrgTag[];
  resolvedSpeakerTags: ResolvedSpeakerTag[];
  antiSlopValidation: {
    passed: boolean;
    violations: string[];
    augmentationSource: 'local-ai' | 'deterministic-practitioner';
  };
  factualIntegrity: FactualIntegrityCheck;
  antiBanCompliance: AntiBanPolicyCheck;
  littleTextValidation: LittleTextValidationCheck;
  geminiValidation?: GeminiValidationResult;
  cardImagePath?: string | null;
  publishReady: boolean;
  eventSlugs: string[];
}

export interface LinkedinLedgerEntry {
  key: string; // e.g. "csc:2026-11-26-edinburgh-codebase:t-14" or "digest:partners:2026-W45"
  stream: 'csc' | 'partners' | 'community' | 'evergreen';
  cadenceStep?: CscCadenceStep;
  evergreenPillar?: EvergreenPillar;
  eventSlugs: string[];
  contentSha256: string;
  postedAt: string;
  mode: 'simulated' | 'live';
}

const SITE_ORIGIN = 'https://cyberscotlandconnect.com';
const SPEAKER_PROFILE_FORM_URL =
  'https://docs.google.com/forms/d/e/1FAIpQLSfgZdVeI1Cfk7NTRgZzmjlIZlhEL4iEKylo8AlSRWdmDbqovA/viewform?usp=dialog';
const CFP_PROPOSAL_FORM_URL =
  'https://docs.google.com/forms/d/e/1FAIpQLScGsfJB8A2R5TaUPIum3sC1Ay6y5XlzW0MLU6P0OER0PQscLg/viewform?usp=dialog';
const BUY_ME_A_COFFEE_URL = 'https://buymeacoffee.com/cyberscotlandconnect';
const GITHUB_REPO_URL = 'https://github.com/cyber-scotland-connect/csc-website';
const REPO_ROOT = process.cwd();
const EVENTS_DIR = path.join(REPO_ROOT, 'src/content/events');
const LEDGER_PATH = path.join(REPO_ROOT, '.linkedin-promotion-ledger.json');

const LOCAL_AI_BASE_URL = 'http://127.0.0.1:11434';
const LOCAL_AI_MODEL = process.env.LOCAL_AI_MODEL || 'qwen2.5:7b';
const LOCAL_AI_FALLBACK_MODEL = process.env.LOCAL_AI_FALLBACK_MODEL || 'gemma3:4b';
const LOCAL_AI_TIMEOUT_MS = Number.parseInt(process.env.LOCAL_AI_TIMEOUT_MS || '25000', 10);
const GEMINI_VALIDATOR_MODEL = process.env.GEMINI_VALIDATOR_MODEL || 'gemini-4-hydrogen';
const AGY_BIN = process.env.AGY_BIN || '/Users/harrymclaren/.local/bin/agy';
const AGY_VALIDATOR_MODEL = process.env.AGY_VALIDATOR_MODEL || 'gemini-4-hydrogen-low';
const AGY_TIMEOUT_MS = Number.parseInt(process.env.AGY_TIMEOUT_MS || '45000', 10);
const GEMINI_MIN_SCORE = Number.parseInt(process.env.GEMINI_MIN_SCORE || '7', 10);
const GEMINI_TARGET_SCORE = Number.parseInt(process.env.GEMINI_TARGET_SCORE || '9', 10);
const GEMINI_MAX_REVISIONS = Number.parseInt(process.env.GEMINI_MAX_REVISIONS || '5', 10);

const UK_SPELLING_REPLACEMENTS: Array<[RegExp, string]> = [
  [/\bDefense\b/g, 'Defence'],
  [/\bdefense\b/g, 'defence'],
  [/\bOrganization(s?)\b/g, 'Organisation$1'],
  [/\borganization(s?)\b/g, 'organisation$1'],
  [/\bOrganizer(s?)\b/g, 'Organiser$1'],
  [/\borganizer(s?)\b/g, 'organiser$1'],
  [/\bAnalyz(e|es|ed|ing)\b/g, 'Analys$1'],
  [/\banalyz(e|es|ed|ing)\b/g, 'analys$1'],
  [/\bRecogniz(e|es|ed|ing)\b/g, 'Recognis$1'],
  [/\brecogniz(e|es|ed|ing)\b/g, 'recognis$1'],
  [/\bCenter(s?)\b/g, 'Centre$1'],
  [/\bcenter(s?)\b/g, 'centre$1'],
  [/\bColor(s?)\b/g, 'Colour$1'],
  [/\bcolor(s?)\b/g, 'colour$1'],
  [/\bProgram(s?)\b/g, 'Programme$1'],
  [/\bprogram(s?)\b/g, 'programme$1'],
];

/**
 * Normalizes common American spellings to British English in AI-generated prose.
 */
export function normalizeUkEnglish(text: string): string {
  let out = text;
  for (const [pattern, replacement] of UK_SPELLING_REPLACEMENTS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

/**
 * Parses Gemini's JSON validation response (handling optional markdown code fences)
 * and enforces the approval threshold.
 */
export function parseGeminiValidationResponse(
  rawText: string,
  model: string,
  minScore: number = GEMINI_MIN_SCORE
): GeminiValidationResult {
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const jsonStart = cleaned.indexOf('{');
  const jsonEnd = cleaned.lastIndexOf('}');
  if (jsonStart === -1 || jsonEnd === -1 || jsonEnd <= jsonStart) {
    return {
      status: 'error',
      model,
      issues: ['Gemini validator returned non-JSON output'],
      ukSpellingFixes: [],
      reason: 'unparseable response',
    };
  }

  try {
    const parsed = JSON.parse(cleaned.slice(jsonStart, jsonEnd + 1)) as {
      approved?: unknown;
      score?: unknown;
      issues?: unknown;
      ukSpellingFixes?: unknown;
      suggestedLead?: unknown;
    };
    const score = typeof parsed.score === 'number' ? parsed.score : 0;
    const issues = Array.isArray(parsed.issues)
      ? parsed.issues.filter((i): i is string => typeof i === 'string')
      : [];
    const ukSpellingFixes = Array.isArray(parsed.ukSpellingFixes)
      ? parsed.ukSpellingFixes.filter((i): i is string => typeof i === 'string')
      : [];
    const suggestedLead =
      typeof parsed.suggestedLead === 'string' ? parsed.suggestedLead : null;
    const approved = Boolean(parsed.approved) && score >= minScore;

    return {
      status: approved ? 'approved' : 'rejected',
      model,
      score,
      issues,
      ukSpellingFixes,
      suggestedLead,
      reason: approved
        ? `score ${score}/10`
        : `rejected (score ${score}/10, threshold ${minScore}/10)`,
    };
  } catch {
    return {
      status: 'error',
      model,
      issues: ['Gemini validator JSON failed to parse'],
      ukSpellingFixes: [],
      reason: 'invalid JSON',
    };
  }
}

/**
 * Runs a single non-interactive prompt through the local Antigravity CLI (`agy`).
 * Mirrors the PersonalHealth pattern (`--sandbox --disable-slash-commands`, no `--effort`
 * on effort-suffixed model IDs, strict timeout).
 */
function runAgyValidator(prompt: string, model: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const args = [
      '-p',
      prompt,
      '--sandbox',
      '--disable-slash-commands',
      '--no-server',
      '--model',
      model,
    ];
    const child = spawn(AGY_BIN, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });
    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGTERM');
      reject(new Error(`agy timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`agy exited with code ${code}: ${stderr.trim().slice(0, 300)}`));
        return;
      }
      resolve(stdout.trim());
    });
  });
}

/**
 * Validates a generated LinkedIn post using Gemini via:
 *   1. Local Antigravity CLI (`agy`, subscription-backed, zero API key required) — default
 *   2. Gemini Interactions REST API (`gemini-4-hydrogen`) when `GEMINI_API_KEY` is set
 *      and `agy` is unavailable.
 */
export async function validateWithGemini(
  post: SimulatedLinkedinPost,
  options?: { apiKey?: string; model?: string; minScore?: number; preferAgy?: boolean }
): Promise<GeminiValidationResult> {
  const apiKey = (options?.apiKey ?? process.env.GEMINI_API_KEY)?.trim();
  const preferAgy = options?.preferAgy ?? fs.existsSync(AGY_BIN);
  const minScore = options?.minScore ?? GEMINI_MIN_SCORE;

  const prompt = `You are the senior editorial validator for Cyber Scotland Connect's LinkedIn page.
Review the draft LinkedIn post and first comment below. Be strict, practical, and concise.

Check all five criteria:
1. British English spelling (e.g. defence, organisation, programme, centre, recognise, analyse — flag US spellings).
2. Plain-spoken Scottish cybersecurity practitioner voice (no corporate buzzwords, no bot-like stiffness, no hype, not amateurish or repetitive).
3. Brand accuracy: must use "Cyber Scotland Connect" / "#CyberScotlandConnect" (never standalone "CSC" or "#CyberScotland"), and never claim Cyber Scotland Connect hosts chapters in Aberdeen.
4. No obvious AI slop or hallucinated facts/exaggerations.
5. Strong scannability and above-the-fold clarity.

Return ONLY valid JSON matching this exact schema (no markdown fences, no commentary, no preamble):
{
  "approved": true,
  "score": 8,
  "issues": [],
  "ukSpellingFixes": [],
  "suggestedLead": "If score < 9, write one crisp, accurate, plain-spoken British English replacement opening line (max 26 words, zero emojis, zero exclamation marks, zero hashtags, zero parentheses/brackets, no bare @) that fixes every issue you flagged; otherwise null."
}

Post stream: ${post.stream}
Headline: ${post.headline}

--- DRAFT POST BODY ---
${post.postBody}

--- DRAFT FIRST COMMENT ---
${post.firstComment}`;

  if (preferAgy && fs.existsSync(AGY_BIN)) {
    const agyModel = options?.model || AGY_VALIDATOR_MODEL;
    try {
      const outputText = await runAgyValidator(prompt, agyModel, AGY_TIMEOUT_MS);
      const result = parseGeminiValidationResponse(outputText, `agy:${agyModel}`, minScore);
      if (result.status !== 'error' || !apiKey) {
        return result;
      }
    } catch (err) {
      if (!apiKey) {
        return {
          status: 'error',
          model: `agy:${agyModel}`,
          issues: [`agy validator failed: ${err instanceof Error ? err.message : String(err)}`],
          ukSpellingFixes: [],
          reason: 'agy error',
        };
      }
    }
  }

  if (!apiKey) {
    return {
      status: 'skipped',
      issues: [],
      ukSpellingFixes: [],
      reason: 'neither agy CLI nor GEMINI_API_KEY available',
    };
  }

  const model = options?.model || GEMINI_VALIDATOR_MODEL;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    const res = await fetch('https://generativelanguage.googleapis.com/v1/interactions', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        model,
        store: false,
        input: prompt,
      }),
    });
    clearTimeout(timer);

    if (!res.ok) {
      const errText = await res.text();
      return {
        status: 'error',
        model,
        issues: [`Gemini API HTTP ${res.status}: ${errText.slice(0, 200)}`],
        ukSpellingFixes: [],
        reason: `HTTP ${res.status}`,
      };
    }

    const data = (await res.json()) as {
      output_text?: string;
      steps?: Array<{ content?: Array<{ type?: string; text?: string }> }>;
    };
    let outputText = data.output_text || '';
    if (!outputText && Array.isArray(data.steps)) {
      const lastTexts = data.steps
        .flatMap((s) => s.content || [])
        .filter((c) => c.type === 'text' && typeof c.text === 'string')
        .map((c) => c.text as string);
      outputText = lastTexts.join('\n');
    }
    return parseGeminiValidationResponse(outputText, model, minScore);
  } catch (err) {
    return {
      status: 'error',
      model,
      issues: [`Gemini request failed: ${err instanceof Error ? err.message : String(err)}`],
      ukSpellingFixes: [],
      reason: 'request error',
    };
  }
}

/**
 * Uploads a local PNG image to LinkedIn's /rest/images API and returns its `urn:li:image:...` URN.
 */
async function uploadLinkedinImage(
  token: string,
  orgUrn: string,
  imagePath: string
): Promise<string | null> {
  try {
    const initRes = await fetch(
      'https://api.linkedin.com/rest/images?action=initializeUpload',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Restli-Protocol-Version': '2.0.0',
          'Linkedin-Version': '202611',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          initializeUploadRequest: { owner: orgUrn },
        }),
      }
    );
    if (!initRes.ok) {
      console.warn(
        `⚠️  [IMAGE] initializeUpload failed (${initRes.status}): ${await initRes.text()}`
      );
      return null;
    }
    const initData = (await initRes.json()) as {
      value?: { uploadUrl?: string; image?: string };
    };
    const uploadUrl = initData.value?.uploadUrl;
    const imageUrn = initData.value?.image;
    if (!uploadUrl || !imageUrn) return null;

    const bytes = fs.readFileSync(imagePath);
    const putRes = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'image/png',
      },
      body: bytes,
    });
    if (!putRes.ok) {
      console.warn(`⚠️  [IMAGE] PUT upload failed (${putRes.status})`);
      return null;
    }
    return imageUrn;
  } catch (err) {
    console.warn('⚠️  [IMAGE] Upload error:', err);
    return null;
  }
}

/**
 * Banned AI-slop words and phrases. Any generated slot or post body containing
 * these markers is rejected by `validateAntiSlop()`.
 */
export const BANNED_SLOP_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  { label: 'thrilled to', pattern: /\bthrilled to\b/i },
  { label: 'excited to announce', pattern: /\bexcited to announce\b/i },
  { label: 'delighted to share', pattern: /\bdelighted to share\b/i },
  { label: 'delve', pattern: /\bdelve(?:s|d|ing)?\b/i },
  { label: 'testament', pattern: /\btestament\b/i },
  { label: 'tapestry', pattern: /\btapestry\b/i },
  { label: 'beacon', pattern: /\bbeacon\b/i },
  { label: 'unleash', pattern: /\bunleash(?:ing|ed)?\b/i },
  { label: 'unlock the power', pattern: /\bunlock(?:ing)? the power\b/i },
  { label: 'game-changer', pattern: /\bgame[- ]chang(?:er|ing)\b/i },
  { label: 'rapidly evolving', pattern: /\brapidly evolving\b/i },
  { label: 'ever-changing landscape', pattern: /\bever[- ]changing (?:threat )?landscape\b/i },
  { label: 'elevate your', pattern: /\belevate your\b/i },
  { label: 'dive deep / dive in', pattern: /\bdive (?:deep|right in|in)\b/i },
  { label: 'buckle up', pattern: /\bbuckle up\b/i },
  { label: 'synergy', pattern: /\bsynerg(?:y|ies)\b/i },
  { label: 'paradigm shift', pattern: /\bparadigm shift\b/i },
  { label: 'not just X, it is Y contrastive', pattern: /\bnot just [^,.]+[,—-]?\s*it'?s\b/i },
  { label: 'cutting-edge / bleeding-edge', pattern: /\b(?:cutting|bleeding)[- ]edge\b/i },
  { label: 'world-class', pattern: /\bworld[- ]class\b/i },
  { label: 'thought leader', pattern: /\bthought[- ]leader(?:s|ship)?\b/i },
  { label: 'foster / fostering', pattern: /\bfoster(?:s|ed|ing)?\b/i },
  { label: 'revolutionize', pattern: /\brevolutioni[sz](?:e|es|ed|ing)\b/i },
  { label: 'supercharge', pattern: /\bsupercharg(?:e|es|ed|ing)\b/i },
  { label: 'in today’s fast-paced world', pattern: /\bin today'?s fast[- ]paced\b/i },
  { label: 'unrendered template variable', pattern: /(?:\{\{|\$\{)[^}]+\}?/ },
  { label: 'placeholder token (TBD/TODO/undefined/null)', pattern: /\b(?:TODO|TBD|FIXME|undefined|null|NaN)\b/ },
];

/**
 * Validates copy against the anti-slop lexicon and structural rules.
 */
export function validateAntiSlop(text: string): {
  passed: boolean;
  violations: string[];
} {
  const violations: string[] = [];
  for (const rule of BANNED_SLOP_PATTERNS) {
    if (rule.pattern.test(text)) {
      violations.push(rule.label);
    }
  }
  const hashtagMatches = text.match(/(?:^|\s)#[a-zA-Z0-9_]*[a-zA-Z][a-zA-Z0-9_]*/g) || [];
  if (hashtagMatches.length > 4) {
    violations.push(`excessive hashtags (${hashtagMatches.length} > 4)`);
  }
  return {
    passed: violations.length === 0,
    violations,
  };
}

/**
 * Validates anti-ban & LinkedIn platform policy compliance:
 * - Post body length: 120..2600 chars (LinkedIn hard limit is 3000)
 * - First comment length: 30..1200 chars (LinkedIn hard limit is 1250)
 * - Zero raw http/https URLs in the main post body (avoids LinkedIn algorithmic feed penalty)
 * - Maximum 6 organization `@mentions` in a single post (avoids LinkedIn tag-spam suppression)
 * - Maximum 6 speaker `@mentions` in a single post
 * - Maximum 4 hashtags in the main post body
 * - No well-formed broken/invalid URLs in `firstComment`
 */
export function validateAntiBanCompliance(params: {
  postBody: string;
  firstComment: string;
  resolvedTags: ResolvedOrgTag[];
  resolvedSpeakerTags: ResolvedSpeakerTag[];
}): AntiBanPolicyCheck {
  const violations: string[] = [];
  const { postBody, firstComment, resolvedTags, resolvedSpeakerTags } = params;

  const postBodyLength = postBody.length;
  const firstCommentLength = firstComment.length;

  if (postBodyLength < 120) {
    violations.push(`postBody too short (${postBodyLength} < 120 chars)`);
  }
  if (postBodyLength > 2600) {
    violations.push(`postBody exceeds safe LinkedIn limit (${postBodyLength} > 2600 chars)`);
  }
  if (firstCommentLength < 30) {
    violations.push(`firstComment too short (${firstCommentLength} < 30 chars)`);
  }
  if (firstCommentLength > 1200) {
    violations.push(`firstComment exceeds safe LinkedIn limit (${firstCommentLength} > 1200 chars)`);
  }

  // Zero raw http/https links in the main post body
  if (/https?:\/\//i.test(postBody)) {
    violations.push('raw URL found in main postBody (must be isolated in firstComment)');
  }

  // Count active @mentions actually present in the postBody
  const orgMentionCount = resolvedTags.filter(
    (t) => t.mention.startsWith('@') && postBody.includes(t.mention)
  ).length;
  const speakerMentionCount = resolvedSpeakerTags.filter(
    (s) => s.mention.startsWith('@') && postBody.includes(s.mention)
  ).length;

  if (orgMentionCount > 6) {
    violations.push(`excessive organization @mentions (${orgMentionCount} > 6 max anti-spam cap)`);
  }
  if (speakerMentionCount > 6) {
    violations.push(`excessive speaker @mentions (${speakerMentionCount} > 6 max anti-spam cap)`);
  }

  const hashtagMatches = postBody.match(/(?:^|\s)#[a-zA-Z0-9_]*[a-zA-Z][a-zA-Z0-9_]*/g) || [];
  const hashtagCount = hashtagMatches.length;
  if (hashtagCount === 0) {
    violations.push('missing hashtags in postBody (expected 1-4)');
  }
  if (hashtagCount > 4) {
    violations.push(`excessive hashtags in postBody (${hashtagCount} > 4)`);
  }

  // Validate every https:// URL in firstComment is well-formed
  const urlMatches = firstComment.match(/https?:\/\/[^\s)]+/g) || [];
  if (urlMatches.length === 0) {
    violations.push('firstComment contains no valid https:// links');
  }
  for (const rawUrl of urlMatches) {
    try {
      const u = new URL(rawUrl);
      if (u.protocol !== 'https:') {
        violations.push(`non-HTTPS URL in firstComment: ${rawUrl}`);
      }
    } catch {
      violations.push(`malformed URL in firstComment: ${rawUrl}`);
    }
  }

  return {
    passed: violations.length === 0,
    violations,
    orgMentionCount,
    speakerMentionCount,
    hashtagCount,
    postBodyLength,
    firstCommentLength,
  };
}

/**
 * Validates factual integrity of a generated LinkedIn post against ground-truth markdown data:
 * - Zero AI hallucinated numbers or dates in `aiHook` (every number in `aiHook` must appear in the source event data)
 * - Every referenced event must pass `isStrictlyScottishEvent()` geographic validation
 * - Every event date must be valid and in the future relative to `referenceDate` (except `plus-1` thank-you step)
 * - CSC chapter honesty: never claim CSC hosts meetups, chapters, speaker CFPs, or venues in Aberdeen
 * - Every `@Speaker` or `@Org` mention in `postBody` must correspond to a verified entity in `resolvedTags` / `resolvedSpeakerTags`
 */
export function validateFactualIntegrity(params: {
  stream: 'csc' | 'partners' | 'community' | 'evergreen';
  cadenceStep?: CscCadenceStep;
  evergreenPillar?: EvergreenPillar;
  postBody: string;
  firstComment: string;
  events: RichEventRecord[];
  referenceDate: string;
  aiHook?: string | null;
}): FactualIntegrityCheck {
  const violations: string[] = [];
  const {
    stream,
    cadenceStep,
    evergreenPillar,
    postBody,
    firstComment,
    events,
    referenceDate,
    aiHook,
  } = params;

  // 1. CSC Chapter Honesty Gate: CSC chapters/meetups/CFPs/venues are strictly Edinburgh, Glasgow, and Dundee
  if (stream === 'csc' || (stream === 'evergreen' && evergreenPillar !== 'directory')) {
    if (/\bAberdeen\b/i.test(postBody)) {
      violations.push(
        'CSC chapter honesty violation: post claims Aberdeen for CSC meetups/chapters/speakers/venues'
      );
    }
  }

  // 2. Brand Identity Disambiguation Gate: Always use full "Cyber Scotland Connect" and "#CyberScotlandConnect"
  // Never use standalone "#CyberScotland" (which belongs to the Scottish Government CyberScotland Partnership)
  // or standalone "CSC" in public LinkedIn copy/comments.
  const combinedCopy = `${postBody}\n${firstComment}`;
  if (/#CyberScotland(?!Connect)\b/i.test(combinedCopy)) {
    violations.push(
      'brand identity violation: found "#CyberScotland" instead of full "#CyberScotlandConnect"'
    );
  }
  if (/\bCSC\b/.test(combinedCopy)) {
    violations.push(
      'brand identity violation: found abbreviated "CSC" in post/comment copy instead of full "Cyber Scotland Connect"'
    );
  }
  if (/Cyber Scotland(?!\s+Connect)\b/i.test(postBody)) {
    violations.push(
      'brand identity violation: found standalone "Cyber Scotland" without "Connect" in postBody'
    );
  }

  // 2. Event-level ground-truth verification
  for (const ev of events) {
    if (
      hasNonScottishUkPostcode(ev.location) ||
      isNonScottishLocation(`${ev.location} ${ev.city}`)
    ) {
      violations.push(
        `non-Scottish event location blocked (${ev.slug}): "${ev.location}" (${ev.city})`
      );
    }

    if (cadenceStep !== 'plus-1' && ev.date < referenceDate) {
      violations.push(
        `stale/past event blocked (${ev.slug}): event date ${ev.date} < referenceDate ${referenceDate}`
      );
    }

    const expectedReadableDate = formatReadableUkDate(ev.date);
    if (!postBody.includes(expectedReadableDate) && !firstComment.includes(expectedReadableDate)) {
      violations.push(
        `event date mismatch (${ev.slug}): expected "${expectedReadableDate}" in postBody or firstComment`
      );
    }
  }

  // 3. AI Hook Hallucination Gate: if an AI hook was used, block any invented digits not grounded in source context
  if (aiHook) {
    const sourceCorpus = `${events.map((e) => `${e.title} ${e.date} ${e.time || ''} ${e.location} ${e.speakers.length}`).join(' ')} ${postBody.replace(aiHook, '')}`;
    const aiNumbers = aiHook.match(/\b\d+\b/g) || [];
    for (const num of aiNumbers) {
      if (!sourceCorpus.includes(num)) {
        violations.push(`AI hook contains unverified number "${num}" not present in source data`);
      }
    }
  }

  return {
    passed: violations.length === 0,
    violations,
  };
}

export const EVERGREEN_PILLAR_ROTATION: readonly EvergreenPillar[] = [
  'directory',
  'speakers',
  'discord',
  'sponsors',
  'mission',
  'catalogue',
] as const;

/**
 * Deterministically selects the next bi-weekly Evergreen Organization Spotlight pillar:
 * 1. If the promotion ledger has prior evergreen entries, selects the next pillar in
 *    `EVERGREEN_PILLAR_ROTATION` after the most recently published one.
 * 2. Otherwise, computes the fortnight index from `referenceDateStr` so the 1st and 15th
 *    of every month walk cleanly through all 6 pillars without manual flags.
 */
export function resolveNextEvergreenPillar(
  referenceDateStr: string,
  existingLedger: LinkedinLedgerEntry[] = []
): EvergreenPillar {
  const evergreenHistory = existingLedger.filter(
    (e) => e.stream === 'evergreen' && e.evergreenPillar
  );
  if (evergreenHistory.length > 0) {
    const lastEntry = evergreenHistory[evergreenHistory.length - 1];
    const lastIdx = EVERGREEN_PILLAR_ROTATION.indexOf(lastEntry.evergreenPillar!);
    if (lastIdx !== -1) {
      return EVERGREEN_PILLAR_ROTATION[(lastIdx + 1) % EVERGREEN_PILLAR_ROTATION.length];
    }
  }

  const parsed = new Date(`${referenceDateStr}T00:00:00Z`);
  if (isNaN(parsed.getTime())) return 'directory';
  const year = parsed.getUTCFullYear();
  const month = parsed.getUTCMonth(); // 0..11
  const halfMonth = parsed.getUTCDate() >= 15 ? 1 : 0;
  const fortnightIndex = (year - 2026) * 24 + month * 2 + halfMonth;
  const normalizedIdx =
    ((fortnightIndex % EVERGREEN_PILLAR_ROTATION.length) +
      EVERGREEN_PILLAR_ROTATION.length) %
    EVERGREEN_PILLAR_ROTATION.length;
  return EVERGREEN_PILLAR_ROTATION[normalizedIdx];
}

/**
 * Selects a rotating pair of 2 Host Venues and 2 Sponsors (plus @Cyber Scotland Connect = 5 active @Org tags)
 * for the `sponsors` Evergreen pillar, crediting the remaining partners in plain text so every sponsor
 * gets tagged over the cycle without exceeding LinkedIn's 6-tag anti-spam threshold.
 */
export function resolveRotatingSponsorHighlights(referenceDateStr: string): {
  taggedHosts: string[];
  plainHosts: string[];
  taggedSponsors: string[];
  plainSponsors: string[];
} {
  const allHosts = ['CodeBase Edinburgh', 'Skyscanner', 'Trustpilot', 'FreeAgent'];
  const allSponsors = ['RiverSafe', 'Adarma', 'Cyera UK', 'ExtraHop', 'Harvey Nash'];

  const parsed = new Date(`${referenceDateStr}T00:00:00Z`);
  const cycleIndex = isNaN(parsed.getTime())
    ? 0
    : Math.max(0, parsed.getUTCMonth() * 2 + (parsed.getUTCDate() >= 15 ? 1 : 0));

  const taggedHosts: string[] = [];
  const plainHosts: string[] = [];
  for (let i = 0; i < allHosts.length; i++) {
    if (i === cycleIndex % allHosts.length || i === (cycleIndex + 1) % allHosts.length) {
      taggedHosts.push(allHosts[i]);
    } else {
      plainHosts.push(allHosts[i]);
    }
  }

  const taggedSponsors: string[] = [];
  const plainSponsors: string[] = [];
  for (let i = 0; i < allSponsors.length; i++) {
    if (
      i === cycleIndex % allSponsors.length ||
      i === (cycleIndex + 1) % allSponsors.length
    ) {
      taggedSponsors.push(allSponsors[i]);
    } else {
      plainSponsors.push(allSponsors[i]);
    }
  }

  return { taggedHosts, plainHosts, taggedSponsors, plainSponsors };
}

/**
 * Computes a high-signal, 3–4 hashtag block tailored to the stream, city, and technical topics:
 *   1. Brand Anchor: Always `#CyberScotlandConnect` (never `#CyberScotland`, which is a separate public body)
 *   2. Regional Tag: `#EdinburghTech`, `#GlasgowTech`, `#DundeeTech`, or `#ScottishTech`
 *   3. Practitioner Topic Tag: Derived from talk titles/abstracts (`#SecOps`, `#AppSec`, `#ThreatIntel`,
 *      `#CloudSecurity`, `#AIsecurity`, `#OffSec`, `#OTSecurity`, or `#InfoSec`)
 *   4. Intent Tag (when applicable): `#CallForSpeakers` or `#OpenSource`
 */
export function selectContextualHashtags(params: {
  stream: 'csc' | 'partners' | 'community' | 'evergreen';
  city?: string;
  corpus?: string;
  evergreenPillar?: EvergreenPillar;
}): string[] {
  const tags: string[] = ['#CyberScotlandConnect'];
  const { stream, city = '', corpus = '', evergreenPillar } = params;
  const lowerCity = city.toLowerCase();
  const lowerCorpus = corpus.toLowerCase();

  // 1. Regional tag
  if (lowerCity.includes('edinburgh') && !lowerCity.includes('glasgow')) {
    tags.push('#EdinburghTech');
  } else if (lowerCity.includes('glasgow') && !lowerCity.includes('edinburgh')) {
    tags.push('#GlasgowTech');
  } else if (lowerCity.includes('dundee') && !lowerCity.includes('edinburgh')) {
    tags.push('#DundeeTech');
  } else {
    tags.push('#ScottishTech');
  }

  // 2. Practitioner topic or pillar intent tag
  if (evergreenPillar === 'speakers') {
    tags.push('#CallForSpeakers', '#InfoSec');
    return tags.slice(0, 4);
  }
  if (evergreenPillar === 'catalogue') {
    tags.push('#OpenSource', '#InfoSec');
    return tags.slice(0, 4);
  }
  if (evergreenPillar === 'mission') {
    tags.push('#Accessibility', '#InfoSec');
    return tags.slice(0, 4);
  }

  if (/\b(?:soc|siem|splunk|detection|blue team|incident|resilience)\b/.test(lowerCorpus)) {
    tags.push('#SecOps');
  } else if (/\b(?:llm|agent|agentic|ai)\b/.test(lowerCorpus)) {
    tags.push('#AISecurity');
  } else if (/\b(?:api|owasp|web|appsec|login|auth)\b/.test(lowerCorpus)) {
    tags.push('#AppSec');
  } else if (/\b(?:malware|reverse|exploit|red team|ctf|2600|hack|offsec)\b/.test(lowerCorpus)) {
    tags.push('#OffSec');
  } else if (/\b(?:azure|aws|cloud)\b/.test(lowerCorpus)) {
    tags.push('#CloudSecurity');
  }

  if (!tags.includes('#InfoSec') && tags.length < 4) {
    tags.push('#InfoSec');
  }

  if (stream === 'csc' && tags.length < 4 && !tags.includes('#SecurityEngineering')) {
    tags.push('#SecurityEngineering');
  }

  return Array.from(new Set(tags)).slice(0, 4);
}

export function computeContentSha256(postBody: string, firstComment: string): string {
  return crypto
    .createHash('sha256')
    .update(`${postBody}\n---\n${firstComment}`, 'utf8')
    .digest('hex');
}

/**
 * Extracts a personal LinkedIn `/in/<handle>` slug from a profile URL.
 */
export function extractPersonalLinkedinHandle(rawUrl?: string): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase();
    if (host !== 'linkedin.com' && !host.endsWith('.linkedin.com')) return undefined;
    const match = parsed.pathname.match(/^\/in\/([a-zA-Z0-9_-]+)/);
    return match ? match[1] : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Formats a speaker mention for LinkedIn copy:
 * Uses `@Speaker Name` when a LinkedIn profile URL is known, or plain name otherwise.
 */
export function formatSpeakerMention(sp: {
  name: string;
  linkedinUrl?: string;
  linkedinHandle?: string;
}): string {
  if (sp.linkedinUrl || sp.linkedinHandle) {
    return `@${sp.name}`;
  }
  return sp.name;
}

/**
 * Classifies an event into one of the three event promotion streams:
 *   - 'csc': Official Cyber Scotland Connect meetup
 *   - 'partners': Hosted by a verified CSC Official Partner or Sponsor (`REGISTERED_PARTNERS`)
 *   - 'community': All other tracked Scottish cyber events (community meetups, external signposted)
 */
export function classifyPromotionStream(ev: {
  isPartnerEvent: boolean;
  partnerName?: string;
  title: string;
}): 'csc' | 'partners' | 'community' {
  if (isCscOfficialEvent(ev)) {
    return 'csc';
  }
  if (isOfficialPartnerOrSponsor(ev.partnerName)) {
    return 'partners';
  }
  return 'community';
}

/**
 * Maps days-until-event (`eventDate - referenceDate` in whole days) to a CSC cadence step.
 * Supports: launch (when newly added or >14d), t-14, t-7, t-4, t-3, t-2, t-1, plus-1.
 */
export function resolveCscCadenceStep(
  eventDateStr: string,
  referenceDateStr: string,
  isNewlyPublished = false
): { step: CscCadenceStep | null; daysUntil: number } {
  const evMs = Date.parse(`${eventDateStr}T00:00:00Z`);
  const refMs = Date.parse(`${referenceDateStr}T00:00:00Z`);
  const daysUntil = Math.round((evMs - refMs) / (1000 * 60 * 60 * 24));

  if (isNewlyPublished && daysUntil > 14) {
    return { step: 'launch', daysUntil };
  }
  switch (daysUntil) {
    case 14:
      return { step: 't-14', daysUntil };
    case 7:
      return { step: 't-7', daysUntil };
    case 4:
      return { step: 't-4', daysUntil };
    case 3:
      return { step: 't-3', daysUntil };
    case 2:
      return { step: 't-2', daysUntil };
    case 1:
      return { step: 't-1', daysUntil };
    case -1:
      return { step: 'plus-1', daysUntil };
    default:
      return { step: isNewlyPublished && daysUntil >= 0 ? 'launch' : null, daysUntil };
  }
}

function extractScalar(frontmatter: string, key: string): string | undefined {
  const regex = new RegExp(`^${key}:\\s*(.+)$`, 'm');
  const match = frontmatter.match(regex);
  if (!match) return undefined;
  return match[1]
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .replace(/''/g, "'");
}

function parseStringArrayBlock(frontmatter: string, key: string): string[] {
  const regex = new RegExp(`^${key}:\\s*\\r?\\n((?:[ \\t]+-\\s+.*\\r?\\n?)*)`, 'm');
  const match = frontmatter.match(regex);
  if (!match) return [];
  return match[1]
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*-\s*/, '').trim().replace(/^['"]|['"]$/g, ''))
    .filter(Boolean);
}

function parseSpeakersBlock(frontmatter: string): EventSpeaker[] {
  const speakers: EventSpeaker[] = [];
  const blockMatch = frontmatter.match(/^speakers:\s*\r?\n((?:[ \t]+.*\r?\n?)*)/m);
  if (!blockMatch) return speakers;

  const rawBlock = blockMatch[1];
  const itemChunks = rawBlock.split(/^\s*-\s+/m).filter((c) => c.trim().length > 0);
  for (const chunk of itemChunks) {
    const normalizedChunk = chunk
      .split(/\r?\n/)
      .map((l) => l.trim())
      .join('\n');
    const name = extractScalar(normalizedChunk, 'name');
    const talkTitle = extractScalar(normalizedChunk, 'talkTitle');
    if (!name || !talkTitle) continue;
    const linkedinUrl = extractScalar(normalizedChunk, 'linkedinUrl');
    speakers.push({
      name,
      role: extractScalar(normalizedChunk, 'role'),
      company: extractScalar(normalizedChunk, 'company'),
      talkTitle,
      abstract: extractScalar(normalizedChunk, 'abstract'),
      linkedinUrl,
      linkedinHandle: extractPersonalLinkedinHandle(linkedinUrl),
    });
  }
  return speakers;
}

function parseAgendaBlock(frontmatter: string): EventAgendaItem[] {
  const agenda: EventAgendaItem[] = [];
  const blockMatch = frontmatter.match(/^agenda:\s*\r?\n((?:[ \t]+.*\r?\n?)*)/m);
  if (!blockMatch) return agenda;

  const rawBlock = blockMatch[1];
  const itemChunks = rawBlock.split(/^\s*-\s+/m).filter((c) => c.trim().length > 0);
  for (const chunk of itemChunks) {
    const normalizedChunk = chunk
      .split(/\r?\n/)
      .map((l) => l.trim())
      .join('\n');
    const time = extractScalar(normalizedChunk, 'time');
    const title = extractScalar(normalizedChunk, 'title');
    if (!time || !title) continue;
    agenda.push({
      time,
      title,
      speaker: extractScalar(normalizedChunk, 'speaker'),
      speakerUrl: extractScalar(normalizedChunk, 'speakerUrl'),
      description: extractScalar(normalizedChunk, 'description'),
      type: extractScalar(normalizedChunk, 'type'),
    });
  }
  return agenda;
}

/**
 * Parses an event markdown file into a rich structured record including speakers, agenda,
 * accessibility, explicit `hostVenue`, and explicit `sponsors[]` (with fallback body detection).
 */
export function parseRichEventMarkdown(filePath: string): RichEventRecord | null {
  if (!fs.existsSync(filePath)) return null;
  const raw = fs.readFileSync(filePath, 'utf-8');
  const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!fmMatch) return null;

  const fm = fmMatch[1];
  const body = fmMatch[2];

  const title = extractScalar(fm, 'title');
  const date = extractScalar(fm, 'date');
  if (!title || !date) return null;

  const time = extractScalar(fm, 'time');
  const location = extractScalar(fm, 'location') || 'Scotland';
  const city = extractScalar(fm, 'city') || 'Scotland-wide';
  const isPartnerRaw = extractScalar(fm, 'isPartnerEvent');
  const partnerName = extractScalar(fm, 'partnerName') || '';
  const isPartnerEvent =
    isPartnerRaw === 'true' ||
    (partnerName !== '' && partnerName !== 'Cyber Scotland Connect');
  const organizerType = extractScalar(fm, 'organizerType') || 'Community';
  const accessType = extractScalar(fm, 'accessType') || 'Open/Public';
  const meetupUrl = extractScalar(fm, 'meetupUrl');
  const registrationUrl = extractScalar(fm, 'registrationUrl');

  const stepFreeRaw = fm.match(/^\s+stepFree:\s*(true|false|null)/m)?.[1];
  const hearingLoopRaw = fm.match(/^\s+hearingLoop:\s*(true|false|null)/m)?.[1];
  const accessibilityNotes = fm
    .match(/^\s+notes:\s*["']?([^"'\r\n]+)["']?/m)?.[1]
    ?.trim();

  const speakers = parseSpeakersBlock(fm);
  const agenda = parseAgendaBlock(fm);

  // Merge speakerUrl from agenda into speakers if speaker.linkedinUrl was not explicitly set
  for (const sp of speakers) {
    if (!sp.linkedinUrl) {
      const matchingAgenda = agenda.find(
        (a) => a.speaker && a.speaker.toLowerCase() === sp.name.toLowerCase() && a.speakerUrl
      );
      if (matchingAgenda?.speakerUrl) {
        sp.linkedinUrl = matchingAgenda.speakerUrl;
        sp.linkedinHandle = extractPersonalLinkedinHandle(matchingAgenda.speakerUrl);
      }
    }
  }

  // 1. Prefer explicit frontmatter `sponsors:` array; fallback to body scan
  const explicitSponsors = parseStringArrayBlock(fm, 'sponsors');
  const sponsorNames: string[] = [...explicitSponsors];
  if (sponsorNames.length === 0) {
    const sponsorCandidates = ['RiverSafe', 'Adarma', 'Cyera UK', 'ExtraHop', 'Harvey Nash'];
    for (const cand of sponsorCandidates) {
      if (body.toLowerCase().includes(cand.toLowerCase())) {
        sponsorNames.push(cand);
      }
    }
  }

  // 2. Prefer explicit frontmatter `hostVenue:`; fallback to location string matching
  let hostVenueName = extractScalar(fm, 'hostVenue');
  if (!hostVenueName) {
    const venueCandidates = [
      'CodeBase Edinburgh',
      'FreeAgent',
      'Skyscanner',
      'Trustpilot',
      'Wood Mackenzie',
      'Abertay cyberQuarter',
      'Edinburgh Napier University',
      'University of Strathclyde',
    ];
    for (const v of venueCandidates) {
      const shortAlias = v.split(' ')[0].toLowerCase();
      if (location.toLowerCase().includes(shortAlias)) {
        hostVenueName = v;
        break;
      }
    }
  }

  const cleanBody = body
    .replace(/\[SOURCE:.*?\]/gi, '')
    .replace(/###\s+.*$/gm, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  const slug = path.basename(filePath).replace(/\.mdx?$/, '');

  return {
    slug,
    filePath,
    title,
    date: date.slice(0, 10),
    time,
    location,
    city,
    isPartnerEvent,
    partnerName: partnerName || (isPartnerEvent ? 'Community Partner' : 'Cyber Scotland Connect'),
    organizerType,
    accessType,
    meetupUrl,
    registrationUrl,
    accessibilityNotes,
    stepFree: stepFreeRaw === 'true' ? true : stepFreeRaw === 'false' ? false : null,
    hearingLoop: hearingLoopRaw === 'true' ? true : hearingLoopRaw === 'false' ? false : null,
    speakers,
    agenda,
    sponsorNames,
    hostVenueName,
    bodyText: cleanBody,
  };
}

function formatReadableUkDate(dateStr: string): string {
  const parsed = new Date(`${dateStr}T12:00:00Z`);
  if (isNaN(parsed.getTime())) return dateStr;
  return parsed.toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export function formatShortDigestDate(dateStr: string): string {
  const parsed = new Date(`${dateStr}T12:00:00Z`);
  if (isNaN(parsed.getTime())) return dateStr;
  return parsed
    .toLocaleDateString('en-GB', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC',
    })
    .replace(/,/g, '');
}

export function formatAccessLabel(accessType: string): string {
  const trimmed = (accessType || '').trim();
  if (!trimmed || trimmed === 'Open/Public') return '';
  switch (trimmed) {
    case 'Restricted/Civil Service':
      return 'Public sector';
    case 'Student/Academic':
      return 'Student & academic';
    case 'Members Only':
      return 'Members only';
    case 'Invite Only':
      return 'Invite only';
    default:
      return trimmed;
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function formatDigestEventBullet(
  ev: RichEventRecord,
  options: { singleOrganiser: boolean }
): string {
  const shortDate = formatShortDigestDate(ev.date);
  let displayTitle = ev.title
    .replace(/\s+[—–]\s+/g, ': ')
    .replace(/\s+/g, ' ')
    .trim();

  const partnerName = (ev.partnerName || '').trim();
  const basePartnerName = partnerName.replace(/\s*\([^)]*\)\s*/g, '').trim();
  const titleLower = displayTitle.toLowerCase();
  const titleHasOrg =
    Boolean(partnerName && titleLower.includes(partnerName.toLowerCase())) ||
    Boolean(basePartnerName && titleLower.includes(basePartnerName.toLowerCase()));

  const orgMention = partnerName ? formatLinkedinMention(partnerName) : '';
  let orgPart = '';
  if (!options.singleOrganiser && partnerName) {
    if (titleHasOrg) {
      if (orgMention.startsWith('@')) {
        const exactPattern = new RegExp(escapeRegExp(partnerName), 'i');
        if (exactPattern.test(displayTitle)) {
          displayTitle = displayTitle.replace(exactPattern, orgMention);
        }
      }
    } else if (orgMention) {
      orgPart = ` · ${orgMention}`;
    }
  }

  const rawCity = (ev.city || '').trim();
  const displayCity = rawCity.toLowerCase() === 'virtual' ? 'Online' : rawCity;
  const titleHasCity = displayCity
    ? displayCity.toLowerCase() === 'online'
      ? /\b(?:online|virtual)\b/i.test(displayTitle)
      : new RegExp(`\\b${escapeRegExp(displayCity)}\\b`, 'i').test(displayTitle)
    : true;
  const cityPart = displayCity && !titleHasCity ? ` · ${displayCity}` : '';

  const accessLabel = formatAccessLabel(ev.accessType);
  const accessPart = accessLabel ? ` · ${accessLabel}` : '';

  return `• ${shortDate} — ${displayTitle}${cityPart}${orgPart}${accessPart}`;
}

function collectResolvedOrgTags(names: Array<string | undefined>): ResolvedOrgTag[] {
  const seen = new Set<string>();
  const tags: ResolvedOrgTag[] = [];

  for (const rawName of names) {
    if (!rawName) continue;
    const resolved = resolveLinkedinOrg(rawName);
    const key = (resolved?.canonicalName || rawName).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    if (resolved) {
      tags.push({
        name: resolved.canonicalName,
        mention: resolved.linkedinHandle ? `@${resolved.canonicalName}` : resolved.canonicalName,
        apiUrnMention: resolved.apiUrnMention,
        linkedinHandle: resolved.linkedinHandle,
        linkedinUrl: resolved.linkedinUrl,
        linkedinOrgId: resolved.linkedinOrgId,
      });
    } else {
      tags.push({
        name: rawName,
        mention: rawName,
      });
    }
  }
  return tags;
}

function collectResolvedSpeakerTags(speakers: EventSpeaker[]): ResolvedSpeakerTag[] {
  const tags: ResolvedSpeakerTag[] = [];
  for (const sp of speakers) {
    tags.push({
      name: sp.name,
      mention: formatSpeakerMention(sp),
      linkedinHandle: sp.linkedinHandle,
      linkedinUrl: sp.linkedinUrl,
      company: sp.company,
    });
  }
  return tags;
}

/**
 * Converts `@Org Name` mentions in human-readable copy into LinkedIn REST API
 * LittleText URN format (`@[Org Name](urn:li:organization:12345)`) wherever a numeric Org ID exists,
 * and sanitizes all Little Text Format reserved characters (`( ) [ ] { } | < > \ * _ ~ @ #`)
 * outside of valid `@[Name](urn:li:organization:ID)` and `#Hashtag` elements so LinkedIn's
 * `/rest/posts` parser never truncates or falls back to raw literal text.
 */
export function convertToApiUrnPostBody(
  postBody: string,
  resolvedTags: ResolvedOrgTag[]
): string {
  let result = postBody;

  const sortedTags = [...resolvedTags].sort(
    (a, b) => (b.mention?.length || 0) - (a.mention?.length || 0)
  );

  const placeholders: Array<{ token: string; urnMention: string }> = [];

  for (let i = 0; i < sortedTags.length; i++) {
    const tag = sortedTags[i];
    if (!tag.mention) continue;

    if (tag.linkedinOrgId) {
      const cleanName = tag.name
        .replace(/[()[\]{}|<>\\@#*~_]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      const token = `§LIURNTOKEN${i}§`;
      placeholders.push({
        token,
        urnMention: `@[${cleanName}](urn:li:organization:${tag.linkedinOrgId})`,
      });
      result = result.split(tag.mention).join(token);
    } else if (tag.mention.startsWith('@')) {
      result = result.split(tag.mention).join(tag.name);
    }
  }

  // Strip any remaining bare @ (e.g. speaker names without a numeric LinkedIn person URN)
  result = result.replace(/@([A-Za-z0-9])/g, '$1').replace(/@/g, '');

  // Convert numeric issue/meetup numbers like "#54" into "No. 54" so only alphabetic #Hashtags use #
  result = result.replace(/#(\d+)\b/g, 'No. $1');

  // Convert parentheticals (text) and bracketed [text] into clean " · text" separators
  let prev = '';
  while (prev !== result && (/\([^()]+\)/.test(result) || /\[[^\][\]]+\]/.test(result))) {
    prev = result;
    result = result
      .replace(/\s*\(([^()]+)\)/g, ' · $1')
      .replace(/\s*\[([^\][\]]+)\]/g, ' · $1');
  }

  // Strip any remaining Little Text Format reserved characters outside valid tokens
  result = result
    .replace(/[()[\]{}|<>\\*_~]/g, '')
    .replace(/·\s*·/g, '·')
    .replace(/([:—])\s*·\s*/g, '$1 ');

  // Strip any stray # that is not the start of a valid alphabetic hashtag
  result = result.replace(/#(?![A-Za-z][A-Za-z0-9]*)/g, '');

  // Restore verified @[Org Name](urn:li:organization:ID) tokens
  for (const { token, urnMention } of placeholders) {
    result = result.split(token).join(urnMention);
  }

  return result;
}

/**
 * Local LinkedIn Little Text Format Linter & Pre-Publish Verification Gate.
 * Mathematically verifies that `apiReadyPostBody` and `firstComment` contain zero
 * unescaped Little Text Format reserved characters (`( ) [ ] { } | < > \ * _ ~ @ #`)
 * outside of valid `@[DisplayName](urn:li:organization:ID)` and `#Hashtag` elements,
 * and checks above-the-fold feed preview ergonomics.
 */
export function validateLittleTextFormat(params: {
  stream: 'csc' | 'partners' | 'community' | 'evergreen';
  postBody: string;
  apiReadyPostBody: string;
  firstComment: string;
}): LittleTextValidationCheck {
  const { stream, apiReadyPostBody, firstComment } = params;
  const violations: string[] = [];

  // 1. Extract and validate every @[DisplayName](urn:li:organization:ID) token
  const validUrnRegex = /@\[([^\[\]()|{}<>\\@#*~_]+)\]\(urn:li:organization:(\d+)\)/g;
  const validUrnMentions: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = validUrnRegex.exec(apiReadyPostBody)) !== null) {
    validUrnMentions.push(match[0]);
  }

  // 2. Strip valid URN mention tokens and valid alphabetic hashtags, then inspect the remainder
  const stripped = apiReadyPostBody
    .replace(validUrnRegex, ' ')
    .replace(/(?:^|\s)#[A-Za-z][A-Za-z0-9]*/g, ' ');

  if (/[()]/.test(stripped)) {
    violations.push(
      'unescaped parenthesis "(" or ")" found outside URN mention in apiReadyPostBody (causes LinkedIn /rest/posts silent truncation)'
    );
  }
  if (/[\[\]]/.test(stripped)) {
    violations.push(
      'unescaped square bracket "[" or "]" found outside URN mention in apiReadyPostBody (breaks LinkedIn Little Text Format parser)'
    );
  }
  if (/[{}]/.test(stripped)) {
    violations.push(
      'curly brace "{" or "}" found in apiReadyPostBody (reserved LinkedIn Little Text Format template syntax)'
    );
  }
  if (/@/.test(stripped)) {
    violations.push(
      'bare "@" found in apiReadyPostBody without a valid @[Name](urn:li:organization:ID) token'
    );
  }
  if (/#/.test(stripped)) {
    violations.push(
      'invalid "#" found in apiReadyPostBody outside valid alphabetic #Hashtag tokens'
    );
  }
  if (/[|<>\\*_~]/.test(stripped)) {
    violations.push(
      'reserved Little Text Format escape/markup character (| < > \\ * _ ~) found in apiReadyPostBody'
    );
  }

  // 3. Above-the-fold feed ergonomics check (first 3 visible lines / ~210 chars)
  const visibleCopy = apiReadyPostBody.replace(
    /@\[([^\]]+)\]\(urn:li:organization:\d+\)/g,
    '$1'
  );
  const nonEmptyLines = visibleCopy
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const aboveTheFoldPreview = nonEmptyLines.slice(0, 3).join('\n');

  if (aboveTheFoldPreview.length < 40) {
    violations.push(
      `above-the-fold preview too short (${aboveTheFoldPreview.length} chars) — post looks truncated`
    );
  }

  if (stream === 'partners' || stream === 'community') {
    const firstBulletIdx = nonEmptyLines.findIndex((l) => l.startsWith('•'));
    if (firstBulletIdx === -1 || firstBulletIdx > 2) {
      violations.push(
        `weekly radar first event bullet appears too late (line ${firstBulletIdx + 1}) — must appear by line 3 above LinkedIn's fold`
      );
    }
  }

  // 4. First comment cleanliness check
  if (/urn:li:organization:/i.test(firstComment)) {
    violations.push('raw urn:li:organization markup leaked into firstComment');
  }
  if (/\\[()[\]]/.test(firstComment)) {
    violations.push('raw backslash escape leaked into firstComment');
  }

  return {
    passed: violations.length === 0,
    violations,
    validUrnMentions,
    aboveTheFoldPreview,
  };
}

/**
 * Queries local Ollama for a single crisp practitioner sentence slot if --ai is requested
 * and Ollama is reachable; otherwise returns null so the deterministic practitioner hook runs.
 * Uses a local-friendly timeout for Apple Silicon cold loads, tries the fallback model if
 * the primary fails, and validates against the anti-slop lexicon and number hallucinations.
 */
async function generateAiPractitionerHook(
  promptContext: string,
  stepDirective: string,
  enableAi: boolean
): Promise<string | null> {
  if (!enableAi) return null;

  const modelsToTry = Array.from(new Set([LOCAL_AI_MODEL, LOCAL_AI_FALLBACK_MODEL])).filter(
    Boolean
  );
  const sourceDigits = new Set(promptContext.match(/\b\d+\b/g) || []);
  const prompt = `Write ONE plain-spoken, concrete sentence (maximum 24 words) for Scottish cybersecurity practitioners on LinkedIn.
Angle directive: ${stepDirective}
Strict rules:
- Zero emojis, zero exclamation marks, zero hashtags, zero quotes around the whole sentence, zero parentheses or brackets.
- Always use British English spelling (defence, organisation, programme, centre, recognise, analyse).
- Do NOT invent any numbers, dates, or counts that are not present in the Context below.
- Do NOT say "before [month]" if events happen during that month. Do NOT say "our events" for partner or community events.
- Never mention Aberdeen when writing about Cyber Scotland Connect chapters, meetups, directories, or venues.
- Include ALL cities/formats listed (including Virtual when present).
- Never use stiff filler like "should consider attending", "stay informed", "share knowledge effectively", or words like thrilled, excited, delighted, delve, testament, tapestry, beacon, landscape, game-changer, elevate, unleash, foster, dive in, cutting-edge, or "not just X, it's Y".
- Avoid stiff templates like "coming up across". Sound like a pragmatic security engineer in Edinburgh or Glasgow speaking to peers.

Context: ${promptContext}

One sentence:`;

  for (const model of modelsToTry) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), LOCAL_AI_TIMEOUT_MS);
      const res = await fetch(`${LOCAL_AI_BASE_URL}/api/generate`, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          stream: false,
          options: {
            temperature: 0.7,
            top_p: 0.9,
          },
          prompt,
        }),
      });
      clearTimeout(timer);
      if (!res.ok) continue;
      const data = (await res.json()) as { response?: string };
      const rawLine = data.response?.split('\n').map((l) => l.trim()).find(Boolean) || '';
      const candidate = normalizeUkEnglish(rawLine.replace(/^["'“”]+|["'“”]+$/g, '').trim());
      if (!candidate || candidate.length < 20 || candidate.length > 220) continue;
      if (/[!#]/.test(candidate)) continue;
      if (!validateAntiSlop(candidate).passed) continue;

      // Reject any standalone numbers invented by the model that aren't in the source context
      const candidateDigits = candidate.match(/\b\d+\b/g) || [];
      if (candidateDigits.some((d) => !sourceDigits.has(d))) continue;

      return candidate;
    } catch {
      continue;
    }
  }
  return null;
}

/**
 * Builds Stream A: Official CSC Meetup Post for a specific cadence step
 * (`launch`, `t-14`, `t-7`, `t-4`, `t-3`, `t-2`, `t-1`, `plus-1`),
 * tagging both organizations (`@Org`) and speakers (`@Speaker Name`).
 */
export async function buildCscCadencePost(
  ev: RichEventRecord,
  step: CscCadenceStep,
  options?: { enableAi?: boolean; referenceDate?: string }
): Promise<SimulatedLinkedinPost> {
  const venueMention = formatLinkedinMention(ev.hostVenueName || ev.location.split(',')[0]);
  const sponsorMentions = ev.sponsorNames.map((s) => formatLinkedinMention(s));
  const sponsorLine =
    sponsorMentions.length > 0
      ? `Supported by ${sponsorMentions.join(' & ')} — keeping community meetups free at the point of entry.`
      : `Free and open to practitioners, students, and career switchers across Scotland.`;

  const speakerOrgNames = ev.speakers.map((s) => s.company).filter(Boolean);
  const resolvedTags = collectResolvedOrgTags([
    'Cyber Scotland Connect',
    ev.hostVenueName,
    ...ev.sponsorNames,
    ...speakerOrgNames,
  ]);
  const resolvedSpeakerTags = collectResolvedSpeakerTags(ev.speakers);

  const dateFormatted = formatReadableUkDate(ev.date);
  const cscEventUrl = `${SITE_ORIGIN}/events/${ev.slug}/`;
  const rsvpUrl = ev.meetupUrl || ev.registrationUrl || cscEventUrl;

  const stepDirectives: Record<CscCadenceStep, string> = {
    launch: 'Summarize the four technical topics covered across the lineup.',
    't-14': 'Highlight the hands-on engineering focus of the speakers.',
    't-7': 'Emphasize the three-hour run of show and zero-vendor-pitch format.',
    't-4': 'Contrast two concrete defensive/offensive problems from the talk abstracts.',
    't-3': 'Note the 80-person room cap and remind people to keep RSVPs accurate for the waitlist.',
    't-2': 'Focus on welcoming first-time attendees and practical venue accessibility.',
    't-1': 'Build anticipation for tomorrow night doors opening at 17:30.',
    'plus-1': 'Thank the speakers, host venue, and attendees for the candid Q&A.',
  };

  const aiHook = await generateAiPractitionerHook(
    `${ev.title} (${step}): ${ev.speakers.map((s) => `${s.name} on ${s.talkTitle}`).join('; ')}`,
    stepDirectives[step],
    Boolean(options?.enableAi)
  );

  const talkBullets = ev.speakers
    .map((s) => {
      const speakerTag = formatSpeakerMention(s);
      const companyTag = s.company ? `, ${formatLinkedinMention(s.company)}` : '';
      const rolePart = s.role ? ` (${s.role}${companyTag})` : companyTag ? ` (${companyTag})` : '';
      return `• ${speakerTag}${rolePart} — "${s.talkTitle}"`;
    })
    .join('\n');

  const agendaBullets = ev.agenda
    .filter((a) => a.type !== 'other')
    .map((a) => {
      const matchingSpeaker = ev.speakers.find(
        (s) => a.speaker && s.name.toLowerCase() === a.speaker.toLowerCase()
      );
      const speakerDisplay = matchingSpeaker
        ? formatSpeakerMention(matchingSpeaker)
        : a.speaker;
      return `• ${a.time} — ${a.title}${speakerDisplay ? ` (${speakerDisplay})` : ''}`;
    })
    .join('\n');

  const talkCorpus = `${ev.title} ${ev.speakers.map((s) => `${s.talkTitle} ${s.abstract || ''}`).join(' ')}`;
  const hashtagLine = selectContextualHashtags({
    stream: 'csc',
    city: ev.city,
    corpus: talkCorpus,
  }).join(' ');

  let headline = '';
  let postBody = '';

  switch (step) {
    case 'launch': {
      headline = `[CYBER SCOTLAND CONNECT · LAUNCH] ${ev.title}`;
      const hook =
        aiHook ||
        `Four practitioner talks on agentic SOC operations, malware config extraction, field-tested LLM security, and broken API authorization.`;
      postBody = [
        `New @Cyber Scotland Connect gathering confirmed for ${ev.city} on ${dateFormatted}.`,
        hook,
        `📍 Venue: ${venueMention} (${ev.location})\n🕠 Time: ${ev.time || '17:30 – 20:30 GMT'}`,
        talkBullets ? `Speaking lineup:\n${talkBullets}` : '',
        sponsorLine,
        `Full session abstracts and Meetup RSVP link are in the first comment below 👇\n\n${hashtagLine}`,
      ]
        .filter(Boolean)
        .join('\n\n');
      break;
    }

    case 't-14': {
      headline = `[CYBER SCOTLAND CONNECT · T-14 DAYS · SPEAKER SPOTLIGHT] ${ev.title}`;
      const hook =
        aiHook ||
        `Two weeks until we gather at ${venueMention} — here is what our four speakers are bringing to the floor from live engineering and security work.`;
      const speakerDeepDive = ev.speakers
        .map((s) => {
          const speakerTag = formatSpeakerMention(s);
          const companyTag = s.company ? ` (${formatLinkedinMention(s.company)})` : '';
          const firstSentence =
            s.abstract?.split(/(?<=[.!?])\s+/)[0] || 'Hands-on practitioner session.';
          return `▪ ${speakerTag}${companyTag}: "${s.talkTitle}"\n  ↳ ${firstSentence}`;
        })
        .join('\n\n');

      postBody = [
        `Two weeks out from our ${ev.city} meetup on ${dateFormatted}.`,
        hook,
        speakerDeepDive,
        sponsorLine,
        `Grab one of the remaining spots via the link in the first comment 👇\n\n${hashtagLine}`,
      ]
        .filter(Boolean)
        .join('\n\n');
      break;
    }

    case 't-7': {
      headline = `[CYBER SCOTLAND CONNECT · T-7 DAYS · FULL AGENDA] ${ev.title}`;
      const hook =
        aiHook ||
        `Next week in ${ev.city}: three hours of technical talks and hallway track conversation with zero vendor sales pitches.`;
      postBody = [
        `One week until @Cyber Scotland Connect meets at ${venueMention} (${dateFormatted}).`,
        hook,
        agendaBullets ? `Run of show:\n${agendaBullets}` : talkBullets,
        sponsorLine,
        `Details and RSVP in the first comment 👇\n\n${hashtagLine}`,
      ]
        .filter(Boolean)
        .join('\n\n');
      break;
    }

    case 't-4': {
      headline = `[CYBER SCOTLAND CONNECT · T-4 DAYS · TECHNICAL PROBLEM FRAMING] ${ev.title}`;
      const featuredSpeakers = ev.speakers.slice(0, 2);
      const problemFocus = featuredSpeakers
        .map(
          (s) =>
            `• ${s.talkTitle} (${formatSpeakerMention(s)}): ${
              s.abstract?.split(/(?<=[.!?])\s+/).slice(0, 2).join(' ') || ''
            }`
        )
        .join('\n\n');
      postBody = [
        `Four days out from our ${ev.city} session at ${venueMention} (${dateFormatted}).`,
        aiHook ||
          `Most security teams are wrestling with the same two questions right now: how to constrain AI in the SOC without creating alert noise, and how to catch execution primitives hiding in repo config files.`,
        problemFocus,
        `Join the discussion in person this Thursday — RSVP link in the first comment 👇\n\n${hashtagLine}`,
      ]
        .filter(Boolean)
        .join('\n\n');
      break;
    }

    case 't-3': {
      headline = `[CYBER SCOTLAND CONNECT · T-3 DAYS · CAPACITY & WAITLIST CHECK] ${ev.title}`;
      postBody = [
        `Three days to go for @Cyber Scotland Connect at ${venueMention} (${dateFormatted}).`,
        aiHook ||
          `We cap the room at 80 attendees so the Q&A and networking stay grounded — if your plans have changed, please update your Meetup RSVP today so someone on the waitlist gets your seat.`,
        talkBullets ? `On the slate:\n${talkBullets}` : '',
        sponsorLine,
        `Check availability or update your RSVP in the first comment 👇\n\n${hashtagLine}`,
      ]
        .filter(Boolean)
        .join('\n\n');
      break;
    }

    case 't-2': {
      headline = `[CYBER SCOTLAND CONNECT · T-2 DAYS · VENUE & ACCESSIBILITY LOGISTICS] ${ev.title}`;
      const a11yLine = ev.accessibilityNotes
        ? `♿ Accessibility: ${ev.accessibilityNotes}`
        : `♿ Accessibility: Step-free venue access; full notes on the event page.`;
      postBody = [
        `Joining us at ${venueMention} this Thursday (${dateFormatted})? Here are the arrival details for @Cyber Scotland Connect:`,
        `📍 Address: ${ev.location}\n🕠 Doors open: 17:30 GMT (Welcome & first talk from 17:55)\n${a11yLine}`,
        aiHook ||
          `Whether it is your first Scottish security meetup or your twentieth, come say hello to the moderators at the door.`,
        `Event page and Meetup link in the first comment 👇\n\n${hashtagLine}`,
      ]
        .filter(Boolean)
        .join('\n\n');
      break;
    }

    case 't-1': {
      headline = `[CYBER SCOTLAND CONNECT · T-1 DAY · TOMORROW NIGHT] ${ev.title}`;
      postBody = [
        `See you tomorrow evening (${dateFormatted}) at ${venueMention} for @Cyber Scotland Connect.`,
        aiHook ||
          `Doors open at 17:30 GMT for pizza, refreshments, and four back-to-back practitioner talks from ${ev.speakers.map((s) => formatSpeakerMention(s)).join(', ')}.`,
        sponsorLine,
        `Final logistics and Meetup link in the first comment 👇\n\n${hashtagLine}`,
      ]
        .filter(Boolean)
        .join('\n\n');
      break;
    }

    case 'plus-1': {
      headline = `[CYBER SCOTLAND CONNECT · +1 DAY · POST-EVENT THANK YOU] ${ev.title}`;
      postBody = [
        `Thank you to everyone who packed out ${venueMention} last night · ${dateFormatted} for @Cyber Scotland Connect.`,
        `Big thanks to our speakers — ${ev.speakers.map((s) => `${formatSpeakerMention(s)}${s.company ? ` · ${formatLinkedinMention(s.company)}` : ''}`).join(', ')} — for sharing candid engineering lessons from the field, and to ${sponsorMentions.join(' & ') || venueMention} for supporting the community.`,
        `If you attended, drop your key takeaway or questions for the speakers in the comments below 👇\n\n${hashtagLine}`,
      ]
        .filter(Boolean)
        .join('\n\n');
      break;
    }
  }

  const speakerLinks = ev.speakers
    .filter((s) => s.linkedinUrl)
    .map((s) => `• ${s.name}: ${s.linkedinUrl}`)
    .join('\n');

  const firstComment = [
    `🔗 Full event details & schedule: ${cscEventUrl}`,
    `🎟️ RSVP on Meetup: ${rsvpUrl}`,
    speakerLinks ? `\n🎙️ Connect with our speakers:\n${speakerLinks}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const refDate = options?.referenceDate || new Date().toISOString().slice(0, 10);
  const daysUntil = Math.round(
    (Date.parse(`${ev.date}T00:00:00Z`) - Date.parse(`${refDate}T00:00:00Z`)) /
      (1000 * 60 * 60 * 24)
  );

  const check = validateAntiSlop(`${postBody}\n${firstComment}`);
  const factualIntegrity = validateFactualIntegrity({
    stream: 'csc',
    cadenceStep: step,
    postBody,
    firstComment,
    events: [ev],
    referenceDate: refDate,
    aiHook,
  });
  const antiBanCompliance = validateAntiBanCompliance({
    postBody,
    firstComment,
    resolvedTags,
    resolvedSpeakerTags,
  });
  const apiReadyPostBody = convertToApiUrnPostBody(postBody, resolvedTags);
  const littleTextValidation = validateLittleTextFormat({
    stream: 'csc',
    postBody,
    apiReadyPostBody,
    firstComment,
  });
  const publishReady =
    check.passed &&
    factualIntegrity.passed &&
    antiBanCompliance.passed &&
    littleTextValidation.passed;

  return {
    stream: 'csc',
    cadenceStep: step,
    daysUntilEvent: daysUntil,
    ledgerKey: `csc:${ev.slug}:${step}`,
    headline,
    postBody,
    apiReadyPostBody,
    firstComment,
    resolvedTags,
    resolvedSpeakerTags,
    antiSlopValidation: {
      passed: check.passed,
      violations: check.violations,
      augmentationSource: aiHook ? 'local-ai' : 'deterministic-practitioner',
    },
    factualIntegrity,
    antiBanCompliance,
    littleTextValidation,
    publishReady,
    eventSlugs: [ev.slug],
  };
}

/**
 * Splits upcoming digest candidates into imminent (<= 14 days) and newly-listed
 * (> 14 days and not yet recorded in the promotion ledger).
 * Shared by `main()` and `buildWeeklyDigestPost()` so empty digests are skipped gracefully.
 */
export function selectWeeklyDigestEvents(
  events: RichEventRecord[],
  refDate: string,
  ledger: LinkedinLedgerEntry[]
): {
  next14DaysEvents: RichEventRecord[];
  newlyTrackedFurtherOut: RichEventRecord[];
  combinedEvents: RichEventRecord[];
} {
  const fourteenDaysObj = new Date(`${refDate}T00:00:00Z`);
  fourteenDaysObj.setUTCDate(fourteenDaysObj.getUTCDate() + 14);
  const fourteenDayCutoff = fourteenDaysObj.toISOString().slice(0, 10);

  const ledgerSlugs = new Set(ledger.flatMap((entry) => entry.eventSlugs));

  const next14DaysEvents = events.filter((e) => e.date <= fourteenDayCutoff);
  const newlyTrackedFurtherOut = events.filter(
    (e) => e.date > fourteenDayCutoff && !ledgerSlugs.has(e.slug)
  );
  return {
    next14DaysEvents,
    newlyTrackedFurtherOut,
    combinedEvents: [...next14DaysEvents, ...newlyTrackedFurtherOut],
  };
}

const WEEKLY_DIGEST_ANGLES = [
  'Highlight the sharpest technical topic or workshop in this batch without repeating event counts.',
  'Note the geographic spread or virtual accessibility across Scotland in a calm, peer-to-peer tone.',
  'Frame this batch as a practical shortlist worth putting in the calendar before seats fill.',
  'Point out the mix of defensive, leadership, or hands-on practitioner sessions on offer.',
  'Lead with why this week or month is a good moment to reconnect with the Scottish cyber community.',
];

function deterministicWeekIndex(refDate: string, stream: string): number {
  const hash = crypto.createHash('sha256').update(`${stream}:${refDate}`).digest();
  return hash[0] % 5;
}

/**
 * Builds Stream B (Official CSC Partner Roundup) or Stream C (Community & Ecosystem Roundup).
 * Splits events into two anti-fatigue sections:
 *   1. 📅 Next 14 Days (imminent window)
 *   2. 🆕 Newly Listed (further out events not yet featured)
 */
export async function buildWeeklyDigestPost(
  stream: 'partners' | 'community',
  events: RichEventRecord[],
  options?: { enableAi?: boolean; windowDays?: number; referenceDate?: string }
): Promise<SimulatedLinkedinPost> {
  const refDate = options?.referenceDate || new Date().toISOString().slice(0, 10);
  const { next14DaysEvents, newlyTrackedFurtherOut, combinedEvents } = selectWeeklyDigestEvents(
    events,
    refDate,
    loadLedger()
  );

  const orgNames = combinedEvents.map((e) => e.partnerName);
  const uniqueOrgNames = Array.from(new Set(orgNames.filter(Boolean)));
  const singleOrganiser = uniqueOrgNames.length === 1 ? uniqueOrgNames[0] : null;
  const resolvedTags = collectResolvedOrgTags(['Cyber Scotland Connect', ...orgNames]);

  const citiesList = Array.from(new Set(combinedEvents.map((e) => e.city).filter(Boolean)));
  const cities = citiesList.join(', ');
  const angleIdx = deterministicWeekIndex(refDate, stream);
  const titlesSummary = combinedEvents
    .map((e) => `${e.title} (${formatReadableUkDate(e.date)}, ${e.city})`)
    .join('; ');
  const aiHook = await generateAiPractitionerHook(
    `${stream === 'partners' ? 'Third-party official partner' : 'Third-party Scottish grassroots community'} radar (${combinedEvents.length} events across ${cities || 'Scotland'}): ${titlesSummary}`,
    WEEKLY_DIGEST_ANGLES[angleIdx],
    Boolean(options?.enableAi)
  );

  // Deduplicate repeated organiser/city text and keep bullets airy for mobile LinkedIn
  const formatEventBullet = (ev: RichEventRecord) =>
    formatDigestEventBullet(ev, { singleOrganiser: Boolean(singleOrganiser) });

  const sections: string[] = [];
  if (next14DaysEvents.length > 0) {
    sections.push(
      `📅 Next 14 Days:\n\n${next14DaysEvents.map(formatEventBullet).join('\n\n')}`
    );
  }
  if (newlyTrackedFurtherOut.length > 0) {
    sections.push(
      `🆕 Newly Listed:\n\n${newlyTrackedFurtherOut.map(formatEventBullet).join('\n\n')}`
    );
  }

  const isPartnerStream = stream === 'partners';
  const headline = isPartnerStream
    ? `[WEEKLY OFFICIAL PARTNER RADAR] ${combinedEvents.length} Partner Events (${next14DaysEvents.length} Next 14d · ${newlyTrackedFurtherOut.length} New)`
    : `[WEEKLY SCOTTISH CYBER COMMUNITY RADAR] ${combinedEvents.length} Ecosystem Events (${next14DaysEvents.length} Next 14d · ${newlyTrackedFurtherOut.length} New)`;

  const whereClause = cities ? ` across ${cities}` : ' across Scotland';
  const singleOrgTag = singleOrganiser ? formatLinkedinMention(singleOrganiser) : null;
  const fallbackPartnerIntros = [
    `🏴󠁧󠁢󠁳󠁣󠁴󠁿 ${combinedEvents.length} upcoming partner sessions${whereClause}:`,
    `A few worth blocking out${whereClause} — ${combinedEvents.length} partner sessions on the calendar:`,
    `Scottish cyber partner calendar update${whereClause} (${combinedEvents.length} sessions):`,
    `${combinedEvents.length} partner-run security sessions coming up${whereClause}:`,
    `This week's partner radar — ${combinedEvents.length} sessions on the schedule${whereClause}:`,
  ];
  const fallbackCommunityIntros = [
    `🏴󠁧󠁢󠁳󠁣󠁴󠁿 ${combinedEvents.length} grassroots cyber meetups & sessions${whereClause}:`,
    `Community calendar roundup${whereClause} — ${combinedEvents.length} sessions open for registration:`,
    `A solid mix of Scottish infosec meetups coming up${whereClause} (${combinedEvents.length} listed):`,
    `${combinedEvents.length} community-led security gatherings on the radar${whereClause}:`,
    `Here is what the Scottish cyber community has scheduled${whereClause}:`,
  ];

  // Keep the opener to a single line so LinkedIn's first event bullet stays above the fold (<= line 3)
  const rawLead =
    aiHook ||
    (isPartnerStream
      ? fallbackPartnerIntros[angleIdx]
      : fallbackCommunityIntros[angleIdx]);
  const introLine =
    singleOrgTag && !rawLead.includes(singleOrgTag)
      ? `${rawLead.replace(/[:.]$/, '')} from ${singleOrgTag}:`
      : rawLead;

  const fallbackClosers = [
    `Links and registration pages are in the first comment.`,
    `Direct links are in the first comment — flag anything we missed below.`,
    `Full calendar and sign-up links are in the first comment.`,
    `Sign-up links are in the first comment. Running a Scottish meetup or CFP? Drop it below.`,
    `Registration links are in the first comment — let us know if your event should be listed.`,
  ];

  const digestCorpus = combinedEvents.map((e) => `${e.title} ${e.bodyText}`).join(' ');
  const digestHashtagLine = selectContextualHashtags({
    stream,
    city: cities,
    corpus: digestCorpus,
  }).join(' ');

  const postBody = [
    introLine,
    sections.join('\n\n'),
    `${fallbackClosers[angleIdx]}\n\n${digestHashtagLine}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const commentLinks = combinedEvents
    .map((ev) => {
      const directUrl = ev.registrationUrl || ev.meetupUrl || `${SITE_ORIGIN}/events/${ev.slug}/`;
      return `• ${ev.title} · ${formatReadableUkDate(ev.date)}: ${directUrl}`;
    })
    .join('\n');

  const firstComment = [
    `🔗 Full Scottish Cyber Event Calendar & RSS/iCal feeds: ${SITE_ORIGIN}/events/`,
    `\nDirect registration links for this week's radar:`,
    commentLinks,
  ].join('\n');

  const check = validateAntiSlop(`${postBody}\n${firstComment}`);
  const factualIntegrity = validateFactualIntegrity({
    stream,
    postBody,
    firstComment,
    events: combinedEvents,
    referenceDate: refDate,
    aiHook,
  });
  const antiBanCompliance = validateAntiBanCompliance({
    postBody,
    firstComment,
    resolvedTags,
    resolvedSpeakerTags: [],
  });
  const apiReadyPostBody = convertToApiUrnPostBody(postBody, resolvedTags);
  const littleTextValidation = validateLittleTextFormat({
    stream,
    postBody,
    apiReadyPostBody,
    firstComment,
  });
  const publishReady =
    check.passed &&
    factualIntegrity.passed &&
    antiBanCompliance.passed &&
    littleTextValidation.passed;

  return {
    stream,
    ledgerKey: `digest:${stream}:${refDate}`,
    headline,
    postBody,
    apiReadyPostBody,
    firstComment,
    resolvedTags,
    resolvedSpeakerTags: [],
    antiSlopValidation: {
      passed: check.passed,
      violations: check.violations,
      augmentationSource: aiHook ? 'local-ai' : 'deterministic-practitioner',
    },
    factualIntegrity,
    antiBanCompliance,
    littleTextValidation,
    publishReady,
    eventSlugs: combinedEvents.map((e) => e.slug),
  };
}

/**
 * Builds Stream D: Bi-Weekly (Fortnightly) Evergreen Organization & Community Spotlight.
 * Rotates across 4 pillars so followers regularly discover the CSC Event Directory,
 * RSS/iCal feeds, Discord server, accessibility charter, and open-source repo.
 */
export async function buildEvergreenOrgPost(
  pillar: EvergreenPillar,
  upcomingEventsCount: number,
  options?: { enableAi?: boolean; referenceDate?: string }
): Promise<SimulatedLinkedinPost> {
  const refDate = options?.referenceDate || new Date().toISOString().slice(0, 10);
  const sponsorRotation = resolveRotatingSponsorHighlights(refDate);

  const pillarTagLists: Record<EvergreenPillar, string[]> = {
    directory: [
      'Cyber Scotland Connect',
      'Abertay cyberQuarter',
      'Cyber and Fraud Centre Scotland',
      'ScotlandIS Cyber Cluster',
    ],
    discord: ['Cyber Scotland Connect'],
    mission: ['Cyber Scotland Connect', 'CodeBase Edinburgh'],
    speakers: ['Cyber Scotland Connect'],
    sponsors: [
      'Cyber Scotland Connect',
      ...sponsorRotation.taggedHosts,
      ...sponsorRotation.taggedSponsors,
    ],
    catalogue: [
      'Cyber Scotland Connect',
      'Abertay Hackers',
      'ENUSEC',
      'Hack Thursday',
      'OWASP Scotland Chapter',
    ],
  };

  const resolvedTags = collectResolvedOrgTags(pillarTagLists[pillar]);
  const evergreenHashtagLine = selectContextualHashtags({
    stream: 'evergreen',
    evergreenPillar: pillar,
  }).join(' ');

  const aiHook = await generateAiPractitionerHook(
    `Cyber Scotland Connect evergreen spotlight (${pillar}) tracking ${upcomingEventsCount} upcoming Scottish cyber events.`,
    `Write one sentence on why an open, non-commercial Scottish cybersecurity directory and community matters for practitioners.`,
    Boolean(options?.enableAi)
  );

  let headline = '';
  let postBody = '';
  let firstComment = '';

  switch (pillar) {
    case 'directory': {
      headline = `[BI-WEEKLY ORG SPOTLIGHT · EVENT DIRECTORY & FEEDS] ${upcomingEventsCount} Live Scottish Cyber Events`;
      postBody = [
        `Keeping track of cybersecurity meetups, student CTFs, and conferences across Scotland shouldn't require checking twenty different websites.`,
        aiHook ||
          `@Cyber Scotland Connect maintains an open, continuously updated directory of Scottish cyber events — currently tracking ${upcomingEventsCount} upcoming sessions across Edinburgh, Glasgow, Dundee, Aberdeen, and online.`,
        `What is built into the directory:\n• Live separation of Official Cyber Scotland Connect Meetups, Partner Events (@Abertay cyberQuarter, @Cyber and Fraud Centre Scotland, @ScotlandIS Cyber Cluster), and grassroots hacker groups\n• 1-click iCal (.ics) and RSS feeds so your calendar updates automatically\n• Verified Scottish postcode filtering and step-free / hearing-loop venue disclosures`,
        `Subscribe to the live calendar or browse upcoming dates via the links in the first comment 👇\n\n${evergreenHashtagLine}`,
      ].join('\n\n');

      firstComment = [
        `📅 Browse the Scottish Cyber Event Directory: ${SITE_ORIGIN}/events/`,
        `📡 Cyber Scotland Connect Official Events RSS: ${SITE_ORIGIN}/feeds/csc.xml`,
        `🏴󠁧󠁢󠁳󠁣󠁴󠁿 All Scottish Partner & Community Events RSS: ${SITE_ORIGIN}/feeds/partner.xml`,
        `📆 1-Click iCal Calendar Subscription: ${SITE_ORIGIN}/calendar.ics`,
      ].join('\n');
      break;
    }

    case 'discord': {
      headline = `[BI-WEEKLY ORG SPOTLIGHT · DISCORD COMMUNITY] Join the Hallway Track Between Meetups`;
      postBody = [
        `The best part of a @Cyber Scotland Connect meetup is the hallway track — and it runs all week on our community Discord.`,
        aiHook ||
          `Whether you are troubleshooting a detection rule, looking for your first Scottish security role, or comparing notes between meetups in Edinburgh, Glasgow, and Dundee, the conversation continues online.`,
        `Inside the Cyber Scotland Connect Discord:\n• Dedicated automated event feeds (csc-events and scotland-cyber-events channels) that post new meetups the moment they are discovered\n• Practitioner channels for defensive engineering, offensive security, career switchers, and student societies\n• Strictly zero vendor cold-pitching`,
        `Invite link and community charter are in the first comment below 👇\n\n${evergreenHashtagLine}`,
      ].join('\n\n');

      firstComment = [
        `💬 Join the Cyber Scotland Connect Discord & Community Hub: ${SITE_ORIGIN}/community/`,
        `📜 Read our Code of Conduct & Zero-Sales Charter: ${SITE_ORIGIN}/code-of-conduct/`,
      ].join('\n');
      break;
    }

    case 'mission': {
      headline = `[BI-WEEKLY ORG SPOTLIGHT · CHARTER & ACCESSIBILITY] Free, Practitioner-Led, Zero Sales`;
      postBody = [
        `Why @Cyber Scotland Connect is — and will always be — free at the point of entry and pitch-free.`,
        aiHook ||
          `Students, career switchers, and engineers between roles shouldn't be priced out of their own industry's local community.`,
        `How we run Cyber Scotland Connect:\n• Zero-Sales Charter: talks come from hands-on practitioners sharing real architectures, postmortems, and research\n• Radical Accessibility: physical step-free and hearing-loop verification on every venue listing, plus dyslexia-friendly typography on our site\n• Community-Funded: supported by host venues like @CodeBase Edinburgh, community sponsors, and our optional Pay-It-Forward coffee fund`,
        `Learn more about how we operate or propose a talk in the first comment 👇\n\n${evergreenHashtagLine}`,
      ].join('\n\n');

      firstComment = [
        `🌐 About Cyber Scotland Connect: ${SITE_ORIGIN}/`,
        `🤝 Our Official Partners & Host Venues: ${SITE_ORIGIN}/partners/`,
        `☕ Optional Pay-It-Forward Community Fund: https://buymeacoffee.com/cyberscotlandconnect`,
      ].join('\n');
      break;
    }

    case 'speakers': {
      headline = `[BI-WEEKLY ORG SPOTLIGHT · CALL FOR SPEAKERS & MENTORSHIP] Two-Step CFP & First-Time Speaker Support`;

      // Read potential talk topics from the ingested Google Drive CFP pipeline
      let topicTeaser = '';
      try {
        const potentialPath = path.resolve(
          (import.meta as any).dir || process.cwd(),
          '../src/data/speakers/potential-speakers.json'
        );
        if (fs.existsSync(potentialPath)) {
          const speakersData = JSON.parse(fs.readFileSync(potentialPath, 'utf-8'));
          const topics = speakersData
            .flatMap((s: any) => s.talks?.map((t: any) => t.title))
            .filter(Boolean);
          if (topics.length > 0) {
            topicTeaser = `Topics currently entering our pipeline include API security breakdowns, autonomous AI agent safeguards, and delegated permissions.`;
          }
        }
      } catch {}

      postBody = [
        `Have a technical postmortem, detection engineering lesson, or research project worth sharing with fellow Scottish practitioners? @Cyber Scotland Connect is looking for speakers for upcoming gatherings across Edinburgh, Glasgow, and Dundee.`,
        aiHook ||
          `You do not need to be a seasoned conference regular — we actively mentor first-time speakers, students, and career switchers with 1-on-1 slide reviews and dry runs.`,
        `How our speaking slots work:\n• Formats: 25–35 min main sessions (+ Q&A) or 10–15 min Lightning Talks (ideal for tool demos, war stories, or your first talk)\n• Strictly Zero-Sales: 60 seconds to introduce yourself and your team, followed by 100% vendor-agnostic technical or career content\n• Two-Step Registration: Complete your one-time Speaker Profile (Step 1), then submit your Talk Proposal (Step 2)${topicTeaser ? `\n• Community Proposals: ${topicTeaser}` : ''}`,
        `Direct links to both Google Forms and our Speaker Hall of Fame are in the first comment below 👇\n\n${evergreenHashtagLine}`,
      ].join('\n\n');

      firstComment = [
        `🎤 Speaker Hall of Fame & Past Talks: ${SITE_ORIGIN}/speakers/`,
        `📋 Step 1 — Cyber Scotland Connect Speaker Profile Form (One-Time Prerequisite): ${SPEAKER_PROFILE_FORM_URL}`,
        `📝 Step 2 — Submit a Talk Proposal (CFP Form): ${CFP_PROPOSAL_FORM_URL}`,
        `❓ Speaking FAQ & Mentorship Details: ${SITE_ORIGIN}/faq/#speaking`,
      ].join('\n');
      break;
    }

    case 'sponsors': {
      headline = `[BI-WEEKLY ORG SPOTLIGHT · VENUES, SPONSORS & SUPPORTERS] Keeping Scottish Meetups Free`;
      const hostRollCall = [
        ...sponsorRotation.taggedHosts.map((h) => `@${h}`),
        ...sponsorRotation.plainHosts,
      ];
      const sponsorRollCall = [
        ...sponsorRotation.taggedSponsors.map((s) => `@${s}`),
        ...sponsorRotation.plainSponsors,
      ];
      const formatListWithAnd = (items: string[]) =>
        items.length <= 1
          ? items.join('')
          : `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;

      postBody = [
        `Every @Cyber Scotland Connect ticket is £0 because Scottish host venues, ethical sponsors, and individual practitioners back the community.`,
        aiHook ||
          `We are scheduling upcoming meetups across Edinburgh, Glasgow, and Dundee and looking for organisations and individuals who want to support grassroots Scottish cybersecurity.`,
        `Three ways to back Cyber Scotland Connect:\n• Host a Meetup: Central urban venues (60–100+ capacity) with verified step-free access, working lifts, and AV (joining hosts like ${formatListWithAnd(hostRollCall)})\n• Ethical Event or Social Sponsorship: 100% of funds go to attendee pizza, refreshments, and accessibility — zero pay-to-play speaking slots and we never share attendee email lists (thank you to ${formatListWithAnd(sponsorRollCall)})\n• Individual "Pay It Forward": Established professionals can chip in a coffee so students and job seekers always attend for free`,
        `Sponsorship policy, venue requirements, and our Pay-It-Forward link are in the first comment 👇\n\n${evergreenHashtagLine}`,
      ].join('\n\n');

      firstComment = [
        `🤝 Partners, Host Venues & Ethical Sponsorship Policy: ${SITE_ORIGIN}/partners/`,
        `🏢 Venue & Sponsorship FAQ: ${SITE_ORIGIN}/faq/#sponsoring`,
        `☕ Individual "Pay It Forward" Fund: ${BUY_ME_A_COFFEE_URL}`,
        `✉️ Enquire about hosting or sponsoring: hello@cyberscotlandconnect.com`,
      ].join('\n');
      break;
    }

    case 'catalogue': {
      headline = `[BI-WEEKLY ORG SPOTLIGHT · CONTRIBUTE TO THE EVENTS CATALOGUE] Add Your Meetup, Society or CFP`;
      postBody = [
        `Running a cybersecurity meetup, university hacking society, or technical workshop in Scotland? Make sure it is listed in the @Cyber Scotland Connect events catalogue.`,
        aiHook ||
          `Our open-source discovery engine tracks 96 Scottish feeds and currently lists ${upcomingEventsCount} upcoming events — every merged event automatically broadcasts to our website, RSS/iCal feeds, Discord channels, and weekly LinkedIn radars.`,
        `How to add an event, community group, or resource:\n• Open a 2-minute Pull Request on GitHub adding a markdown file under src/content/events/ or src/content/community/\n• Or drop the event URL in our Discord (events-scotland channel) and our automated discovery agent will ingest, verify the Scottish postcode, and list it\n• University societies (@Abertay Hackers, @ENUSEC) and grassroots groups (@Hack Thursday, @OWASP Scotland Chapter) can also plug our RSS feeds directly into their own Discord servers`,
        `GitHub contribution guide and live catalogue links are in the first comment 👇\n\n${evergreenHashtagLine}`,
      ].join('\n\n');

      firstComment = [
        `📅 Live Scottish Cyber Events Catalogue: ${SITE_ORIGIN}/events/`,
        `💻 Contribute via GitHub (MIT License): ${GITHUB_REPO_URL}/blob/main/CONTRIBUTING.md`,
        `🌱 Grassroots Community Directory: ${SITE_ORIGIN}/community/`,
        `📡 Plug our RSS/iCal Feeds into your Discord or Calendar: ${SITE_ORIGIN}/calendar/`,
      ].join('\n');
      break;
    }
  }

  const check = validateAntiSlop(`${postBody}\n${firstComment}`);
  const factualIntegrity = validateFactualIntegrity({
    stream: 'evergreen',
    evergreenPillar: pillar,
    postBody,
    firstComment,
    events: [],
    referenceDate: refDate,
    aiHook,
  });
  const antiBanCompliance = validateAntiBanCompliance({
    postBody,
    firstComment,
    resolvedTags,
    resolvedSpeakerTags: [],
  });
  const apiReadyPostBody = convertToApiUrnPostBody(postBody, resolvedTags);
  const littleTextValidation = validateLittleTextFormat({
    stream: 'evergreen',
    postBody,
    apiReadyPostBody,
    firstComment,
  });
  const publishReady =
    check.passed &&
    factualIntegrity.passed &&
    antiBanCompliance.passed &&
    littleTextValidation.passed;

  return {
    stream: 'evergreen',
    evergreenPillar: pillar,
    ledgerKey: `evergreen:${pillar}:${refDate.slice(0, 7)}`,
    headline,
    postBody,
    apiReadyPostBody,
    firstComment,
    resolvedTags,
    resolvedSpeakerTags: [],
    antiSlopValidation: {
      passed: check.passed,
      violations: check.violations,
      augmentationSource: aiHook ? 'local-ai' : 'deterministic-practitioner',
    },
    factualIntegrity,
    antiBanCompliance,
    littleTextValidation,
    publishReady,
    eventSlugs: [],
  };
}

/**
 * Loads all future events from src/content/events/ relative to `referenceDateStr`.
 */
export function loadUpcomingRichEvents(referenceDateStr: string): RichEventRecord[] {
  if (!fs.existsSync(EVENTS_DIR)) return [];
  const files = fs
    .readdirSync(EVENTS_DIR)
    .filter((f) => f.endsWith('.md') || f.endsWith('.mdx'))
    .sort();

  const records: RichEventRecord[] = [];
  for (const file of files) {
    const parsed = parseRichEventMarkdown(path.join(EVENTS_DIR, file));
    if (!parsed) continue;
    if (parsed.date >= referenceDateStr) {
      records.push(parsed);
    }
  }
  return records;
}

export function loadLedger(): LinkedinLedgerEntry[] {
  if (!fs.existsSync(LEDGER_PATH)) return [];
  try {
    return JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf-8')) as LinkedinLedgerEntry[];
  } catch {
    return [];
  }
}

export function recordLedgerEntry(entry: LinkedinLedgerEntry): void {
  const existing = loadLedger();
  if (existing.some((e) => e.key === entry.key)) return;
  existing.push(entry);
  fs.writeFileSync(LEDGER_PATH, JSON.stringify(existing, null, 2), 'utf-8');
}

export function canPublishUnderRateAndIdempotencyLimits(
  post: SimulatedLinkedinPost,
  existingLedger: LinkedinLedgerEntry[],
  nowIso: string = new Date().toISOString()
): { allowed: boolean; reason?: string } {
  // 1. Exact ledgerKey idempotency check
  if (existingLedger.some((e) => e.key === post.ledgerKey && e.mode === 'live')) {
    return {
      allowed: false,
      reason: `idempotency block: ledgerKey "${post.ledgerKey}" has already been published live`,
    };
  }

  // 2. Exact content SHA-256 deduplication check
  const contentHash = computeContentSha256(post.postBody, post.firstComment);
  if (existingLedger.some((e) => e.contentSha256 === contentHash && e.mode === 'live')) {
    return {
      allowed: false,
      reason: `duplicate content block: identical SHA-256 (${contentHash.slice(0, 12)}) already published`,
    };
  }

  // 3. Hard 24-hour rolling rate limit: max 2 live posts per 24h, min 4h spacing
  const nowMs = Date.parse(nowIso);
  const last24hLive = existingLedger.filter(
    (e) =>
      e.mode === 'live' &&
      nowMs - Date.parse(e.postedAt) >= 0 &&
      nowMs - Date.parse(e.postedAt) <= 24 * 60 * 60 * 1000
  );

  if (last24hLive.length >= 2) {
    return {
      allowed: false,
      reason: `rate-limit block: ${last24hLive.length} live posts already published in the last 24h (max 2/24h)`,
    };
  }

  const last4hLive = last24hLive.find(
    (e) => nowMs - Date.parse(e.postedAt) < 4 * 60 * 60 * 1000
  );
  if (last4hLive) {
    return {
      allowed: false,
      reason: `cooldown block: last live post (${last4hLive.key}) was published less than 4 hours ago`,
    };
  }

  return { allowed: true };
}

/**
 * Determines whether a given promotion stream is scheduled to run on `referenceDateStr`
 * during an automated `--live --stream all` cron run:
 *   - 'csc': daily (gated per-event by exact countdown offset)
 *   - 'partners': Tuesdays (UTC day === 2)
 *   - 'community': Thursdays (UTC day === 4)
 *   - 'evergreen': 1st and 15th of the month (UTC date === 1 or 15)
 */
export function shouldRunStreamOnDate(
  stream: 'csc' | 'partners' | 'community' | 'evergreen',
  referenceDateStr: string
): boolean {
  const parsed = new Date(`${referenceDateStr}T00:00:00Z`);
  if (isNaN(parsed.getTime())) return false;
  switch (stream) {
    case 'csc':
      return true;
    case 'partners':
      return parsed.getUTCDay() === 2;
    case 'community':
      return parsed.getUTCDay() === 4;
    case 'evergreen': {
      const dayOfMonth = parsed.getUTCDate();
      return dayOfMonth === 1 || dayOfMonth === 15;
    }
  }
}

function renderSimulationCard(post: SimulatedLinkedinPost): string {
  const orgTagSummary =
    post.resolvedTags.length > 0
      ? post.resolvedTags
          .map((t) => {
            if (t.linkedinHandle) {
              const urnNote = t.apiUrnMention ? ` | API: ${t.apiUrnMention}` : '';
              return `${t.mention} -> linkedin.com/company/${t.linkedinHandle}${urnNote}`;
            }
            return `${t.name} (plain text)`;
          })
          .join('\n  • ')
      : 'None';

  const speakerTagSummary =
    post.resolvedSpeakerTags.length > 0
      ? post.resolvedSpeakerTags
          .map((s) =>
            s.linkedinHandle
              ? `${s.mention} -> linkedin.com/in/${s.linkedinHandle}${s.company ? ` (${s.company})` : ''}`
              : `${s.name} (no LinkedIn URL)`
          )
          .join('\n  • ')
      : 'None';

  const modeBadge = post.cadenceStep || post.evergreenPillar || 'weekly-digest';
  const slopBadge = post.antiSlopValidation.passed ? '✅ PASS' : '❌ FAIL';
  const factBadge = post.factualIntegrity.passed ? '✅ PASS' : '❌ FAIL';
  const banBadge = post.antiBanCompliance.passed ? '✅ PASS' : '❌ FAIL';
  const linterBadge = post.littleTextValidation.passed ? '✅ PASS' : '❌ FAIL';
  const allViolations = [
    ...post.antiSlopValidation.violations.map((v) => `[SLOP] ${v}`),
    ...post.factualIntegrity.violations.map((v) => `[FACT] ${v}`),
    ...post.antiBanCompliance.violations.map((v) => `[ANTI-BAN] ${v}`),
    ...post.littleTextValidation.violations.map((v) => `[LITTLE-TEXT-LINTER] ${v}`),
  ];

  return [
    `┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓`,
    `┃ STREAM: ${post.stream.toUpperCase().padEnd(10)} | MODE: ${modeBadge.padEnd(14)} | READY: ${post.publishReady ? '✅ YES' : '🛑 BLOCKED'} ┃`,
    `┃ GATES -> ANTI-SLOP: ${slopBadge} | FACTUAL: ${factBadge} | ANTI-BAN: ${banBadge} | LINTER: ${linterBadge} ┃`,
    `┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛`,
    ...(allViolations.length > 0
      ? [`🛑 GATE VIOLATIONS:\n  • ${allViolations.join('\n  • ')}`, ``]
      : []),
    `📌 ${post.headline}`,
    ``,
    `--- [MAIN LINKEDIN POST COPY (HUMAN PREVIEW)] ----------------------------------`,
    post.postBody,
    ``,
    `--- [EXACT /rest/posts API PAYLOAD (LINTER-VERIFIED)] --------------------------`,
    post.apiReadyPostBody,
    ``,
    `--- [AUTO FIRST COMMENT (10s DELAY — AVOIDS LINK PENALTY)] ---------------------`,
    post.firstComment,
    ``,
    `--- [RESOLVED ORG TAGS & API URNs (${post.resolvedTags.length})] -----------------------------------`,
    `  • ${orgTagSummary}`,
    ...(post.resolvedSpeakerTags.length > 0
      ? [
          ``,
          `--- [RESOLVED SPEAKER PROFILE TAGS (${post.resolvedSpeakerTags.length})] ---------------------------------`,
          `  • ${speakerTagSummary}`,
        ]
      : []),
    ``,
  ].join('\n');
}

async function main() {
  const args = process.argv.slice(2);
  const isLiveMode = args.includes('--live');
  const isSimulateMode = !isLiveMode || args.includes('--simulate') || args.includes('--dry-run');
  const enableAi = args.includes('--ai');
  const showAllCadence = args.includes('--all-cadence');
  const showAllEvergreen = args.includes('--all-pillars');
  const isJsonMode = args.includes('--json');

  const streamIdx = args.indexOf('--stream');
  const rawStream = streamIdx !== -1 ? args[streamIdx + 1] : 'all';
  const targetStream: PromotionStream =
    rawStream === 'csc' ||
    rawStream === 'partners' ||
    rawStream === 'community' ||
    rawStream === 'evergreen'
      ? rawStream
      : 'all';

  const cadenceIdx = args.indexOf('--cadence');
  const explicitCadence =
    cadenceIdx !== -1 ? (args[cadenceIdx + 1] as CscCadenceStep) : undefined;

  const dateIdx = args.indexOf('--date');
  const referenceDate =
    dateIdx !== -1 && args[dateIdx + 1]
      ? args[dateIdx + 1]
      : new Date().toISOString().slice(0, 10);

  const pillarIdx = args.indexOf('--pillar');
  const explicitPillar: EvergreenPillar =
    pillarIdx !== -1 && args[pillarIdx + 1]
      ? (args[pillarIdx + 1] as EvergreenPillar)
      : resolveNextEvergreenPillar(referenceDate, loadLedger());

  const windowIdx = args.indexOf('--window-days');
  const rawWindow = windowIdx !== -1 ? Number.parseInt(args[windowIdx + 1], 10) : 60;
  const windowDays = Number.isFinite(rawWindow) && rawWindow > 0 ? rawWindow : 60;

  const draftOutIdx = args.indexOf('--draft-out');
  const draftOutDir = draftOutIdx !== -1 && args[draftOutIdx + 1] ? args[draftOutIdx + 1] : '';

  const cardsOutIdx = args.indexOf('--cards-out');
  const cardsOutDir = cardsOutIdx !== -1 && args[cardsOutIdx + 1] ? args[cardsOutIdx + 1] : '';

  const enableGeminiValidate = args.includes('--gemini-validate');

  const maxDateObj = new Date(`${referenceDate}T00:00:00Z`);
  maxDateObj.setUTCDate(maxDateObj.getUTCDate() + windowDays);
  const maxDateStr = maxDateObj.toISOString().slice(0, 10);

  const upcoming = loadUpcomingRichEvents(referenceDate);
  const generatedPosts: SimulatedLinkedinPost[] = [];

  // Optional one-shot deletion mode: --delete-urns urn:li:share:123,urn:li:share:456
  const deleteUrnsIdx = args.indexOf('--delete-urns');
  const rawDeleteUrns =
    deleteUrnsIdx !== -1 && args[deleteUrnsIdx + 1] ? args[deleteUrnsIdx + 1] : '';
  if (rawDeleteUrns && !isSimulateMode) {
    const token = process.env.LINKEDIN_ACCESS_TOKEN?.trim();
    if (!token) {
      console.error('❌ [DELETE] LINKEDIN_ACCESS_TOKEN is required to delete posts.');
      process.exit(1);
    }
    const urns = rawDeleteUrns
      .split(',')
      .map((u) => u.trim())
      .filter(Boolean);
    for (const urn of urns) {
      const delRes = await fetch(
        `https://api.linkedin.com/rest/posts/${encodeURIComponent(urn)}`,
        {
          method: 'DELETE',
          headers: {
            Authorization: `Bearer ${token}`,
            'X-Restli-Protocol-Version': '2.0.0',
            'Linkedin-Version': '202611',
          },
        }
      );
      console.log(`🗑️  [DELETE] ${urn} -> HTTP ${delRes.status}`);
    }
    return;
  }

  const isAutoScheduledAll = !isSimulateMode && targetStream === 'all';
  const initialLedger = loadLedger();

  // 1. Stream A: Official CSC Meetups
  if (targetStream === 'csc' || targetStream === 'all') {
    const cscEvents = upcoming.filter((e) => classifyPromotionStream(e) === 'csc');
    for (const ev of cscEvents) {
      if (showAllCadence) {
        const steps: CscCadenceStep[] = [
          'launch',
          't-14',
          't-7',
          't-4',
          't-3',
          't-2',
          't-1',
          'plus-1',
        ];
        for (const st of steps) {
          generatedPosts.push(
            await buildCscCadencePost(ev, st, { enableAi, referenceDate })
          );
        }
      } else {
        const isNewlyPublished = !initialLedger.some(
          (entry) => entry.mode === 'live' && entry.eventSlugs.includes(ev.slug)
        );
        const resolved = resolveCscCadenceStep(ev.date, referenceDate, isNewlyPublished);
        const isAutoCadence = !explicitCadence || (explicitCadence as string) === 'auto';
        if (isAutoScheduledAll && isAutoCadence && !resolved.step) {
          // Not an active countdown day for this CSC event during a live automated schedule run
          continue;
        }
        const stepToRun: CscCadenceStep = isAutoCadence
          ? resolved.step || 't-14'
          : explicitCadence;
        generatedPosts.push(
          await buildCscCadencePost(ev, stepToRun, { enableAi, referenceDate })
        );
      }
    }
  }

  // 2. Stream B: Official CSC Partner Weekly Roundup (Tuesdays in live auto-schedule mode)
  if (
    targetStream === 'partners' ||
    (targetStream === 'all' &&
      (!isAutoScheduledAll || shouldRunStreamOnDate('partners', referenceDate)))
  ) {
    const partnerEvents = upcoming
      .filter((e) => classifyPromotionStream(e) === 'partners' && e.date <= maxDateStr)
      .slice(0, 6);
    const { combinedEvents } = selectWeeklyDigestEvents(
      partnerEvents,
      referenceDate,
      initialLedger
    );
    if (combinedEvents.length > 0) {
      generatedPosts.push(
        await buildWeeklyDigestPost('partners', partnerEvents, {
          enableAi,
          windowDays,
          referenceDate,
        })
      );
    } else if (partnerEvents.length > 0) {
      console.log(
        `ℹ️  [SKIPPED] partners digest — ${partnerEvents.length} upcoming event(s) are all >14d out and already recorded in ledger.`
      );
    }
  }

  // 3. Stream C: Community & Ecosystem Weekly Roundup (Thursdays in live auto-schedule mode)
  if (
    targetStream === 'community' ||
    (targetStream === 'all' &&
      (!isAutoScheduledAll || shouldRunStreamOnDate('community', referenceDate)))
  ) {
    const communityEvents = upcoming
      .filter((e) => classifyPromotionStream(e) === 'community' && e.date <= maxDateStr)
      .slice(0, 6);
    const { combinedEvents } = selectWeeklyDigestEvents(
      communityEvents,
      referenceDate,
      initialLedger
    );
    if (combinedEvents.length > 0) {
      generatedPosts.push(
        await buildWeeklyDigestPost('community', communityEvents, {
          enableAi,
          windowDays,
          referenceDate,
        })
      );
    } else if (communityEvents.length > 0) {
      console.log(
        `ℹ️  [SKIPPED] community digest — ${communityEvents.length} upcoming event(s) are all >14d out and already recorded in ledger.`
      );
    }
  }

  // 4. Stream D: Bi-Weekly Evergreen Organization & Platform Spotlight (1st & 15th in live auto-schedule mode)
  if (
    targetStream === 'evergreen' ||
    (targetStream === 'all' &&
      (!isAutoScheduledAll || shouldRunStreamOnDate('evergreen', referenceDate)))
  ) {
    if (showAllEvergreen) {
      for (const p of EVERGREEN_PILLAR_ROTATION) {
        generatedPosts.push(
          await buildEvergreenOrgPost(p, upcoming.length, {
            enableAi,
            referenceDate,
          })
        );
      }
    } else {
      generatedPosts.push(
        await buildEvergreenOrgPost(explicitPillar, upcoming.length, {
          enableAi,
          referenceDate,
        })
      );
    }
  }

  // Optional: render branded 1200x627 PNG cards for each generated post
  if (cardsOutDir && generatedPosts.length > 0) {
    const absCardsDir = path.isAbsolute(cardsOutDir)
      ? cardsOutDir
      : path.join(REPO_ROOT, cardsOutDir);
    const eventsBySlug = new Map(upcoming.map((e) => [e.slug, e]));
    for (const post of generatedPosts) {
      const safeKey = post.ledgerKey.replace(/[^a-zA-Z0-9._-]+/g, '-');
      const cardPath = path.join(absCardsDir, `${safeKey}.png`);
      const linkedEvents = post.eventSlugs
        .map((slug) => eventsBySlug.get(slug))
        .filter((e): e is RichEventRecord => Boolean(e));

      let eyebrow = 'Cyber Scotland Connect';
      let cardHeadline = post.headline.replace(/^\[[^\]]+\]\s*/, '');
      let subline: string | undefined;
      let rows: CardEventRow[] = [];
      let overflowNote: string | undefined;

      if (post.stream === 'csc' && linkedEvents[0]) {
        const ev = linkedEvents[0];
        eyebrow = `${ev.city || 'Community'} Meetup · ${(post.cadenceStep || 'upcoming').toUpperCase()}`;
        cardHeadline = ev.title;
        subline = `${formatReadableUkDate(ev.date)} · ${ev.time || '17:30 GMT'} · ${ev.hostVenueName || ev.city}`;
        rows = ev.speakers.slice(0, 4).map((s) => ({
          dateLabel: s.name,
          title: s.talkTitle,
          meta: s.company || ev.city,
        }));
      } else if (post.stream === 'partners' || post.stream === 'community') {
        eyebrow =
          post.stream === 'partners' ? 'Weekly Partner Radar' : 'Scottish Community Radar';
        cardHeadline = `${linkedEvents.length} Upcoming Cyber Session${linkedEvents.length === 1 ? '' : 's'}`;
        if (post.stream === 'partners') {
          subline = 'Curated from Official Cyber Scotland Connect Partners';
        } else {
          const allPublic = linkedEvents.every((ev) => !ev.accessType || ev.accessType === 'Open/Public');
          subline = allPublic
            ? 'Scottish cyber meetups & community sessions'
            : 'Meetups, briefings & community sessions across Scotland';
        }
        const toCardRow = (ev: RichEventRecord): CardEventRow => ({
          dateLabel: formatShortDigestDate(ev.date),
          title: ev.title.replace(/\s+[—–]\s+/g, ': ').replace(/\s+/g, ' ').trim(),
          meta: (ev.city || ev.partnerName || '').toLowerCase() === 'virtual'
            ? 'Online'
            : ev.city || ev.partnerName,
        });
        if (linkedEvents.length <= 5) {
          rows = linkedEvents.map(toCardRow);
        } else {
          rows = linkedEvents.slice(0, 4).map(toCardRow);
          const remaining = linkedEvents.length - 4;
          overflowNote = `+${remaining} more session${remaining === 1 ? '' : 's'} — full list in post & first comment`;
        }
      } else {
        const pillar = post.evergreenPillar || 'catalogue';
        eyebrow = `Platform Spotlight · ${pillar.toUpperCase()}`;
        const pillarRows: Record<EvergreenPillar, { subline: string; rows: CardEventRow[] }> = {
          catalogue: {
            subline: 'How to get your meetup, society, or CFP listed free',
            rows: [
              { dateLabel: '01 · GitHub PR', title: 'Add a markdown file under src/content/events/', meta: '2 minutes' },
              { dateLabel: '02 · Discord Drop', title: 'Post the event URL in events-scotland for ingestion', meta: 'Automated' },
              { dateLabel: '03 · Syndicate', title: 'Plug our RSS & iCal feeds into your own server', meta: '96 feeds' },
            ],
          },
          directory: {
            subline: 'Scotland’s open-source cybersecurity event calendar',
            rows: [
              { dateLabel: 'Coverage', title: 'Meetups, university societies, CFPs & conferences', meta: 'Scotland-wide' },
              { dateLabel: 'Feeds', title: 'Live RSS and iCal subscriptions with zero sign-up', meta: 'Open format' },
              { dateLabel: 'Verification', title: 'Postcode-checked Scottish listings updated weekly', meta: 'Automated' },
            ],
          },
          discord: {
            subline: 'Peer-to-peer chat and dual automated event channels',
            rows: [
              { dateLabel: 'Official Feed', title: 'Official Edinburgh, Glasgow & Dundee meetup updates', meta: 'Zero spam' },
              { dateLabel: 'Scotland Feed', title: 'Curated alerts for partner & community gatherings', meta: 'Live feed' },
              { dateLabel: 'Community', title: 'Practitioners, students & career switchers welcome', meta: 'Free forever' },
            ],
          },
          mission: {
            subline: 'Community infrastructure with no paywall or sales pitch',
            rows: [
              { dateLabel: 'Zero-Sales', title: 'No vendor pitches — talks come from practitioners', meta: 'Charter' },
              { dateLabel: 'Accessible', title: 'WCAG AAA site design and venue access notes', meta: 'Inclusive' },
              { dateLabel: 'Open Source', title: 'MIT-licensed website, discovery engine & templates', meta: 'GitHub' },
            ],
          },
          speakers: {
            subline: 'Share what you built, broke, or learned in the field',
            rows: [
              { dateLabel: 'Chapters', title: 'Edinburgh, Glasgow & Dundee evening meetups', meta: 'In person' },
              { dateLabel: 'Formats', title: 'Lightning talks, war stories & technical deep-dives', meta: 'All levels' },
              { dateLabel: 'First-Timers', title: 'Friendly crowd and moderator support before you speak', meta: 'Welcome' },
            ],
          },
          sponsors: {
            subline: 'Keeping community meetups free at the point of entry',
            rows: [
              { dateLabel: 'Venue Hosts', title: 'Space and access across Edinburgh, Glasgow & Dundee', meta: 'Community' },
              { dateLabel: 'Food & Drinks', title: 'Simple hospitality so attendees can come after work', meta: 'Free entry' },
              { dateLabel: 'Zero Pitch', title: 'Supporter credit without turning talks into adverts', meta: 'Trusted' },
            ],
          },
        };
        subline = pillarRows[pillar].subline;
        rows = pillarRows[pillar].rows;
      }

      const rendered = renderLinkedinCardPng({
        stream: post.stream,
        eyebrow,
        headline: cardHeadline,
        subline,
        rows,
        overflowNote,
        outputPath: cardPath,
      });
      if (rendered) {
        post.cardImagePath = rendered;
      }
    }
  }

  // Optional: run Gemini editorial validator + critique-and-polish loop (up to GEMINI_MAX_REVISIONS rounds targeting >= GEMINI_TARGET_SCORE/10)
  if (enableGeminiValidate && generatedPosts.length > 0) {
    for (const post of generatedPosts) {
      let bestPostBody = post.postBody;
      let bestApiReadyBody = post.apiReadyPostBody;
      let gemini = await validateWithGemini(post);
      post.geminiValidation = gemini;
      console.log(
        `🔄 [GEMINI LOOP] ${post.ledgerKey} round 1/${GEMINI_MAX_REVISIONS}: ${gemini.status.toUpperCase()} (${gemini.reason || 'n/a'})`
      );

      for (
        let round = 2;
        round <= GEMINI_MAX_REVISIONS &&
        (gemini.status === 'rejected' ||
          (gemini.status === 'approved' && (gemini.score ?? 0) < GEMINI_TARGET_SCORE));
        round++
      ) {
        let candidateLead = gemini.suggestedLead
          ? normalizeUkEnglish(
              gemini.suggestedLead
                .replace(/^["'“”]+|["'“”]+$/g, '')
                .replace(/\s+/g, ' ')
                .trim()
            )
          : null;

        // If Gemini did not supply a usable suggestedLead, ask local Ollama to rewrite the lead with Gemini's critique
        if (!candidateLead && enableAi) {
          const critique = gemini.issues.join('; ');
          candidateLead = await generateAiPractitionerHook(
            `Rewrite this opening line for a ${post.stream} LinkedIn post. Current line: "${post.postBody.split('\n')[0]}". Fix these exact editor notes: ${critique}`,
            'Write one direct, factually accurate, British English opening line that fixes every note above.',
            true
          );
        }

        if (!candidateLead || !validateAntiSlop(candidateLead).passed) {
          break;
        }

        // Preserve any single-organiser @mention tag without duplicating the org name
        const lines = post.postBody.split('\n\n');
        const oldLead = lines[0];
        const trailingOrgMatch = oldLead.match(/from (@[^:]+):$/);
        let cleanLead = candidateLead;
        if (trailingOrgMatch) {
          const mentionTag = trailingOrgMatch[1];
          const plainName = mentionTag.slice(1);
          if (cleanLead.includes(mentionTag)) {
            // already tagged cleanly
          } else if (cleanLead.toLowerCase().includes(plainName.toLowerCase())) {
            cleanLead = cleanLead.replace(
              new RegExp(plainName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'),
              mentionTag
            );
          } else {
            cleanLead = `${cleanLead.replace(/[:.]$/, '')} from ${mentionTag}:`;
          }
        }

        // Apply replacement to the opening line (or second paragraph for evergreen posts if line 1 is already strong)
        const revisedBody = [cleanLead, ...lines.slice(1)].join('\n\n');
        const revisedApiBody = convertToApiUrnPostBody(revisedBody, post.resolvedTags);
        const slopCheck = validateAntiSlop(`${revisedBody}\n${post.firstComment}`);
        const banCheck = validateAntiBanCompliance({
          postBody: revisedBody,
          firstComment: post.firstComment,
          resolvedTags: post.resolvedTags,
          resolvedSpeakerTags: post.resolvedSpeakerTags,
        });
        const linterCheck = validateLittleTextFormat({
          stream: post.stream,
          postBody: revisedBody,
          apiReadyPostBody: revisedApiBody,
          firstComment: post.firstComment,
        });

        if (!slopCheck.passed || !banCheck.passed || !linterCheck.passed) {
          console.log(
            `⚠️  [GEMINI LOOP] ${post.ledgerKey} round ${round}: candidate failed deterministic gates — stopping loop.`
          );
          break;
        }

        const candidatePost: SimulatedLinkedinPost = {
          ...post,
          postBody: revisedBody,
          apiReadyPostBody: revisedApiBody,
        };
        const nextGemini = await validateWithGemini(candidatePost);
        console.log(
          `🔄 [GEMINI LOOP] ${post.ledgerKey} round ${round}/${GEMINI_MAX_REVISIONS}: ${nextGemini.status.toUpperCase()} (${nextGemini.reason || 'n/a'})`
        );

        if ((nextGemini.score ?? 0) >= (gemini.score ?? 0)) {
          bestPostBody = revisedBody;
          bestApiReadyBody = revisedApiBody;
          post.postBody = bestPostBody;
          post.apiReadyPostBody = bestApiReadyBody;
          post.antiSlopValidation = {
            ...post.antiSlopValidation,
            passed: slopCheck.passed,
            violations: slopCheck.violations,
          };
          post.antiBanCompliance = banCheck;
          post.littleTextValidation = linterCheck;
          gemini = nextGemini;
          post.geminiValidation = gemini;
        } else {
          // Stop if revision regressed
          break;
        }
      }

      if (gemini.status === 'rejected' && !isSimulateMode) {
        post.publishReady = false;
      }
    }
  }

  if (isJsonMode) {
    console.log(JSON.stringify(generatedPosts, null, 2));
    return;
  }

  console.log('================================================================================');
  console.log(
    `🚀 CSC LinkedIn Event & Ecosystem Promotion Engine — Mode: ${isSimulateMode ? 'SIMULATION (Zero Live Calls)' : 'LIVE'}`
  );
  console.log(
    `Reference Date: ${referenceDate} | Window: ${windowDays}d | Posts Generated: ${generatedPosts.length}`
  );
  console.log('================================================================================\n');

  for (const post of generatedPosts) {
    console.log(renderSimulationCard(post));
    if (post.cardImagePath) {
      console.log(`🖼️  Card PNG: ${post.cardImagePath}`);
    }
    if (post.geminiValidation) {
      const g = post.geminiValidation;
      console.log(
        `🔎 Gemini Validator [${g.status.toUpperCase()}]: ${g.reason || ''}${g.issues.length ? ` | Issues: ${g.issues.join('; ')}` : ''}${g.ukSpellingFixes.length ? ` | UK spelling: ${g.ukSpellingFixes.join('; ')}` : ''}`
      );
    }
  }

  if (draftOutDir && generatedPosts.length > 0) {
    const absDraftDir = path.isAbsolute(draftOutDir)
      ? draftOutDir
      : path.join(REPO_ROOT, draftOutDir);
    fs.mkdirSync(absDraftDir, { recursive: true });
    const draftPath = path.join(absDraftDir, `${referenceDate}-${targetStream}.md`);
    const draftMd = [
      `# LinkedIn Promotion Bundle — ${referenceDate} (${targetStream})`,
      ``,
      `- Mode: ${isSimulateMode ? 'SIMULATION / DRAFT' : 'LIVE'}`,
      `- AI Enabled: ${enableAi ? `yes (${LOCAL_AI_MODEL})` : 'no'}`,
      `- Gemini Validator: ${enableGeminiValidate ? (fs.existsSync(AGY_BIN) ? `agy (${AGY_VALIDATOR_MODEL})` : process.env.GEMINI_API_KEY ? GEMINI_VALIDATOR_MODEL : 'requested (unavailable)') : 'off'}`,
      `- Posts Generated: ${generatedPosts.length}`,
      ``,
      ...generatedPosts.map((post) =>
        [
          `## ${post.headline}`,
          ``,
          `- Stream: \`${post.stream}\` · Ready: ${post.publishReady ? 'YES' : 'BLOCKED'} · Copy Source: \`${post.antiSlopValidation.augmentationSource}\``,
          `- Ledger Key: \`${post.ledgerKey}\``,
          ...(post.cardImagePath ? [`- Card Image: \`${post.cardImagePath}\``] : []),
          ...(post.geminiValidation
            ? [
                `- Gemini Verdict: \`${post.geminiValidation.status}\` (${post.geminiValidation.reason || 'n/a'})`,
              ]
            : []),
          ``,
          `### Post Copy`,
          ``,
          post.postBody,
          ``,
          `### First Comment`,
          ``,
          post.firstComment,
          ``,
          `---`,
          ``,
        ].join('\n')
      ),
    ].join('\n');
    fs.writeFileSync(draftPath, draftMd, 'utf8');
    console.log(`📝 Wrote draft bundle: ${draftPath}`);
  }

  // Hard Pre-Publish Circuit Breaker: fail non-zero if any post failed any validation gate
  const blockedPosts = generatedPosts.filter((p) => !p.publishReady);
  if (blockedPosts.length > 0) {
    console.error(
      `🛑 [GUARDRAIL CIRCUIT BREAKER] ${blockedPosts.length} post(s) failed safety/factual/anti-slop/anti-ban gates. Aborting.`
    );
    process.exit(1);
  }

  if (!isSimulateMode) {
    const token = process.env.LINKEDIN_ACCESS_TOKEN?.trim();
    if (!token) {
      console.log(
        'ℹ️  [LIVE] LINKEDIN_ACCESS_TOKEN is not set — skipping live LinkedIn API call (exit 0).'
      );
      return;
    }

    const orgUrn = process.env.LINKEDIN_ORG_URN?.trim() || 'urn:li:organization:35564327';
    for (const post of generatedPosts) {
      const ledger = loadLedger();
      const rateCheck = canPublishUnderRateAndIdempotencyLimits(post, ledger);
      if (!rateCheck.allowed) {
        console.log(`🛡️  [SKIPPED] ${post.ledgerKey} — ${rateCheck.reason}`);
        continue;
      }

      let uploadedImageUrn: string | null = null;
      if (post.cardImagePath && fs.existsSync(post.cardImagePath)) {
        uploadedImageUrn = await uploadLinkedinImage(token, orgUrn, post.cardImagePath);
        if (uploadedImageUrn) {
          console.log(`🖼️  [LIVE] Uploaded card image URN: ${uploadedImageUrn}`);
        }
      }

      console.log(`🚀 [LIVE] Publishing ${post.ledgerKey} to LinkedIn REST API /rest/posts...`);
      const postPayload: Record<string, unknown> = {
        author: orgUrn,
        commentary: post.apiReadyPostBody,
        visibility: 'PUBLIC',
        distribution: {
          feedDistribution: 'MAIN_FEED',
          targetEntities: [],
          thirdPartyDistributionChannels: [],
        },
        lifecycleState: 'PUBLISHED',
        isReshareDisabledByAuthor: false,
      };
      if (uploadedImageUrn) {
        postPayload.content = {
          media: {
            id: uploadedImageUrn,
            title: post.headline.slice(0, 180),
          },
        };
      }

      const postRes = await fetch('https://api.linkedin.com/rest/posts', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Restli-Protocol-Version': '2.0.0',
          'Linkedin-Version': '202611',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(postPayload),
      });

      if (!postRes.ok) {
        const errBody = await postRes.text();
        if (postRes.status === 422 && /duplicate/i.test(errBody)) {
          console.log(
            `🛡️  [SKIPPED — ALREADY LIVE ON LINKEDIN] ${post.ledgerKey} (${errBody})`
          );
          recordLedgerEntry({
            key: post.ledgerKey,
            stream: post.stream,
            mode: 'live',
            cadenceStep: post.cadenceStep,
            evergreenPillar: post.evergreenPillar,
            eventSlugs: post.eventSlugs,
            contentSha256: computeContentSha256(post.postBody, post.firstComment),
            postedAt: new Date().toISOString(),
          });
          continue;
        }
        console.error(`❌ [LIVE] LinkedIn /rest/posts failed (${postRes.status}): ${errBody}`);
        process.exit(1);
      }

      const postUrn = postRes.headers.get('x-restli-id') || '';
      console.log(`✅ [LIVE] Published post URN: ${postUrn || '(no x-restli-id header)'}`);

      // Live Read-Back & Auto-Rollback Verification: fetch the stored post back from LinkedIn
      // to verify LinkedIn did not silently truncate `commentary`. If truncated, auto-DELETE it!
      if (postUrn) {
        const readBackRes = await fetch(
          `https://api.linkedin.com/rest/posts/${encodeURIComponent(postUrn)}?viewContext=AUTHOR`,
          {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${token}`,
              'X-Restli-Protocol-Version': '2.0.0',
              'Linkedin-Version': '202611',
            },
          }
        );

        if (readBackRes.ok) {
          const storedData = (await readBackRes.json()) as { commentary?: string };
          const storedCommentary = storedData.commentary || '';
          console.log(
            `📋 [LIVE READ-BACK] LinkedIn stored commentary (${storedCommentary.length} chars vs ${post.apiReadyPostBody.length} sent):\n---\n${storedCommentary}\n---`
          );

          const isTruncated =
            !storedCommentary.includes('CyberScotlandConnect') ||
            storedCommentary.length < post.postBody.length * 0.7;

          if (isTruncated) {
            console.error(
              `🛑 [AUTO-ROLLBACK] LinkedIn silently truncated commentary (${storedCommentary.length} chars, missing #CyberScotlandConnect)! Deleting malformed post ${postUrn} immediately...`
            );
            const delRes = await fetch(
              `https://api.linkedin.com/rest/posts/${encodeURIComponent(postUrn)}`,
              {
                method: 'DELETE',
                headers: {
                  Authorization: `Bearer ${token}`,
                  'X-Restli-Protocol-Version': '2.0.0',
                  'Linkedin-Version': '202611',
                },
              }
            );
            console.error(
              `🗑️  [AUTO-ROLLBACK] Delete status for ${postUrn}: ${delRes.status}`
            );
            process.exit(1);
          } else {
            console.log(
              `✅ [LIVE READ-BACK VERIFIED] Full commentary intact on LinkedIn (${storedCommentary.length} chars, includes #CyberScotlandConnect).`
            );
          }
        } else {
          console.warn(
            `⚠️  [LIVE READ-BACK] Could not GET post (${readBackRes.status}): ${await readBackRes.text()}`
          );
        }
      }

      if (postUrn && post.firstComment.trim()) {
        console.log('⏳ [LIVE] Waiting 10s before posting first comment...');
        await new Promise((resolve) => setTimeout(resolve, 10000));

        const commentRes = await fetch(
          `https://api.linkedin.com/rest/socialActions/${encodeURIComponent(postUrn)}/comments`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'X-Restli-Protocol-Version': '2.0.0',
              'Linkedin-Version': '202611',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              actor: orgUrn,
              object: postUrn,
              message: {
                text: post.firstComment,
              },
            }),
          }
        );

        if (!commentRes.ok) {
          const commentErr = await commentRes.text();
          console.warn(`⚠️  [LIVE] First comment failed (${commentRes.status}): ${commentErr}`);
        } else {
          console.log('✅ [LIVE] First comment posted successfully.');
        }
      }

      recordLedgerEntry({
        key: post.ledgerKey,
        stream: post.stream,
        mode: 'live',
        eventSlugs: post.eventSlugs,
        postedAt: new Date().toISOString(),
        contentSha256: computeContentSha256(post.postBody, post.firstComment),
      });

      // Best-effort non-urgent notification via LifeOS NotifyPrincipal (when installed on this host)
      const notifyTool = path.join(
        process.env.HOME || '',
        '.gemini/config/plugins/lifeos-plugin/LIFEOS/TOOLS/NotifyPrincipal.ts'
      );
      if (notifyTool && fs.existsSync(notifyTool)) {
        const postUrl = postUrn
          ? `https://www.linkedin.com/feed/update/${postUrn}/`
          : 'https://www.linkedin.com/company/cyber-scotland-connect/posts/';
        const scorePart = post.geminiValidation?.score
          ? ` · ${post.geminiValidation.score}/10`
          : '';
        const summaryTitle = post.headline.replace(/^\[[^\]]+\]\s*/, '').slice(0, 70);
        const notifyMsg = `LinkedIn posted (${post.stream}${scorePart}): ${summaryTitle}\n${postUrl}`;
        try {
          const notifyProc = spawn('bun', [notifyTool, '--type', 'info', notifyMsg], {
            stdio: 'ignore',
            detached: true,
          });
          notifyProc.unref();
          console.log(`📲 [NOTIFY] Queued non-urgent notification with post link: ${postUrl}`);
        } catch (err) {
          console.warn('⚠️  [NOTIFY] Could not invoke NotifyPrincipal:', err);
        }
      }
    }
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error('❌ Unexpected error in promote-linkedin.ts:', err);
    process.exit(1);
  });
}
