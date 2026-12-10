#!/usr/bin/env node
/**
 * Score Wave 1 Home Health & Hospice agencies (0-100), assign Tier 1 / Tier 2 / Tier 3,
 * export actionable CSVs + top-2500 missing-website queue, and generate nexus-import-504.xlsx.
 */

import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyEmail, dropSharedEmails, isAcceptableEmail, readiness } from './email_rules.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DATA_DIR = join(ROOT, 'data/national_504');
const WAVE1_CSV = join(DATA_DIR, 'wave1_medicare_independent.csv');
// Physician groups, therapy, behavioural health, chiropractic and nursing homes, from build_practice_master.py.
const WAVE2_CSV = join(DATA_DIR, 'wave2_practices_independent.csv');
const WEBSITES_CACHE = join(DATA_DIR, 'websites_cache.json');
const CRAWL_CACHE = join(DATA_DIR, 'crawl_cache.json');
const MX_CACHE = join(DATA_DIR, 'mx_cache.json');

const { writeXlsx } = await import(join(ROOT, 'js/xlsx.js'));
const { workbookSheets } = await import(join(ROOT, 'js/spreadsheet.js'));
const { emptyDocument } = await import(join(ROOT, 'js/store.js'));

const LEGACY_CMS = new Set(['WordPress', 'Drupal', 'Joomla', 'PHP (custom)', 'ASP.NET']);
const ASSOC_STATES = new Set(['TX', 'CA', 'FL', 'OH', 'IL', 'PA', 'MI', 'NC', 'GA', 'VA', 'NY', 'MA', 'AZ', 'CO', 'IN']);
const EHR_VENDORS = ['Axxess', 'WellSky', 'HomecareHomebase', 'AlayaCare', 'MatrixCare', 'AxisCare', 'ClearCare', 'Brightree', 'Netsmart'];
const PALETTE = ['#6366f1', '#14b8a6', '#3b82f6', '#f59e0b', '#ef4444', '#8b5cf6', '#10b981', '#f97316'];

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  const [header, ...body] = rows;
  return body.filter((r) => r.length > 1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])));
}

function csvCell(v) {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const toCsv = (cols, rows) => [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\n') + '\n';

// One rough size number across provider types: Medicare episodes, hospice patients, clinicians or beds.
const volumeOf = (r) => Number(r.hh_episodes || 0) + Number(r.hospice_patients || 0) + Number(r.clinicians || 0) + Number(r.beds || 0);

const TYPE_LABELS = {
  'home-health': 'Home Health', hospice: 'Hospice', 'physician-group': 'Physician Group', therapy: 'Therapy',
  'behavioral-health': 'Behavioral Health', chiropractic: 'Chiropractic', 'nursing-home': 'Nursing Home', other: 'Other',
};

function domainOf(url) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

function yearOf(dateStr) {
  const m = String(dateStr || '').match(/\b(20\d{2}|19\d{2})\b/);
  return m ? Number(m[1]) : 0;
}

function scoreRecord(r, crawl) {
  const ep = Number(r.hh_episodes || 0);
  const hosp = Number(r.hospice_patients || 0);
  const clinicians = Number(r.clinicians || 0);
  const beds = Number(r.beds || 0);
  const sites = Number(r.group_sites || 1);

  // 1. Size / Urgency (0-25)
  let sizePts = 4;
  if (r.size_tier === 'tier-2027') {
    sizePts = ep >= 500 || hosp >= 200 || sites >= 3 || clinicians >= 30 || beds >= 60 ? 25 : 20;
  } else if (r.size_tier === 'tier-2027-likely') {
    sizePts = 12;
  }

  // 2. Website Pain (0-25)
  let painPts = 0;
  if (Number(crawl.pdf_forms || 0) > 0) painPts += 8;
  if (crawl.overlay === 'yes') painPts += 6;
  if (LEGACY_CMS.has(crawl.platform) || crawl.platform === 'unknown' || crawl.platform === 'blocked') painPts += 5;
  if (crawl.https === false || crawl.no_lang === 'yes') painPts += 3;
  if (Number(crawl.imgs_no_alt || 0) >= 5 || Number(crawl.fields_unlabelled || 0) >= 2) painPts += 3;
  painPts = Math.min(25, painPts);

  // 3. Independence (0-15)
  const indepPts = sites === 1 ? 15 : sites <= 3 ? 12 : 9;

  // 4. Route-In / Tech Signal (0-15)
  let routePts = 0;
  const vendors = crawl.vendors || '';
  if (EHR_VENDORS.some((v) => vendors.includes(v))) routePts += 8;
  if (crawl.has_referral === 'yes' || crawl.has_careers === 'yes') routePts += 4;
  if (ASSOC_STATES.has(r.state)) routePts += 3;
  routePts = Math.min(15, routePts);

  // 5. Reachable Decision-Maker (0-10)
  let reachPts = 0;
  if (crawl.email) reachPts += 6;
  if (r.auth_official_name) reachPts += 4;

  // 6. Signs of Change (0-10)
  let changePts = 0;
  if (yearOf(r.last_update_date) >= 2025) changePts += 6;
  if (yearOf(r.certification_date) >= 2024 || yearOf(r.enumeration_date) >= 2024) changePts += 4;
  changePts = Math.min(10, changePts);

  const total = sizePts + painPts + indepPts + routePts + reachPts + changePts;
  return { total, sizePts, painPts, indepPts, routePts, reachPts, changePts };
}

function crmPhone(p) {
  const d = String(p || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  return d.length === 10 ? `+1 ${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}` : '';
}

async function main() {
  const wave1 = parseCsv(await readFile(WAVE1_CSV, 'utf8'));
  if (existsSync(WAVE2_CSV)) wave1.push(...parseCsv(await readFile(WAVE2_CSV, 'utf8')));
  const webCache = existsSync(WEBSITES_CACHE) ? JSON.parse(await readFile(WEBSITES_CACHE, 'utf8')) : {};
  const crawlCache = existsSync(CRAWL_CACHE) ? JSON.parse(await readFile(CRAWL_CACHE, 'utf8')) : {};

  // Split into verified-website accounts (deduped by domain) vs missing-website queue
  const byDomain = new Map();
  const missingSite = [];

  for (const r of wave1) {
    const w = webCache[r.ccn];
    if (!w?.url) {
      missingSite.push(r);
      continue;
    }
    const dom = domainOf(w.url);
    if (!dom) {
      missingSite.push(r);
      continue;
    }
    const vol = volumeOf(r);
    const prev = byDomain.get(dom);
    if (!prev || vol > prev._vol) {
      byDomain.set(dom, {
        ...r,
        _vol: vol,
        domain: dom,
        website: w.url,
        website_method: w.method || '',
        website_verified_by: w.verified || '',
        location_ccns: prev ? `${prev.location_ccns}; ${r.ccn}` : r.ccn,
      });
    } else if (prev) {
      prev.location_ccns = `${prev.location_ccns}; ${r.ccn}`;
    }
  }

  // Re-check every cached email against the current rules: own-domain or webmail only, and never one that is
  // shared between websites. Cached crawls made before these rules existed contain vendor and font-credit addresses.
  const mxCache = existsSync(MX_CACHE) ? JSON.parse(await readFile(MX_CACHE, 'utf8')) : {};
  const emailRows = [...byDomain.values()].map((r) => {
    const raw = String(crawlCache[r.domain]?.email || '').trim().toLowerCase();
    return { domain: r.domain, raw, published_email: isAcceptableEmail(raw, r.domain) ? raw : '' };
  });
  const emailsFound = emailRows.filter((e) => e.raw).length;
  const emailsRejected = emailRows.filter((e) => e.raw && !e.published_email).length;
  const emailsShared = dropSharedEmails(emailRows);
  const emailFor = new Map(emailRows.map((e) => [e.domain, e.published_email]));

  const scored = [];
  for (const r of byDomain.values()) {
    const email = emailFor.get(r.domain) || '';
    const crawl = { ...(crawlCache[r.domain] || {}), email };
    const mx = email ? mxCache[email.split('@')[1]] : undefined;
    const mxOk = mx === true ? 'yes' : mx === false ? 'no' : '';
    const ready = readiness({ sizeTier: r.size_tier, email, emailKind: classifyEmail(email), mxOk, personName: r.auth_official_name, websiteVerifiedBy: r.website_verified_by });
    const s = scoreRecord(r, crawl);
    const signalsSummary = [
      crawl.pdf_forms ? `${crawl.pdf_forms} PDF form(s)` : '',
      crawl.overlay === 'yes' ? 'accessibility overlay widget' : '',
      crawl.no_lang === 'yes' ? 'missing html lang' : '',
      Number(crawl.imgs_no_alt || 0) >= 5 ? `${crawl.imgs_no_alt} imgs without alt` : '',
      Number(crawl.fields_unlabelled || 0) >= 2 ? `${crawl.fields_unlabelled} unlabelled inputs` : '',
    ].filter(Boolean).join('; ');

    scored.push({
      priority_score: s.total,
      account_tier: 'tier-3',
      readiness: ready.status,
      research_needs: ready.needs.join('; '),
      size_tier: r.size_tier,
      agency_type: r.agency_type,
      business_name: r.business_name,
      legal_name: r.legal_name,
      dba_names: r.dba_names,
      domain: r.domain,
      website: r.website,
      website_method: r.website_method,
      website_verified_by: r.website_verified_by,
      published_email: email,
      email_kind: classifyEmail(email),
      email_mx_ok: mxOk,
      email_source_url: email ? crawl.email_source_url || '' : '',
      phone: r.phone_fmt,
      auth_official_name: r.auth_official_name,
      auth_official_title: r.auth_official_title,
      auth_official_phone: r.auth_official_phone,
      address: r.address,
      city: r.city,
      state: r.state,
      county: r.county,
      zip: r.zip,
      mailing_address: r.mailing_address,
      ccn: r.ccn,
      location_ccns: r.location_ccns,
      npi: r.npi,
      ownership_type: r.ownership_type,
      certification_date: r.certification_date,
      hh_episodes: r.hh_episodes,
      cahps_volume: r.cahps_volume,
      hospice_patients: r.hospice_patients,
      clinicians: r.clinicians || '',
      beds: r.beds || '',
      specialty: r.specialty || '',
      group_sites: r.group_sites,
      services: r.services,
      platform: crawl.platform || 'not_checked',
      https: crawl.https === false ? 'no' : crawl.https === true ? 'yes' : '',
      vendors: crawl.vendors || '',
      has_careers: crawl.has_careers || '',
      has_referral: crawl.has_referral || '',
      overlay: crawl.overlay || '',
      pdf_forms: crawl.pdf_forms || 0,
      access_signals_ranking_only: signalsSummary,
      score_breakdown: `size=${s.sizePts} pain=${s.painPts} indep=${s.indepPts} route=${s.routePts} reach=${s.reachPts} change=${s.changePts}`,
    });
  }

  scored.sort((a, b) => b.priority_score - a.priority_score || volumeOf(b) - volumeOf(a));

  // Tier 1: Top 200 with size_tier != tier-2028 & named auth official
  let t1 = 0;
  for (const r of scored) {
    if (t1 >= 200) break;
    if (r.size_tier !== 'tier-2028' && r.auth_official_name && r.phone) {
      r.account_tier = 'tier-1';
      t1++;
    }
  }
  // Tier 2: Next 2,000 with published business email (or reachable phone + high score)
  let t2 = 0;
  for (const r of scored) {
    if (r.account_tier !== 'tier-3') continue;
    if (t2 >= 2000) break;
    if (r.published_email && r.size_tier !== 'tier-2028') {
      r.account_tier = 'tier-2';
      t2++;
    }
  }
  // If fewer than 2,000 had published emails, fill remaining Tier 2 slots with highest-score tier-2027 accounts
  for (const r of scored) {
    if (r.account_tier !== 'tier-3') continue;
    if (t2 >= 2000) break;
    if (r.size_tier === 'tier-2027') {
      r.account_tier = 'tier-2';
      t2++;
    }
  }

  const OUT_COLS = Object.keys(scored[0] || {});
  const tier1 = scored.filter((r) => r.account_tier === 'tier-1');
  const tier2 = scored.filter((r) => r.account_tier === 'tier-2');

  await writeFile(join(DATA_DIR, 'tier1_top200.csv'), toCsv(OUT_COLS, tier1));
  await writeFile(join(DATA_DIR, 'tier2_top2000.csv'), toCsv(OUT_COLS, tier2));
  await writeFile(join(DATA_DIR, 'wave1_scored_all.csv'), toCsv(OUT_COLS, scored));

  // Export top 2,500 highest-volume missing-website agencies (matches Serper free 2,500 tier)
  missingSite.sort((a, b) => volumeOf(b) - volumeOf(a));
  const topMisses = missingSite.slice(0, 2500);
  if (topMisses.length) {
    await writeFile(join(DATA_DIR, 'wave1_no_website_top2500.csv'), toCsv(Object.keys(topMisses[0]), topMisses));
  }

  // Build nexus-import-504.xlsx (Tier 1 + Tier 2 for CRM actionability)
  const crmExportRows = [...tier1, ...tier2];
  const crmCompanies = [];
  const crmContacts = [];
  const tagSet = new Set();
  const usedCompNames = new Set();
  const slugTag = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9+.-]+/g, '-').replace(/^-|-$/g, '');

  for (const r of crmExportRows) {
    let compName = r.business_name.trim();
    if (usedCompNames.has(compName.toLowerCase())) compName = `${compName} (${r.city}, ${r.state})`;
    let n = 2;
    const base = compName;
    while (usedCompNames.has(compName.toLowerCase())) compName = `${base} ${n++}`;
    usedCompNames.add(compName.toLowerCase());

    const notes = [
      `Section 504 Wave 1 (${r.account_tier}, ${r.size_tier}). Priority ${r.priority_score}/100 (${r.score_breakdown}).`,
      `CMS CCN: ${r.location_ccns} | NPI: ${r.npi || 'n/a'} | Ownership: ${r.ownership_type}.`,
      Number(r.hh_episodes) > 0 ? `Medicare HH Episodes: ${r.hh_episodes}.` : '',
      Number(r.hospice_patients) > 0 ? `Medicare Hospice Patients (CAHPS denom): ${r.hospice_patients}.` : '',
      `Site: ${r.platform} (HTTPS: ${r.https || 'unknown'}).`,
      r.vendors ? `Detected vendors: ${r.vendors}.` : '',
      r.access_signals_ranking_only ? `Ranking signals (run scanner before quoting): ${r.access_signals_ranking_only}.` : '',
      `Address: ${r.address}, ${r.city}, ${r.state} ${r.zip}.`,
      r.email_source_url ? `Email source: ${r.email_source_url}` : '',
    ].filter(Boolean).join('\n');

    crmCompanies.push(['', compName, r.website, TYPE_LABELS[r.agency_type] || 'Other', notes]);

    const tags = [
      'list-504',
      r.account_tier,
      r.size_tier,
      `type-${r.agency_type || 'other'}`,
      slugTag(r.state),
      r.platform && r.platform !== 'unknown' ? slugTag(r.platform) : '',
      r.overlay === 'yes' ? 'overlay' : '',
      Number(r.pdf_forms) > 0 ? 'pdf-forms' : '',
    ].filter(Boolean);
    tags.forEach((t) => tagSet.add(t));

    const contactName = r.auth_official_name || `${r.business_name} (Administrator)`;
    const contactTitle = r.auth_official_title || 'Administrator';
    const contactPhone = crmPhone(r.auth_official_phone) || crmPhone(r.phone);
    crmContacts.push([
      '',
      contactName,
      r.published_email,
      contactPhone,
      compName,
      contactTitle,
      'Prospect',
      'Section 504 Wave 1 2026-12',
      tags.join(', '),
      notes,
    ]);
  }

  const crmTags = [...tagSet].sort().map((name, i) => ['', name, PALETTE[i % PALETTE.length]]);
  const now = new Date();
  const template = workbookSheets(emptyDocument(), { blank: true, workspace: 'nextwebsite.co', now });
  const sheets = template
    .filter((s) => s.notes || ['Companies', 'Contacts', 'Tags'].includes(s.name))
    .map((s) => {
      if (s.name === 'Companies') return { ...s, rows: crmCompanies };
      if (s.name === 'Contacts') return { ...s, rows: crmContacts };
      if (s.name === 'Tags') return { ...s, rows: crmTags };
      return s;
    });

  await writeFile(join(DATA_DIR, 'nexus-import-504.xlsx'), await writeXlsx(sheets, { now }));

  const summary = {
    wave1_total_independent: wave1.length,
    verified_unique_websites: scored.length,
    missing_websites: missingSite.length,
    tier1_count: tier1.length,
    tier1_with_published_email: tier1.filter((r) => r.published_email).length,
    tier1_with_auth_official: tier1.filter((r) => r.auth_official_name).length,
    tier2_count: tier2.length,
    tier2_with_published_email: tier2.filter((r) => r.published_email).length,
    total_with_published_email: scored.filter((r) => r.published_email).length,
    by_type: Object.fromEntries(Object.keys(TYPE_LABELS).map((k) => [k, { on_list: wave1.filter((r) => r.agency_type === k).length, with_website: scored.filter((r) => r.agency_type === k).length, sendable: scored.filter((r) => r.agency_type === k && r.readiness === 'sendable').length }])),
    readiness: Object.fromEntries(['sendable', 'research', 'nurture'].map((k) => [k, scored.filter((r) => r.readiness === k).length])),
    research_needs: Object.fromEntries(['website-check', 'email', 'better-email', 'working-email', 'person'].map((k) => [k, scored.filter((r) => r.research_needs.split('; ').includes(k)).length])),
    sendable_by_tier: Object.fromEntries(['tier-1', 'tier-2', 'tier-3'].map((k) => [k, scored.filter((r) => r.readiness === 'sendable' && r.account_tier === k).length])),
    emails_mx_checked: scored.filter((r) => r.email_mx_ok).length,
    emails_in_crawl_cache: emailsFound,
    emails_rejected_third_party_or_junk: emailsRejected,
    emails_dropped_shared_across_sites: emailsShared,
    emails_by_kind: Object.fromEntries(['named', 'role', 'webmail'].map((k) => [k, scored.filter((r) => r.email_kind === k).length])),
    tier1_tier2_emails_by_kind: Object.fromEntries(['named', 'role', 'webmail'].map((k) => [k, crmExportRows.filter((r) => r.email_kind === k).length])),
    total_with_overlay: scored.filter((r) => r.overlay === 'yes').length,
    total_with_pdf_forms: scored.filter((r) => Number(r.pdf_forms) > 0).length,
    states_represented_in_tier1_tier2: new Set(crmExportRows.map((r) => r.state)).size,
  };
  await writeFile(join(DATA_DIR, 'final_summary.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

main();
