#!/usr/bin/env python3
"""
Build the national US Home Health & Hospice Section 504 master dataset.

Joins CMS Provider Data (Home Health Care Agencies, HHCAHPS, Hospice General Info,
Hospice Provider Data) with the national NPPES NPI archive to attach DBAs,
Authorized Officials, parent TINs, and secondary locations, filters out hospital
systems and chains (>5 locations), sizes agencies for the May 11, 2027 deadline,
and exports both the Wave 1 Medicare-certified list and a secondary Medicaid/PAS pool.
"""

import csv
import io
import json
import os
import re
import zipfile
from collections import Counter, defaultdict

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT_DIR = os.path.join(REPO_ROOT, "data", "national_504")
RAW_DIR = os.path.join(OUT_DIR, "raw")

NPPES_ZIP = os.path.join(RAW_DIR, "nppes_nov_2026.zip")
HH_CSV = os.path.join(RAW_DIR, "HH_Provider_Oct2026.csv")
HHCAHPS_CSV = os.path.join(RAW_DIR, "HHCAHPS_Provider_Oct2026.csv")
HOSP_GEN_CSV = os.path.join(RAW_DIR, "Hospice_General-Information_Nov2026.csv")
HOSP_PROV_CSV = os.path.join(RAW_DIR, "Hospice_Provider_Nov2026.csv")

US_STATES = {
    "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "DC", "FL", "GA", "HI", "ID",
    "IL", "IN", "IA", "KS", "KY", "LA", "ME", "MD", "MA", "MI", "MN", "MS", "MO",
    "MT", "NE", "NV", "NH", "NJ", "NM", "NY", "NC", "ND", "OH", "OK", "OR", "PA",
    "RI", "SC", "SD", "TN", "TX", "UT", "VT", "VA", "WA", "WV", "WI", "WY",
}

TARGET_TAXONOMIES = {
    "251E00000X": "Home Health",
    "251G00000X": "Hospice Care, Community Based",
    "253Z00000X": "In Home Supportive Care",
    "251J00000X": "Nursing Care",
    "251F00000X": "Home Infusion",
}

EXCLUDE_NAME_RE = re.compile(
    r"\b(HOSPITAL|HOSPITALS|HEALTH ?(CARE )?SYSTEMS?|MEDICAL CENTER|UNIVERSITY|COLLEGE|"
    r"SCHOOL OF|REGENTS|KAISER|VETERANS|VA MEDICAL|COUNTY OF|CITY OF|STATE OF|"
    r"DEPARTMENT OF|DEPT OF|TRIBE|TRIBAL|INDIAN HEALTH|ANESTHESIA|EMERGENCY|RADIOLOGY|"
    r"PATHOLOGY|LABORATOR(Y|IES)|AMBULANCE)\b",
    re.I,
)

# Hospital-owned home care arms whose names avoid the generic words above.
HEALTH_SYSTEMS_RE = re.compile(
    r"\b(TOWER HEALTH|MEDSTAR|MASS GENERAL|BRIGHAM|CLEVELAND CLINIC|JOHNS HOPKINS|NORTHWELL|GEISINGER|UPMC|"
    r"SENTARA|OCHSNER|BANNER HEALTH|DIGNITY HEALTH|COMMONSPIRIT|BON SECOURS|HENRY FORD|COREWELL|SPECTRUM HEALTH|"
    r"PENN MEDICINE|MOUNT SINAI|NYU LANGONE|CEDARS[- ]SINAI|SCRIPPS|SHARP HEALTHCARE|UCHEALTH|BAYLOR SCOTT|"
    r"MEMORIAL HERMANN|TEXAS HEALTH RESOURCES|HOUSTON METHODIST|ADVOCATE AURORA|ADVOCATE HEALTH ?CARE|AURORA HEALTH|ALLINA|ESSENTIA|SANFORD HEALTH|"
    r"UNITYPOINT|MERCYONE|SSM HEALTH|BJC|NORTHWESTERN MEDICINE|RUSH UNIVERSITY|YALE NEW HAVEN|HARTFORD HEALTHCARE|"
    r"WELLSPAN|LEHIGH VALLEY HEALTH|JEFFERSON HEALTH|INOVA|VCU HEALTH|WAKEMED|PRISMA HEALTH|PIEDMONT HEALTHCARE|"
    r"ORLANDO HEALTH|BAPTIST HEALTH|TAMPA GENERAL|MULTICARE|PEACEHEALTH|LEGACY HEALTH|STANFORD HEALTH|UC HEALTH)\b",
    re.I,
)


# Groups with more sites than this are treated as chains and kept in the excluded file. Agreed 10 Dec 2026.
MAX_GROUP_SITES = 10


def real_tin(val: str) -> str:
    """NPPES masks most parent TINs with a placeholder such as <UNAVAIL>. A masked value is no TIN at all."""
    v = (val or "").strip()
    return "" if not v or v.startswith("<") or not re.search(r"\d", v) else v


def real_name(val: str) -> str:
    """Drop NPPES placeholders such as <UNAVAIL> from name fields."""
    v = (val or "").strip()
    return "" if v.startswith("<") else v


NATIONAL_BRANDS_RE = re.compile(
    r"\b(AMEDISYS|ENHABIT|LHC GROUP|KINDRED|GENTIVA|BAYADA|INTERIM HEALTHCARE|COMPASSUS|"
    r"VITAS|ACCENTCARE|ELARA CARING|AVEANNA|CENTERWELL|ADDUS|PRUITT|BROOKDALE|ENCOMPASS|"
    r"OPTION CARE|MAXIM HEALTHCARE|SUNCREST|INNOVIVE|HOSPICE OF THE VALLEY|CHRISTUS|"
    r"ADVENTHEALTH|PROVIDENCE|TRINITY HEALTH|ASCENSION|BAYCARE|INTERMOUNTAIN|SUTTER|"
    r"ATRIUM HEALTH|NOVANT|MAYO CLINIC|HEARTLAND HOSPICE|PROMEDICA|BRIGHTSPRING|"
    r"SEASONS HOSPICE|ANGMAR)\b",
    re.I,
)

LEGAL_SUFFIX_RE = re.compile(
    r"\b(LLC|L\.L\.C\.|PLLC|P\.L\.L\.C\.|INC|INCORPORATED|CORP|CORPORATION|CO|"
    r"LTD|LP|LLP|PC|PA|THE|OF|AND|DBA)\b",
    re.I,
)


def norm_phone(val: str) -> str:
    """Return normalized 10-digit US phone string or empty string."""
    d = re.sub(r"\D", "", val or "")
    if len(d) == 11 and d.startswith("1"):
        d = d[1:]
    return d if len(d) == 10 else ""


def format_phone(d: str) -> str:
    """Format 10-digit phone as XXX-XXX-XXXX."""
    return f"{d[:3]}-{d[3:6]}-{d[6:]}" if len(d) == 10 else ""


def norm_name(val: str) -> str:
    """Normalize organization name for fuzzy matching."""
    cleaned = LEGAL_SUFFIX_RE.sub(" ", (val or "").upper().replace("&", " AND "))
    return re.sub(r"[^A-Z0-9]", "", cleaned)


def name_tokens(val: str) -> set[str]:
    """Return meaningful uppercase word tokens for organization name matching."""
    cleaned = LEGAL_SUFFIX_RE.sub(" ", (val or "").upper())
    return {t for t in re.findall(r"[A-Z0-9]{2,}", cleaned) if t not in {"HOME", "HEALTH", "CARE", "HOSPICE", "SERVICES", "AGENCY"}}


def norm_addr_key(addr: str, zip_code: str) -> str:
    """Build street-number + zip5 key for address matching."""
    z5 = (zip_code or "").strip()[:5]
    m = re.match(r"^\s*(\d+)", addr or "")
    return f"{m.group(1)}|{z5}" if m and len(z5) == 5 else ""


def parse_int(val: str) -> int:
    """Parse integer from formatted strings like '1,608' or return 0."""
    s = re.sub(r"[^\d]", "", str(val or ""))
    return int(s) if s else 0


def load_hhcahps() -> dict[str, dict]:
    """Load survey counts and star ratings per Home Health CCN."""
    out = {}
    with open(HHCAHPS_CSV, newline="", encoding="utf-8-sig") as f:
        for row in csv.DictReader(f):
            ccn = row.get("CMS Certification Number (CCN)", "").strip()
            if ccn:
                out[ccn] = {
                    "hhcahps_surveys": parse_int(row.get("Number of completed Surveys", "")),
                    "hhcahps_stars": row.get("HHCAHPS Survey Summary Star Rating", "").strip(),
                }
    return out


def load_hospice_volume() -> dict[str, int]:
    """Extract max patient denominator per Hospice CCN from Hospice_Provider_Nov2026.csv."""
    out: dict[str, int] = defaultdict(int)
    with open(HOSP_PROV_CSV, newline="", encoding="utf-8-sig") as f:
        for row in csv.DictReader(f):
            if row.get("Measure Code", "").strip() == "H_001_01_DENOMINATOR":
                ccn = row.get("CMS Certification Number (CCN)", "").strip()
                val = parse_int(row.get("Score", ""))
                if ccn and val > out[ccn]:
                    out[ccn] = val
    return out


def load_cms_agencies() -> list[dict]:
    """Load all US Home Health and Hospice agencies from CMS Provider Data CSVs."""
    hhcahps = load_hhcahps()
    hosp_vol = load_hospice_volume()
    ep_col = "No. of episodes to calc how much Medicare spends per episode of care at agency, compared to spending at all agencies (national)"

    agencies = []
    with open(HH_CSV, newline="", encoding="utf-8-sig") as f:
        for r in csv.DictReader(f):
            state = r.get("State", "").strip().upper()
            if state not in US_STATES:
                continue
            ccn = r.get("CMS Certification Number (CCN)", "").strip()
            cahps = hhcahps.get(ccn, {})
            services = [
                label for col, label in [
                    ("Offers Nursing Care Services", "Nursing"),
                    ("Offers Physical Therapy Services", "PT"),
                    ("Offers Occupational Therapy Services", "OT"),
                    ("Offers Speech Pathology Services", "Speech"),
                    ("Offers Medical Social Services", "Social"),
                    ("Offers Home Health Aide Services", "HHA"),
                ]
                if r.get(col, "").strip().lower() == "yes"
            ]
            agencies.append({
                "ccn": ccn,
                "agency_type": "home-health",
                "business_name": r.get("Provider Name", "").strip(),
                "address": r.get("Address", "").strip(),
                "city": r.get("City/Town", "").strip(),
                "state": state,
                "county": "",
                "zip": r.get("ZIP Code", "").strip()[:5],
                "phone": norm_phone(r.get("Telephone Number", "")),
                "ownership_type": r.get("Type of Ownership", "").strip(),
                "certification_date": r.get("Certification Date", "").strip(),
                "star_rating": r.get("Quality of patient care star rating", "").strip(),
                "hh_episodes": parse_int(r.get(ep_col, "")),
                "cahps_volume": cahps.get("hhcahps_surveys", 0),
                "hospice_patients": 0,
                "services": "; ".join(services),
            })

    with open(HOSP_GEN_CSV, newline="", encoding="utf-8-sig") as f:
        for r in csv.DictReader(f):
            state = r.get("State", "").strip().upper()
            if state not in US_STATES:
                continue
            ccn = r.get("CMS Certification Number (CCN)", "").strip()
            addr = " ".join(
                p for p in [r.get("Address Line 1", "").strip(), r.get("Address Line 2", "").strip()]
                if p and p != "-"
            )
            agencies.append({
                "ccn": ccn,
                "agency_type": "hospice",
                "business_name": r.get("Facility Name", "").strip(),
                "address": addr,
                "city": r.get("City/Town", "").strip(),
                "state": state,
                "county": r.get("County/Parish", "").strip(),
                "zip": r.get("ZIP Code", "").strip()[:5],
                "phone": norm_phone(r.get("Telephone Number", "")),
                "ownership_type": r.get("Ownership Type", "").strip(),
                "certification_date": r.get("Certification Date", "").strip(),
                "star_rating": "",
                "hh_episodes": 0,
                "cahps_volume": 0,
                "hospice_patients": hosp_vol.get(ccn, 0),
                "services": "Hospice",
            })
    return agencies


def stream_nppes() -> dict[str, dict]:
    """Stream national NPPES ZIP and extract all active US agency NPI-2 organizations."""
    nppes_records: dict[str, dict] = {}
    tax_indices = [(47 + 4 * k, 48 + 4 * k, 49 + 4 * k, 50 + 4 * k) for k in range(15)]

    with zipfile.ZipFile(NPPES_ZIP) as z:
        main_name = next(n for n in z.namelist() if n.startswith("npidata_pfile_") and not n.endswith("_fileheader.csv"))
        other_name = next(n for n in z.namelist() if n.startswith("othername_pfile_") and not n.endswith("_fileheader.csv"))
        pl_name = next(n for n in z.namelist() if n.startswith("pl_pfile_") and not n.endswith("_fileheader.csv"))
        ep_name = next(n for n in z.namelist() if n.startswith("endpoint_pfile_") and not n.endswith("_fileheader.csv"))

        with z.open(main_name) as f:
            reader = csv.reader(io.TextIOWrapper(f, encoding="utf-8", errors="replace"))
            next(reader)  # header
            for row in reader:
                if len(row) < 312 or row[1] != "2":
                    continue
                if row[39] and not row[40]:  # deactivated and not reactivated
                    continue
                p_state = row[31].strip().upper()
                if p_state not in US_STATES:
                    continue

                matched_taxes = []
                primary_tax = ""
                licenses = []
                for tc_idx, lic_idx, st_idx, pri_idx in tax_indices:
                    code = row[tc_idx].strip()
                    if not code:
                        continue
                    if row[pri_idx].strip() == "Y" and not primary_tax:
                        primary_tax = code
                    if code in TARGET_TAXONOMIES:
                        matched_taxes.append(code)
                        if row[lic_idx].strip():
                            licenses.append(f"{row[st_idx].strip() or p_state}:{row[lic_idx].strip()}")

                if not matched_taxes:
                    continue

                npi = row[0].strip()
                auth_name = " ".join(p.strip() for p in (row[43], row[44], row[42]) if p and p.strip())
                nppes_records[npi] = {
                    "npi": npi,
                    "org_name": row[4].strip(),
                    "dba_names": [real_name(row[11])] if real_name(row[11]) else [],
                    "mailing_address": f"{row[20].strip()} {row[21].strip()}".strip(),
                    "mailing_city": row[22].strip(),
                    "mailing_state": row[23].strip().upper(),
                    "mailing_zip": row[24].strip()[:5],
                    "mailing_phone": norm_phone(row[26]),
                    "practice_address": f"{row[28].strip()} {row[29].strip()}".strip(),
                    "practice_city": row[30].strip(),
                    "practice_state": p_state,
                    "practice_zip": row[32].strip()[:5],
                    "practice_phone": norm_phone(row[34]),
                    "enumeration_date": row[36].strip(),
                    "last_update_date": row[37].strip(),
                    "auth_official_name": auth_name,
                    "auth_official_title": row[45].strip(),
                    "auth_official_phone": norm_phone(row[46]),
                    "primary_taxonomy": primary_tax or matched_taxes[0],
                    "taxonomies": matched_taxes,
                    "licenses": licenses,
                    "is_subpart": row[308].strip(),
                    "parent_lbn": row[309].strip(),
                    "parent_tin": real_tin(row[310]),
                    "secondary_locations": 0,
                    "endpoint_domains": [],
                }

        # Pass 2: DBAs, secondary locations, and endpoint domains for matched NPIs
        with z.open(other_name) as f:
            reader = csv.reader(io.TextIOWrapper(f, encoding="utf-8", errors="replace"))
            next(reader)
            for row in reader:
                if len(row) >= 2 and row[0] in nppes_records and row[1].strip():
                    rec = nppes_records[row[0]]
                    if real_name(row[1]) and real_name(row[1]) not in rec["dba_names"]:
                        rec["dba_names"].append(real_name(row[1]))

        with z.open(pl_name) as f:
            reader = csv.reader(io.TextIOWrapper(f, encoding="utf-8", errors="replace"))
            next(reader)
            for row in reader:
                if row and row[0] in nppes_records:
                    nppes_records[row[0]]["secondary_locations"] += 1

        with z.open(ep_name) as f:
            reader = csv.reader(io.TextIOWrapper(f, encoding="utf-8", errors="replace"))
            next(reader)
            for row in reader:
                if len(row) >= 4 and row[0] in nppes_records:
                    ep = row[3].strip().lower()
                    m = re.search(r"@([a-z0-9.-]+\.[a-z]{2,})", ep)
                    if m:
                        dom = m.group(1)
                        if not any(x in dom for x in ("direct.", "athenahealth", "cyfluent", "epic", "carequality")):
                            if dom not in nppes_records[row[0]]["endpoint_domains"]:
                                nppes_records[row[0]]["endpoint_domains"].append(dom)

    return nppes_records


def match_cms_to_nppes(cms_list: list[dict], nppes: dict[str, dict]) -> set[str]:
    """Link each CMS agency to its matching NPPES record(s) and return matched NPIs."""
    by_phone_state = defaultdict(list)
    by_name_zip = defaultdict(list)
    by_addr_zip = defaultdict(list)

    for npi, r in nppes.items():
        if r["practice_phone"]:
            by_phone_state[(r["practice_phone"], r["practice_state"])].append(r)
        if r["mailing_phone"]:
            by_phone_state[(r["mailing_phone"], r["practice_state"])].append(r)
        for nm in [r["org_name"], *r["dba_names"]]:
            nn = norm_name(nm)
            if nn and r["practice_zip"]:
                by_name_zip[(nn, r["practice_zip"])].append(r)
        ak = norm_addr_key(r["practice_address"], r["practice_zip"])
        if ak:
            by_addr_zip[ak].append(r)

    matched_npis = set()
    for c in cms_list:
        cand = None
        if c["phone"]:
            hits = by_phone_state.get((c["phone"], c["state"]), [])
            if len(hits) == 1:
                cand = hits[0]
            elif hits:
                ct = name_tokens(c["business_name"])
                cand = max(hits, key=lambda r: len(ct & name_tokens(r["org_name"] + " " + " ".join(r["dba_names"]))))
        if not cand and c["zip"]:
            hits = by_name_zip.get((norm_name(c["business_name"]), c["zip"]), [])
            if hits:
                cand = hits[0]
        if not cand:
            ak = norm_addr_key(c["address"], c["zip"])
            hits = by_addr_zip.get(ak, []) if ak else []
            if hits:
                ct = name_tokens(c["business_name"])
                best = max(hits, key=lambda r: len(ct & name_tokens(r["org_name"] + " " + " ".join(r["dba_names"]))))
                if ct & name_tokens(best["org_name"] + " " + " ".join(best["dba_names"])):
                    cand = best

        if cand:
            matched_npis.add(cand["npi"])
            c.update({
                "npi": cand["npi"],
                "legal_name": cand["org_name"],
                "dba_names": "; ".join(cand["dba_names"]),
                "auth_official_name": cand["auth_official_name"],
                "auth_official_title": cand["auth_official_title"],
                "auth_official_phone": format_phone(cand["auth_official_phone"]),
                "parent_lbn": cand["parent_lbn"],
                "parent_tin": cand["parent_tin"],
                "mailing_address": f"{cand['mailing_address']}, {cand['mailing_city']}, {cand['mailing_state']} {cand['mailing_zip']}".strip(", "),
                "enumeration_date": cand["enumeration_date"],
                "last_update_date": cand["last_update_date"],
                "secondary_locations": cand["secondary_locations"],
                "state_licenses": "; ".join(cand["licenses"]),
                "endpoint_domains": "; ".join(cand["endpoint_domains"]),
            })
        else:
            c.update({
                "npi": "", "legal_name": "", "dba_names": "", "auth_official_name": "",
                "auth_official_title": "", "auth_official_phone": "", "parent_lbn": "",
                "parent_tin": "", "mailing_address": "", "enumeration_date": "",
                "last_update_date": "", "secondary_locations": 0, "state_licenses": "",
                "endpoint_domains": "",
            })
    return matched_npis


def assign_chain_and_size(cms_list: list[dict]) -> tuple[list[dict], list[dict]]:
    """Detect hidden multi-site chains (more than MAX_GROUP_SITES sites) and assign Section 504 size tiers."""
    tin_counts = Counter(real_tin(r["parent_tin"]) for r in cms_list if real_tin(r["parent_tin"]))
    ao_phone_counts = Counter(r["auth_official_phone"] for r in cms_list if r["auth_official_phone"])
    mail_counts = Counter(r["mailing_address"] for r in cms_list if len(r["mailing_address"]) > 12)

    independents = []
    excluded = []

    for r in cms_list:
        tin_n = tin_counts.get(real_tin(r["parent_tin"]), 0) if real_tin(r["parent_tin"]) else 0
        ao_n = ao_phone_counts.get(r["auth_official_phone"], 0) if r["auth_official_phone"] else 0
        mail_n = mail_counts.get(r["mailing_address"], 0) if len(r["mailing_address"]) > 12 else 0
        group_sites = max(1, tin_n, ao_n, mail_n)

        reason = ""
        combined_names = f"{r['business_name']} {r['legal_name']} {r['parent_lbn']}"
        if EXCLUDE_NAME_RE.search(combined_names) or HEALTH_SYSTEMS_RE.search(combined_names):
            reason = "hospital_or_gov"
        elif NATIONAL_BRANDS_RE.search(combined_names):
            reason = "national_brand"
        elif group_sites > MAX_GROUP_SITES:
            reason = f"multi_site_chain_{group_sites}"

        r["group_sites"] = group_sites
        r["phone_fmt"] = format_phone(r["phone"])

        if reason:
            r["exclude_reason"] = reason
            excluded.append(r)
            continue

        # Quantitative 15-employee urgency classification
        if r["agency_type"] == "home-health":
            if r["hh_episodes"] >= 200 or r["cahps_volume"] >= 100 or group_sites >= 2:
                r["size_tier"] = "tier-2027"
            elif r["hh_episodes"] >= 50 or r["hh_episodes"] == 0:
                r["size_tier"] = "tier-2027-likely"
            else:
                r["size_tier"] = "tier-2028"
        else:  # hospice
            if r["hospice_patients"] >= 100 or group_sites >= 2:
                r["size_tier"] = "tier-2027"
            elif r["hospice_patients"] >= 30 or r["hospice_patients"] == 0:
                r["size_tier"] = "tier-2027-likely"
            else:
                r["size_tier"] = "tier-2028"

        independents.append(r)

    return independents, excluded


def export_csv(path: str, rows: list[dict], fields: list[str]) -> None:
    """Write rows to UTF-8 CSV."""
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=fields, extrasaction="ignore")
        w.writeheader()
        w.writerows(rows)


def main() -> None:
    os.makedirs(OUT_DIR, exist_ok=True)
    print("1. Loading CMS Home Health & Hospice datasets...")
    cms_list = load_cms_agencies()
    print(f"   Loaded {len(cms_list)} CMS agencies across 50 states + DC.")

    print("2. Streaming national NPPES archive (NPI-2 agencies)...")
    nppes = stream_nppes()
    print(f"   Extracted {len(nppes)} active US home-health/hospice/supportive-care NPIs.")

    print("3. Linking CMS CCN agencies <-> NPPES NPIs...")
    matched_npis = match_cms_to_nppes(cms_list, nppes)
    print(f"   Matched {sum(1 for c in cms_list if c['npi'])}/{len(cms_list)} CMS agencies to NPPES.")

    print("4. Filtering chains (>5 sites) & classifying 2027 urgency tiers...")
    independents, excluded = assign_chain_and_size(cms_list)

    wave1_fields = [
        "ccn", "npi", "agency_type", "size_tier", "business_name", "legal_name", "dba_names",
        "address", "city", "state", "county", "zip", "phone_fmt", "ownership_type",
        "certification_date", "star_rating", "hh_episodes", "cahps_volume", "hospice_patients",
        "services", "group_sites", "secondary_locations", "auth_official_name",
        "auth_official_title", "auth_official_phone", "mailing_address", "parent_lbn",
        "enumeration_date", "last_update_date", "state_licenses", "endpoint_domains",
    ]
    export_csv(os.path.join(OUT_DIR, "wave1_medicare_independent.csv"), independents, wave1_fields)
    export_csv(os.path.join(OUT_DIR, "wave1_excluded_chains.csv"), excluded, wave1_fields + ["exclude_reason"])

    # Secondary Medicaid / In-Home Supportive Care pool (NPPES organizations not matched to Wave 1 CMS)
    medicaid_pool = []
    for npi, r in nppes.items():
        if npi in matched_npis:
            continue
        if EXCLUDE_NAME_RE.search(r["org_name"]) or NATIONAL_BRANDS_RE.search(r["org_name"]):
            continue
        medicaid_pool.append({
            "npi": npi,
            "business_name": r["org_name"],
            "dba_names": "; ".join(r["dba_names"]),
            "primary_taxonomy": TARGET_TAXONOMIES.get(r["primary_taxonomy"], r["primary_taxonomy"]),
            "all_taxonomies": "; ".join(TARGET_TAXONOMIES.get(t, t) for t in r["taxonomies"]),
            "address": r["practice_address"],
            "city": r["practice_city"],
            "state": r["practice_state"],
            "zip": r["practice_zip"],
            "phone_fmt": format_phone(r["practice_phone"]),
            "auth_official_name": r["auth_official_name"],
            "auth_official_title": r["auth_official_title"],
            "auth_official_phone": format_phone(r["auth_official_phone"]),
            "enumeration_date": r["enumeration_date"],
            "state_licenses": "; ".join(r["licenses"]),
            "endpoint_domains": "; ".join(r["endpoint_domains"]),
        })
    export_csv(os.path.join(OUT_DIR, "medicaid_pool_nppes.csv"), medicaid_pool, list(medicaid_pool[0].keys()) if medicaid_pool else [])

    summary = {
        "cms_total": len(cms_list),
        "cms_matched_to_nppes": sum(1 for c in cms_list if c["npi"]),
        "wave1_independent_total": len(independents),
        "wave1_by_type": dict(Counter(r["agency_type"] for r in independents)),
        "wave1_by_size_tier": dict(Counter(r["size_tier"] for r in independents)),
        "wave1_with_auth_official": sum(1 for r in independents if r["auth_official_name"]),
        "wave1_top_states": Counter(r["state"] for r in independents).most_common(15),
        "excluded_total": len(excluded),
        "excluded_reasons": dict(Counter(r["exclude_reason"].split("_")[0] for r in excluded)),
        "medicaid_pool_total": len(medicaid_pool),
    }
    with open(os.path.join(OUT_DIR, "master_summary.json"), "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2)
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
