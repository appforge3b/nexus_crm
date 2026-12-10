#!/usr/bin/env python3
"""
Build the national master list for the provider types that build_national_master.py does not cover:
physician groups, therapy, behavioural health, chiropractic and other clinician groups (from CMS's
Doctors and Clinicians national file) and nursing homes (from CMS's Nursing Home Provider Information).

Each organisation is linked to its NPPES record to attach the authorised official (a named person to
write to), the trading names and the last-update date. Hospitals, health systems, groups of more than
MAX_CLINICIANS clinicians and groups or chains with more than MAX_GROUP_SITES sites are set aside.

Outputs (data/national_504/):
  wave2_practices_independent.csv   same columns as wave1_medicare_independent.csv, plus clinicians, beds, specialty
  wave2_excluded.csv                the rows set aside, with exclude_reason
  practice_summary.json

Dental practices that take Medicaid are not in CMS's files; they come from the earlier desk research instead.
"""

import csv
import io
import json
import os
import re
import zipfile
from collections import Counter, defaultdict

from build_national_master import (
    EXCLUDE_NAME_RE,
    HEALTH_SYSTEMS_RE,
    MAX_GROUP_SITES,
    NATIONAL_BRANDS_RE,
    NPPES_ZIP,
    OUT_DIR,
    RAW_DIR,
    US_STATES,
    export_csv,
    format_phone,
    name_tokens,
    norm_name,
    norm_phone,
    real_name,
    real_tin,
)

DAC_CSV = os.path.join(RAW_DIR, "DAC_NationalDownloadableFile_Oct2026.csv")
NH_CSV = os.path.join(RAW_DIR, "NH_ProviderInfo_Nov2026.csv")

# Groups larger than this are health systems or national groups with their own web teams.
MAX_CLINICIANS = 100

# Extra name patterns that only matter for clinician groups: hospital-based and non-patient-facing services.
PRACTICE_EXCLUDE_RE = re.compile(
    r"\b(ANESTHESIOLOGY|HOSPITALISTS?|STAFFING|LOCUM|TELEHEALTH|TELEMEDICINE|TELERADIOLOGY|IMAGING ASSOCIATES)\b", re.I
)

THERAPY_RE = re.compile(r"PHYSICAL THERAP|OCCUPATIONAL THERAP|SPEECH LANGUAGE|AUDIOLOG")
BEHAVIORAL_RE = re.compile(r"PSYCHIATR|PSYCHOLOG|CLINICAL SOCIAL WORK|MARRIAGE|MENTAL HEALTH|ADDICTION|NEUROPSYCH|COUNSELOR")
DENTAL_RE = re.compile(r"DENTIST|ORAL SURGERY|MAXILLOFACIAL")

OUT_FIELDS = [
    "ccn", "npi", "agency_type", "size_tier", "business_name", "legal_name", "dba_names",
    "address", "city", "state", "county", "zip", "phone_fmt", "ownership_type",
    "certification_date", "star_rating", "hh_episodes", "cahps_volume", "hospice_patients",
    "services", "group_sites", "secondary_locations", "auth_official_name",
    "auth_official_title", "auth_official_phone", "mailing_address", "parent_lbn",
    "enumeration_date", "last_update_date", "state_licenses", "endpoint_domains",
    "clinicians", "beds", "specialty",
]


def practice_type(specialty: str) -> str:
    """Map a group's most common clinician specialty to one of our provider types."""
    s = specialty.upper()
    if s == "CHIROPRACTIC":
        return "chiropractic"
    if THERAPY_RE.search(s):
        return "therapy"
    if BEHAVIORAL_RE.search(s):
        return "behavioral-health"
    if DENTAL_RE.search(s):
        return "other"
    return "physician-group"


def clinician_tier(members: int) -> str:
    """CMS counts clinicians, not staff, so this is a guide: 15+ clinicians is certainly 15+ employees."""
    if members >= 15:
        return "tier-2027"
    if members >= 5:
        return "tier-2027-likely"
    return "tier-2028"


def blank_row() -> dict:
    return {field: "" for field in OUT_FIELDS} | {"hh_episodes": 0, "cahps_volume": 0, "hospice_patients": 0, "secondary_locations": 0}


def load_clinician_groups() -> list[dict]:
    """One row per group practice (org_pac_id), at its busiest address."""
    orgs: dict[str, dict] = {}
    with open(DAC_CSV, newline="", encoding="utf-8-sig") as f:
        for r in csv.DictReader(f):
            pac = (r.get("org_pac_id") or "").strip()
            name = (r.get("Facility Name") or "").strip()
            if not pac or not name:
                continue
            o = orgs.get(pac)
            if o is None:
                o = orgs[pac] = {"name": name, "members": int(r.get("num_org_mem") or 0), "specs": Counter(), "sites": {}}
            o["specs"][(r.get("pri_spec") or "").strip()] += 1
            zip5 = (r.get("ZIP Code") or "").strip()[:5]
            site_key = (r.get("adrs_id") or "").strip() or f"{r.get('adr_ln_1', '')}|{zip5}"
            site = o["sites"].get(site_key)
            if site is None:
                site = o["sites"][site_key] = {
                    "address": (r.get("adr_ln_1") or "").strip(),
                    "city": (r.get("City/Town") or "").strip(),
                    "state": (r.get("State") or "").strip().upper(),
                    "zip": zip5,
                    "phone": norm_phone(r.get("Telephone Number") or ""),
                    "n": 0,
                }
            site["n"] += 1
            site["phone"] = site["phone"] or norm_phone(r.get("Telephone Number") or "")

    rows = []
    for pac, o in orgs.items():
        main = max(o["sites"].values(), key=lambda s: s["n"])
        if main["state"] not in US_STATES:
            continue
        specialty = o["specs"].most_common(1)[0][0]
        row = blank_row()
        row.update({
            "ccn": f"pac-{pac}",
            "agency_type": practice_type(specialty),
            "business_name": o["name"],
            "address": main["address"],
            "city": main["city"],
            "state": main["state"],
            "zip": main["zip"],
            "phone": main["phone"],
            "group_sites": len(o["sites"]),
            "clinicians": o["members"],
            "specialty": specialty.title(),
            "services": specialty.title(),
            "size_tier": clinician_tier(o["members"]),
        })
        rows.append(row)
    return rows


def load_nursing_homes() -> list[dict]:
    rows = []
    with open(NH_CSV, newline="", encoding="utf-8-sig") as f:
        for r in csv.DictReader(f):
            state = (r.get("State") or "").strip().upper()
            if state not in US_STATES:
                continue
            beds = int(float(r.get("Number of Certified Beds") or 0))
            chain_sites = int(float(r.get("Number of Facilities in Chain") or 0)) if (r.get("Chain Name") or "").strip() else 1
            row = blank_row()
            row.update({
                "ccn": (r.get("CMS Certification Number (CCN)") or "").strip(),
                "agency_type": "nursing-home",
                "business_name": (r.get("Provider Name") or "").strip(),
                "legal_name": (r.get("Legal Business Name") or "").strip(),
                "address": (r.get("Provider Address") or "").strip(),
                "city": (r.get("City/Town") or "").strip(),
                "state": state,
                "county": (r.get("County/Parish") or "").strip(),
                "zip": (r.get("ZIP Code") or "").strip()[:5],
                "phone": norm_phone(r.get("Telephone Number") or ""),
                "ownership_type": (r.get("Ownership Type") or "").strip(),
                "certification_date": (r.get("Date First Approved to Provide Medicare and Medicaid Services") or "").strip(),
                "star_rating": (r.get("Overall Rating") or "").strip(),
                "parent_lbn": (r.get("Chain Name") or "").strip(),
                "group_sites": max(1, chain_sites),
                "beds": beds,
                "specialty": f"Nursing home, {beds} beds",
                "services": "Nursing home",
                # A 30-bed home staffs well over 15 people across three shifts.
                "size_tier": "tier-2027" if beds >= 30 else "tier-2027-likely",
                "_in_hospital": (r.get("Provider Resides in Hospital") or "").strip().upper() == "Y",
            })
            rows.append(row)
    return rows


def link_nppes(rows: list[dict]) -> int:
    """Attach the NPPES organisation record that shares a phone and state, or a name and zip, with each row."""
    want_phone = defaultdict(list)
    want_name = defaultdict(list)
    for row in rows:
        if row["phone"]:
            want_phone[(row["phone"], row["state"])].append(row)
        want_name[(norm_name(row["business_name"]), row["zip"])].append(row)

    def score(row: dict, org_name: str, dba: str) -> int:
        return len(name_tokens(row["business_name"]) & name_tokens(f"{org_name} {dba}"))

    linked = 0
    with zipfile.ZipFile(NPPES_ZIP) as z:
        main_name = next(n for n in z.namelist() if n.startswith("npidata_pfile_") and not n.endswith("_fileheader.csv"))
        with z.open(main_name) as f:
            reader = csv.reader(io.TextIOWrapper(f, encoding="utf-8", errors="replace"))
            next(reader)
            for rec in reader:
                if len(rec) < 312 or rec[1] != "2":
                    continue
                if rec[39] and not rec[40]:  # deactivated and not reactivated
                    continue
                state = rec[31].strip().upper()
                phone = norm_phone(rec[34])
                org_name = rec[4].strip()
                dba = real_name(rec[11])
                zip5 = rec[32].strip()[:5]
                candidates = list(want_phone.get((phone, state), [])) if phone else []
                for key_name in {norm_name(org_name), norm_name(dba)} - {""}:
                    candidates += want_name.get((key_name, zip5), [])
                for row in candidates:
                    overlap = score(row, org_name, dba)
                    # A shared phone alone is not enough: billing services answer for many practices.
                    if overlap == 0 or overlap <= row.get("_overlap", 0):
                        continue
                    if not row.get("_overlap"):
                        linked += 1
                    row["_overlap"] = overlap
                    row.update({
                        "npi": rec[0].strip(),
                        "legal_name": row["legal_name"] or org_name,
                        "dba_names": dba,
                        "auth_official_name": " ".join(p.strip() for p in (rec[43], rec[44], rec[42]) if p and p.strip()),
                        "auth_official_title": rec[45].strip(),
                        "auth_official_phone": format_phone(norm_phone(rec[46])),
                        "mailing_address": f"{rec[20].strip()} {rec[21].strip()}".strip(),
                        "enumeration_date": rec[36].strip(),
                        "last_update_date": rec[37].strip(),
                        "_parent_tin": real_tin(rec[310]),
                    })
    return linked


def split_excluded(rows: list[dict]) -> tuple[list[dict], list[dict]]:
    kept, excluded = [], []
    for row in rows:
        names = f"{row['business_name']} {row['legal_name']} {row['parent_lbn']}"
        reason = ""
        if row.get("_in_hospital") or EXCLUDE_NAME_RE.search(names) or HEALTH_SYSTEMS_RE.search(names) or PRACTICE_EXCLUDE_RE.search(names):
            reason = "hospital_or_gov"
        elif NATIONAL_BRANDS_RE.search(names):
            reason = "national_brand"
        elif row["clinicians"] != "" and int(row["clinicians"]) > MAX_CLINICIANS:
            reason = f"large_group_{row['clinicians']}_clinicians"
        elif int(row["group_sites"]) > MAX_GROUP_SITES:
            reason = f"multi_site_chain_{row['group_sites']}"
        row["phone_fmt"] = format_phone(row["phone"])
        if reason:
            row["exclude_reason"] = reason
            excluded.append(row)
        else:
            kept.append(row)
    return kept, excluded


def main() -> None:
    print("1. Loading CMS clinician groups...")
    rows = load_clinician_groups()
    print(f"   {len(rows)} group practices.")
    print("2. Loading CMS nursing homes...")
    homes = load_nursing_homes()
    print(f"   {len(homes)} nursing homes.")
    rows += homes

    print("3. Linking to NPPES for the authorised official...")
    linked = link_nppes(rows)
    print(f"   Linked {linked}/{len(rows)}.")

    kept, excluded = split_excluded(rows)
    export_csv(os.path.join(OUT_DIR, "wave2_practices_independent.csv"), kept, OUT_FIELDS)
    export_csv(os.path.join(OUT_DIR, "wave2_excluded.csv"), excluded, OUT_FIELDS + ["exclude_reason"])

    summary = {
        "cms_total": len(rows),
        "linked_to_nppes": linked,
        "independent_total": len(kept),
        "by_type": dict(Counter(r["agency_type"] for r in kept)),
        "by_size_tier": dict(Counter(r["size_tier"] for r in kept)),
        "with_auth_official": sum(1 for r in kept if r["auth_official_name"]),
        "top_states": Counter(r["state"] for r in kept).most_common(15),
        "excluded_total": len(excluded),
        "excluded_reasons": dict(Counter(re.sub(r"_\d+.*$", "", r["exclude_reason"]) for r in excluded)),
    }
    with open(os.path.join(OUT_DIR, "practice_summary.json"), "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2)
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
