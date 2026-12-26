"""
Official Swiss Tax Declaration eCH-0119 v4.0.0 Export & Validation Service.

Produces fully compliant, XSD-validated Swiss E-Tax filing messages pursuant to:
  - Standard eCH-0119 Version 4.0.0 (Namespace: http://www.ech.ch/xmlns/eCH-0119/4)
  - Subordinate standards: eCH-0044 (Person Identification), eCH-0010 (Postal Address),
    eCH-0046 (Contact), eCH-0011 (Civil Status), eCH-0007 (Municipality BFS).
"""
from __future__ import annotations

import email.message
import io
import logging
import os
import re
import urllib.request
import urllib.response
import xml.dom.minidom
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP, ROUND_DOWN, InvalidOperation
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from app.core.config import settings
from app.services.filing_mapping_service import get_form_mapping, mapped_xml_element
from app.services.tax_engine_service import _adapt_profile

logger = logging.getLogger(__name__)

# Base directory for local eCH schemas
SCHEMAS_DIR = Path(__file__).resolve().parents[1] / "schemas" / "ech0119"


_IMAGE_MIMES = {"image/jpeg", "image/jpg", "image/png", "image/tiff", "image/tif", "image/webp"}
_IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".tif", ".tiff", ".webp"}


# eCH-0119 V4.0.0, table 8. These standard codes use documentCanton CH.
_ATTACHMENT_CODES = {
    "salary_certificate": "015", "lohnausweis": "015",
    "pillar3a": "020", "säule 3a bescheinigung": "020", "säule-3a-bescheinigung": "020",
    "bank_statement": "021", "kontoauszug": "021", "bankauszug": "021",
    "mortgage": "022", "hypothek": "022",
    "insurance": "024", "health_insurance": "024", "krankenkasse": "024",
    "qualified_participation_form": "008",
}


def _first_reported(*values: Any) -> Any:
    return next((value for value in values if value is not None and value != ""), None)


def get_reported_primary_salary(income: Dict[str, Any]) -> Any:
    """Read the primary salary reported for the declaration, preserving an explicit zero."""
    salary = income.get("net_salary")
    if salary is None:
        salary = income.get("net_employment_income")
    if salary is None and not income.get("employment_records"):
        salary = income.get("total_employment_income") or income.get("gross_salary") or income.get("employment_income") or income.get("salary_p1")
    return salary


def _detect_mime_type(doc: Any, filename: str) -> str:
    """Determine documentFormat pursuant to eCH-0119 attachment specification."""
    mime = getattr(doc, "mime_type", None) or (doc.get("mime_type") if isinstance(doc, dict) else None)
    if mime:
        m = str(mime).lower().strip()
        if m in ("image/jpeg", "image/jpg"):
            return "image/jpeg"
        if m in ("image/png", "application/pdf", "image/tiff", "image/webp"):
            return m
    ext = Path(filename).suffix.lower()
    if ext in (".jpg", ".jpeg"):
        return "image/jpeg"
    if ext == ".png":
        return "image/png"
    if ext in (".tif", ".tiff"):
        return "image/tiff"
    if ext == ".webp":
        return "image/webp"
    return "application/pdf"


def normalize_attachment_for_ech(
    doc: Any, sort_order: int = 1, seen_names: Optional[set] = None
) -> Tuple[str, str]:
    """Normalize attachment filename (safe basename + .pdf for images/PDFs) and deduplicate."""
    raw_name = (
        getattr(doc, "original_filename", None)
        or (doc.get("original_filename") if isinstance(doc, dict) else None)
        or getattr(doc, "filename", None)
        or (doc.get("filename") if isinstance(doc, dict) else None)
        or f"beleg_{sort_order}.pdf"
    )
    safe_base = Path(str(raw_name).replace("\\", "/")).name
    safe_base = re.sub(r"[^A-Za-z0-9._-]", "_", safe_base).strip("._") or f"beleg_{sort_order}"
    detected_mime = _detect_mime_type(doc, safe_base)
    ext = Path(safe_base).suffix.lower()

    if detected_mime == "application/pdf" or detected_mime in _IMAGE_MIMES or ext == ".pdf" or ext in _IMAGE_EXTS:
        stem = Path(safe_base).stem or f"beleg_{sort_order}"
        target_ext = ".pdf"
        target_mime = "application/pdf"
    else:
        stem = Path(safe_base).stem or f"beleg_{sort_order}"
        target_ext = ext or ".pdf"
        target_mime = detected_mime

    candidate = f"{stem}{target_ext}"
    if seen_names is not None:
        idx = sort_order
        while candidate.lower() in seen_names:
            candidate = f"{stem}_{idx}{target_ext}"
            idx += 1
        seen_names.add(candidate.lower())

    return candidate, target_mime


def convert_attachment_to_pdf(
    raw_bytes: bytes, mime_type: Optional[str] = None, filename: str = "attachment.pdf"
) -> Tuple[bytes, str]:
    """Validate attachment bytes and convert supported raster images cleanly into PDF bytes."""
    import fitz

    if not raw_bytes:
        raise ValueError(f"Attachment '{filename}' is empty")

    declared = (mime_type or "").lower().strip()
    if raw_bytes.startswith(b"%PDF-"):
        if declared and declared not in ("application/pdf", "application/x-pdf"):
            raise ValueError(f"Attachment '{filename}' has PDF magic bytes but declared MIME '{declared}'")
        with fitz.open(stream=raw_bytes, filetype="pdf") as pdf_doc:
            if pdf_doc.page_count < 1:
                raise ValueError(f"PDF attachment '{filename}' has zero pages")
        return raw_bytes, "pdf"

    detected_type: Optional[str] = None
    if raw_bytes.startswith(b"\xff\xd8\xff"):
        detected_type = "jpeg"
    elif raw_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        detected_type = "png"
    elif raw_bytes.startswith((b"II*\x00", b"MM\x00*")):
        detected_type = "tiff"
    elif len(raw_bytes) >= 12 and raw_bytes[:4] == b"RIFF" and raw_bytes[8:12] == b"WEBP":
        detected_type = "webp"

    if not detected_type:
        raise ValueError(f"Unsupported or invalid binary header for attachment '{filename}' ({declared or 'unknown'})")

    mime_map = {
        "image/jpeg": "jpeg",
        "image/jpg": "jpeg",
        "image/png": "png",
        "image/tiff": "tiff",
        "image/tif": "tiff",
        "image/webp": "webp",
    }
    if declared and declared in mime_map and mime_map[declared] != detected_type:
        raise ValueError(f"Attachment '{filename}' magic bytes ({detected_type}) do not match declared MIME '{declared}'")
    if declared == "application/pdf":
        raise ValueError(f"Attachment '{filename}' declared as PDF but lacks %PDF- header")

    with fitz.open(stream=raw_bytes, filetype=detected_type) as img_doc:
        pdf_bytes = img_doc.convert_to_pdf()
    if not pdf_bytes.startswith(b"%PDF-"):
        raise ValueError(f"Conversion of '{filename}' did not produce valid PDF bytes")
    return pdf_bytes, detected_type


def _val(v: Any, default: str = "") -> str:
    """Safely convert value to string without ever outputting 'None'."""
    if v is None:
        return default
    s = str(v).strip()
    return default if s.lower() == "none" else s


def validate_swiss_ahv(ahv: Any) -> bool:
    """
    Validate Swiss NAVS13 / AHV-13 number according to official EAN-13 algorithm.
    Format must begin with 756 and have 13 digits with valid checksum.
    """
    digits = re.sub(r"\D", "", str(ahv or ""))
    if len(digits) != 13 or not digits.startswith("756"):
        return False
    total = sum(int(d) * (1 if i % 2 == 0 else 3) for i, d in enumerate(digits[:12]))
    expected_check = (10 - (total % 10)) % 10
    return int(digits[12]) == expected_check


def _clean_ahv(ahv: Any) -> str:
    """Return 13-digit AHV number without dots or spaces."""
    if not ahv:
        return ""
    digits = re.sub(r"[^\d]", "", str(ahv))
    return digits if len(digits) == 13 else ""


def round_to_whole_franc(v: Any, default: Optional[int] = 0, strict: bool = False, rounding=ROUND_HALF_UP) -> int:
    """
    Swiss tax declaration standard (Art. 214 DBG / eCH-0119 moneyType1):
    Declared tax amounts in the official eCH-0119 manifest are restricted to xs:integer (whole CHF).
    Centimes are rounded half-up to the nearest integer Swiss franc using Decimal arithmetic
    to avoid binary floating-point representation errors (e.g. 2.4 -> 2, 2.5 -> 3, 3.5 -> 4, 52'590.10 -> 52590).

    Midpoint rounding:
      - 2.4 -> 2
      - 2.5 -> 3
      - 3.5 -> 4
      - 52,590.10 -> 52590
      - 0 -> 0
      - -2.4 -> -2
      - -2.5 -> -3
      - -3.5 -> -4

    If strict=True and v is None, empty string, or invalid numeric, raises ValueError.
    If strict=False, returns `default` on invalid/missing input.
    """
    if v is None:
        if strict or default is None:
            raise ValueError("Input value cannot be None for whole-franc rounding.")
        return default

    if isinstance(v, Decimal):
        d = v
    elif isinstance(v, int):
        return v
    elif isinstance(v, float):
        d = Decimal(str(v))
    elif isinstance(v, str):
        cleaned = v.strip().replace("'", "").replace(" ", "")
        if not cleaned:
            if strict or default is None:
                raise ValueError("Empty string input for whole-franc rounding.")
            return default
        # Handle mixed thousands and decimal separators
        if "," in cleaned and "." in cleaned:
            if cleaned.rfind(".") > cleaned.rfind(","):
                # e.g. 52,590.10 (Anglo-Saxon: comma is thousands, dot is decimal)
                cleaned = cleaned.replace(",", "")
            else:
                # e.g. 52.590,10 (Continental European: dot is thousands, comma is decimal)
                cleaned = cleaned.replace(".", "").replace(",", ".")
        elif "," in cleaned:
            cleaned = cleaned.replace(",", ".")
        try:
            d = Decimal(cleaned)
        except InvalidOperation:
            if strict or default is None:
                raise ValueError(f"Invalid numeric string input for whole-franc rounding: {v!r}")
            return default
    else:
        if strict or default is None:
            raise ValueError(f"Unsupported input type for whole-franc rounding: {type(v).__name__}")
        return default

    # Quantize to whole franc with ROUND_HALF_UP (half rounded away from zero)
    return int(d.quantize(Decimal("1"), rounding=rounding))


def _num(v: Any) -> int:
    """Transfer declared amounts as CHF ohne Rappen (truncate cents)."""
    return round_to_whole_franc(v, rounding=ROUND_DOWN)


def _num2(v: Any) -> str:
    """Format numeric values with 2 decimals (e.g. for Verrechnungssteuer)."""
    try:
        val = float(v or 0)
        return f"{val:.2f}"
    except (TypeError, ValueError):
        return "0.00"


def _parse_civil_status_code(status_str: Any) -> str:
    """
    Map civil status to official eCH-0011 codes:
    1 = ledig / single
    2 = verheiratet / married
    3 = verwitwet / widowed
    4 = geschieden / divorced
    5 = eingetragene Partnerschaft / registered partnership
    6 = aufgelöste Partnerschaft / dissolved partnership
    """
    s = str(status_str or "").lower()
    if "verh" in s or "marr" in s:
        return "2"
    if "gesch" in s or "divorc" in s:
        return "4"
    if "verw" in s or "widow" in s:
        return "3"
    if "partner" in s or "eingetr" in s:
        return "5"
    return "1"


def _parse_sex_code(sex_str: Any) -> str:
    """1 = male, 2 = female."""
    s = str(sex_str or "").lower()
    if s in ("2", "f", "female", "w", "weiblich", "frau"):
        return "2"
    return "1"


def _parse_religion_code(konf: Any) -> str:
    """
    Official Swiss tax religion codes:
    111 = Evangelisch-reformiert
    121 = Römisch-katholisch
    122 = Christkatholisch
    200 = Keine / Andere
    """
    s = str(konf or "").strip().lower()
    if s in ("111", "121", "122", "200"):
        return s
    if "christ" in s:
        return "122"
    if "röm" in s or "roem" in s or "kath" in s or "cath" in s:
        return "121"
    if "ref" in s or "evang" in s:
        return "111"
    return "200"


class OfflineLocalUrlHandler(urllib.request.BaseHandler):
    """
    Security interceptor enforcing zero-network offline XSD resolution.
    Maps authoritative eCH HTTP namespace URLs to authentic local files.
    Blocks any unexpected or remote HTTP/HTTPS connections.
    """

    def __init__(self, url_map: Dict[str, Path]):
        self.url_map = url_map

    def default_open(self, req):
        url = req.full_url
        if url in self.url_map:
            p = self.url_map[url]
            if not p.is_file():
                raise FileNotFoundError(f"Offline schema dependency missing: {p}")
            data = p.read_bytes()
            msg = email.message.Message()
            msg["Content-Type"] = "application/xml"
            msg["Content-Length"] = str(len(data))
            resp = urllib.response.addinfourl(io.BytesIO(data), msg, url, code=200)
            resp.msg = "OK"
            return resp
        if url.startswith("http://") or url.startswith("https://"):
            raise RuntimeError(f"Offline security policy: Remote HTTP network fetch blocked for {url}")
        return None


class Ech0119ExportService:
    """Dedicated exporter and validator for official Swiss eCH-0119 v4.0.0 tax files."""

    def __init__(self, schemas_dir: Optional[Path] = None):
        self.schemas_dir = schemas_dir or SCHEMAS_DIR
        self._schema_validator = None
        # Lazy initialization on first validate_xml call to prevent blocking server import

    def _init_validator(self) -> None:
        """Initialize xmlschema validator using authentic local schema files in offline mode."""
        main_xsd = self.schemas_dir / "eCH-0119-4-0-0.xsd"
        official_dir = self.schemas_dir / "official"
        if not main_xsd.is_file():
            logger.error("eCH-0119 main schema file missing at %s", main_xsd)
            return

        url_map = {
            "http://www.ech.ch/xmlns/eCH-0006/2/eCH-0006-2-0.xsd": official_dir / "eCH-0006-2-0.xsd",
            "http://www.ech.ch/xmlns/eCH-0007-f/5/eCH-0007-5-0f.xsd": official_dir / "eCH-0007-5-0f.xsd",
            "http://www.ech.ch/xmlns/eCH-0007/5/eCH-0007-5-0.xsd": official_dir / "eCH-0007-5-0.xsd",
            "http://www.ech.ch/xmlns/eCH-0135/1/eCH-0007-5-0.xsd": official_dir / "eCH-0007-5-0.xsd",
            "http://www.ech.ch/xmlns/eCH-0008-f/3/eCH-0008-3-0f.xsd": official_dir / "eCH-0008-3-0f.xsd",
            "http://www.ech.ch/xmlns/eCH-0010-f/5/eCH-0010-5-1f.xsd": official_dir / "eCH-0010-5-1f.xsd",
            "http://www.ech.ch/xmlns/eCH-0044-f/4/eCH-0044-4-1f.xsd": official_dir / "eCH-0044-4-1f.xsd",
            "http://www.ech.ch/xmlns/eCH-0135/1/eCH-0135-1-0.xsd": official_dir / "eCH-0135-1-0.xsd",
        }

        # Check required schema dependencies exist
        for u, path in url_map.items():
            if not path.is_file():
                logger.error("Required official eCH dependency missing: %s (%s)", path, u)
                return

        try:
            import xmlschema
            def map_schema_uri(uri: str) -> str:
                if uri in url_map:
                    return url_map[uri].resolve().as_uri()
                return uri

            self._schema_validator = xmlschema.XMLSchema(
                str(main_xsd), uri_mapper=map_schema_uri, allow="local",
                defuse="always", use_fallback=False,
            )
            logger.info("Official eCH-0119 v4.0.0 XMLSchema validator successfully initialized (offline mode).")
        except Exception as e:
            logger.error("Failed to compile eCH-0119 XMLSchema: %s", e)
            self._schema_validator = None

    def validate_xml(self, xml_content: str) -> Tuple[bool, List[str]]:
        """
        Validate generated XML content against official eCH-0119 v4 XSD schemas.
        Returns (is_valid, list_of_error_strings).
        """
        if not self._schema_validator:
            self._init_validator()
        if not self._schema_validator:
            return False, ["eCH-0119 XMLSchema validator not available or dependencies missing"]

        errors: List[str] = []
        try:
            for err in self._schema_validator.iter_errors(xml_content):
                errors.append(f"{err.path}: {err.message}")
        except Exception as exc:
            errors.append(f"Validation exception: {str(exc)}")

        return (len(errors) == 0, errors)

    def generate_ech0119_xml(
        self,
        tax_return: Any,
        profile: Any,
        calculation: Any,
        attachments: Optional[List[Dict[str, Any]]] = None,
    ) -> str:
        """
        Generate official, validated Swiss eCH-0119 V4.0.0 XML.
        Strictly computes cantonal and federal figures as matching pairs.
        """
        if calculation is None:
            raise ValueError(
                "Tax calculation snapshot is required before generating eCH-0119 XML filing data. "
                "Please calculate the tax return first."
            )

        calc_time = getattr(calculation, "calculated_at", None)
        profile_time = getattr(profile, "updated_at", None)
        if calc_time and profile_time:
            ct = calc_time.replace(tzinfo=None) if getattr(calc_time, "tzinfo", None) else calc_time
            pt = profile_time.replace(tzinfo=None) if getattr(profile_time, "tzinfo", None) else profile_time
            if ct < (pt - timedelta(seconds=2)):
                raise ValueError(
                    "Tax calculation snapshot is outdated relative to recent profile updates. "
                    "Please recalculate before exporting XML filing data."
                )

        pd = getattr(profile, "personal_data", {}) or {}
        inc = getattr(profile, "income_data", {}) or getattr(profile, "income", {}) or {}
        wealth = getattr(profile, "wealth_data", {}) or getattr(profile, "wealth", {}) or {}
        ded = getattr(profile, "deductions_data", {}) or getattr(profile, "deductions", {}) or {}
        liab = getattr(profile, "liabilities_data", {}) or getattr(profile, "liabilities", {}) or {}

        # Calculation results
        inputs = getattr(calculation, "inputs", {}) or {}
        results = getattr(calculation, "results", {}) or {}
        details = getattr(calculation, "calculation_details", {}) or {}
        if isinstance(details, str):
            try:
                import json
                details = json.loads(details)
            except Exception:
                details = {}

        brand_cfg = settings.get_brand_config()
        tx_prefix = brand_cfg["transaction_prefix"]
        canton_code = _val(getattr(tax_return, "canton_code", "ZH"), "ZH").upper()
        municipality_name = _val(getattr(tax_return, "municipality_name", "Zürich"), "Zürich")
        municipality_code = _val(getattr(tax_return, "municipality_code", "261"), "261")
        tax_year = int(getattr(tax_return, "tax_year", 2025) or 2025)
        tr_id = _val(getattr(tax_return, "id", f"{tx_prefix}01"))

        civil_status_code = _parse_civil_status_code(pd.get("civil_status") or pd.get("marital_status"))
        is_married = civil_status_code in ("2", "5")

        pd2 = dict(pd.get("partner2") or pd.get("spouse") or {})
        for key in ("first_name", "last_name", "ahv_number", "date_of_birth"):
            if pd.get(f"spouse_{key}"):
                pd2[key] = pd[f"spouse_{key}"]

        # Joint filing uses the same partner identity fields as the saved profile.
        if is_married:
            p2_first_check = str(pd2.get("first_name") or "").strip()
            p2_last_check = str(pd2.get("last_name") or "").strip()
            raw_ahv2_check = pd2.get("ahv_number") or pd2.get("vn")
            ahv2_clean = _clean_ahv(raw_ahv2_check) if raw_ahv2_check else ""
            if not p2_first_check or not p2_last_check:
                raise ValueError(
                    "Under Swiss tax law (Art. 113 DBG), joint tax returns for married taxpayers or registered partners "
                    "require complete spouse details (first name and official name). Please complete the spouse profile."
                )
            if not ahv2_clean or not validate_swiss_ahv(ahv2_clean):
                raise ValueError(
                    f"Under Swiss tax law (Art. 113 DBG), a valid Swiss AHV number (vn) is required for spouse/partner. "
                    f"Provided: '{raw_ahv2_check or ''}'."
                )

        transaction_date = datetime.now(timezone.utc).isoformat(timespec="seconds")
        transaction_number = f"{tx_prefix}-{tax_year}-{tr_id[:8].upper()}"

        # ── XML ROOT & NAMESPACES ─────────────────────────────────────────────
        NS_MAIN = "http://www.ech.ch/xmlns/eCH-0119/4"
        NS_0044 = "http://www.ech.ch/xmlns/eCH-0044-f/4"
        NS_0046 = "http://www.ech.ch/xmlns/eCH-0046-f/5"
        NS_0010 = "http://www.ech.ch/xmlns/eCH-0010-f/7"
        NS_0011 = "http://www.ech.ch/xmlns/eCH-0011-f/8"
        NS_0007 = "http://www.ech.ch/xmlns/eCH-0007-f/6"

        ET.register_namespace("", NS_MAIN)
        ET.register_namespace("eCH-0044f", NS_0044)
        ET.register_namespace("eCH-0046f", NS_0046)
        ET.register_namespace("eCH-0010f", NS_0010)
        ET.register_namespace("eCH-0011f", NS_0011)
        ET.register_namespace("eCH-0007f", NS_0007)

        root = ET.Element(
            f"{{{NS_MAIN}}}message",
            attrib={"minorVersion": "0"},
        )

        def _sub(parent: ET.Element, tag: str, text: Any = None) -> ET.Element:
            el = ET.SubElement(parent, f"{{{NS_MAIN}}}{tag}")
            if text is not None:
                el.text = str(text)
            return el

        def _sub_ns(parent: ET.Element, ns: str, tag: str, text: Any = None) -> ET.Element:
            el = ET.SubElement(parent, f"{{{ns}}}{tag}")
            if text is not None:
                el.text = str(text)
            return el

        def _pair(parent: ET.Element, cantonal_val: Any, federal_val: Any) -> None:
            """Write each known amount independently, preserving explicitly entered zero."""
            if cantonal_val not in (None, ""):
                _sub(parent, "cantonalTax", _num(cantonal_val))
            if federal_val not in (None, ""):
                _sub(parent, "federalTax", _num(federal_val))

        # ── 1. HEADER ─────────────────────────────────────────────────────────
        header = _sub(root, "header")

        # Attachments
        doc_list = attachments if attachments is not None else []
        seen_attachment_names: set = set()
        sort_order = 1
        for doc in doc_list:
            att = _sub(header, "attachment")
            file_el = _sub(att, "file")
            norm_filename, doc_format = normalize_attachment_for_ech(
                doc, sort_order=sort_order, seen_names=seen_attachment_names
            )
            _sub(file_el, "pathFileName", f"attachments/{norm_filename}")
            _sub(file_el, "internalSortOrder", sort_order)

            doc_type = getattr(doc, "document_type", None) or (doc.get("document_type") if isinstance(doc, dict) else "Beleg")
            doc_id_el = _sub(att, "documentIdentification")
            _sub(doc_id_el, "documentCanton", "CH")
            _sub(doc_id_el, "documentType", _ATTACHMENT_CODES.get(str(doc_type).strip().casefold(), "999"))

            _sub(att, "title", norm_filename)
            _sub(att, "documentFormat", doc_format)
            sort_order += 1

        _sub(header, "transactionNumber", transaction_number)
        _sub(header, "transactionDate", transaction_date)
        _sub(header, "taxPeriod", str(tax_year))
        _sub(header, "periodFrom", f"{tax_year}-01-01")
        _sub(header, "periodTo", f"{tax_year}-12-31")
        _sub(header, "canton", canton_code)
        _sub(header, "source", "0")
        _sub(header, "sourceDescription", brand_cfg["source_description"])

        # ── 2. CONTENT ────────────────────────────────────────────────────────
        content = _sub(root, "content")
        main_form = _sub(content, "mainForm")
        form_mapping = get_form_mapping(canton_code, tax_year)

        def form_element(key, parent, name, variant=0):
            return mapped_xml_element(form_mapping, key, parent, name, variant)


        # Page 1: Personal Data Partner 1
        p1 = _sub(main_form, "personDataPartner1")
        p1_id = _sub(p1, "partnerPersonIdentification")
        last_name = str(pd.get("last_name") or pd.get("official_name") or "").strip()
        first_name = str(pd.get("first_name") or "").strip()
        if not last_name or not first_name:
            raise ValueError("Enter the taxpayer's first and last names before exporting XML.")

        _sub(p1_id, "officialName", last_name)
        _sub(p1_id, "firstName", first_name)
        _sub(p1_id, "sex", _parse_sex_code(pd.get("sex") or pd.get("gender")))

        dob = _val(pd.get("date_of_birth") or pd.get("birth_date") or "")
        if dob:
            if len(dob) == 10 and "." in dob:
                parts = dob.split(".")
                dob = f"{parts[2]}-{parts[1]}-{parts[0]}"
            dob_el = _sub(p1_id, "dateOfBirth")
            _sub_ns(dob_el, NS_0044, "yearMonthDay", dob)

        raw_ahv = pd.get("ahv_number") or pd.get("vn")
        if not raw_ahv:
            raise ValueError(
                "Taxpayer AHV number (vn) is required under eCH-0119 before generating XML filing data. "
                "Please enter your AHV number in the profile."
            )

        ahv = _clean_ahv(raw_ahv)
        if not validate_swiss_ahv(ahv):
            raise ValueError(
                f"The provided AHV number '{raw_ahv}' fails Swiss NAVS13/EAN-13 checksum validation. "
                "Must be a 13-digit number beginning with 756."
            )
        _sub(p1_id, "vn", ahv)

        # Address
        town = _val(pd.get("address_city") or pd.get("city") or municipality_name or "")
        zip_code = _val(pd.get("address_zip") or pd.get("zip") or pd.get("plz") or pd.get("postal_code") or "")
        street = _val(pd.get("address_street") or pd.get("street") or "")
        house_no = _val(pd.get("house_number") or pd.get("address_number") or "")

        if town or zip_code or street:
            addr_info = _sub(p1, "addressInformation")
            postal_addr = _sub_ns(addr_info, NS_0046, "postalAddress")
            inner_addr = _sub_ns(postal_addr, NS_0010, "addressInformation")
            if street:
                _sub_ns(inner_addr, NS_0010, "street", street)
                if house_no:
                    _sub_ns(inner_addr, NS_0010, "houseNumber", house_no)
            if town:
                _sub_ns(inner_addr, NS_0010, "town", town)
            if zip_code:
                _sub_ns(inner_addr, NS_0010, "swissZipCode", zip_code)
            country_el = _sub_ns(inner_addr, NS_0010, "country")
            _sub_ns(country_el, NS_0010, "countryIdISO2", "CH")

        # Civil status
        marital_el = _sub(p1, "maritalStatusTax")
        _sub_ns(marital_el, NS_0011, "maritalStatus", civil_status_code)

        # Religion
        religion_code = _parse_religion_code(pd.get("religion") or pd.get("confession") or pd.get("church"))
        _sub(p1, "religion", religion_code)

        # Job & Employer (optional elements in eCH-0119)
        job_val = _val(pd.get("job") or pd.get("profession") or "")
        if job_val:
            _sub(p1, "job", job_val)

        employer_val = _val(pd.get("employer") or "")
        if employer_val:
            _sub(p1, "employer", employer_val)

        pow_val = _val(pd.get("place_of_work") or "")
        if pow_val:
            _sub(p1, "placeOfWork", pow_val)

        pension_member = _first_reported(ded.get("has_pillar2"), pd.get("has_pillar2"), pd.get("pk"))
        if pension_member is not None:
            _sub(p1, "paymentPension", "true" if pension_member else "false")

        # Tax municipality
        tax_muni = _sub(p1, "taxMunicipality")
        _sub_ns(tax_muni, NS_0007, "municipalityId", municipality_code)
        _sub_ns(tax_muni, NS_0007, "municipalityName", municipality_name)
        _sub_ns(tax_muni, NS_0007, "cantonAbbreviation", canton_code)

        # Person Data Partner 2 (if married and partner2 data actually provided)
        if is_married and pd2 and (pd2.get("first_name") or pd2.get("last_name") or pd2.get("ahv_number")):
            p2 = _sub(main_form, "personDataPartner2")
            p2_id = _sub(p2, "personIdentification")
            raw_ahv2 = pd2.get("ahv_number") or pd2.get("vn")
            if raw_ahv2:
                ahv2 = _clean_ahv(raw_ahv2)
                if validate_swiss_ahv(ahv2):
                    _sub_ns(p2_id, NS_0044, "vn", ahv2)
            p2_last = _val(pd2.get("last_name") or last_name)
            p2_first = _val(pd2.get("first_name") or "")
            if p2_last:
                _sub_ns(p2_id, NS_0044, "officialName", p2_last)
            if p2_first:
                _sub_ns(p2_id, NS_0044, "firstName", p2_first)
            if pd2.get("sex"):
                _sub_ns(p2_id, NS_0044, "sex", _parse_sex_code(pd2.get("sex")))
            dob2 = _val(pd2.get("date_of_birth") or "")
            if dob2:
                if len(dob2) == 10 and "." in dob2:
                    parts = dob2.split(".")
                    dob2 = f"{parts[2]}-{parts[1]}-{parts[0]}"
                dob2_el = _sub_ns(p2_id, NS_0044, "dateOfBirth")
                _sub_ns(dob2_el, NS_0044, "yearMonthDay", dob2)

            p2_town = _val(pd2.get("address_city") or town)
            p2_zip = _val(pd2.get("address_zip") or zip_code)
            p2_street = _val(pd2.get("address_street") or street)
            p2_house = _val(pd2.get("house_number") or house_no)
            if p2_town or p2_zip or p2_street:
                addr_info2 = _sub(p2, "addressInformation")
                postal_addr2 = _sub_ns(addr_info2, NS_0046, "postalAddress")
                inner_addr2 = _sub_ns(postal_addr2, NS_0010, "addressInformation")
                if p2_street:
                    _sub_ns(inner_addr2, NS_0010, "street", p2_street)
                    if p2_house:
                        _sub_ns(inner_addr2, NS_0010, "houseNumber", p2_house)
                if p2_town:
                    _sub_ns(inner_addr2, NS_0010, "town", p2_town)
                if p2_zip:
                    _sub_ns(inner_addr2, NS_0010, "swissZipCode", p2_zip)
                country_el2 = _sub_ns(inner_addr2, NS_0010, "country")
                _sub_ns(country_el2, NS_0010, "countryIdISO2", "CH")

            marital_el2 = _sub(p2, "maritalStatusTax")
            _sub_ns(marital_el2, NS_0011, "maritalStatus", civil_status_code)
            spouse_religion = pd.get("spouse_confession") or pd2.get("confession") or pd2.get("religion")
            if spouse_religion:
                _sub(p2, "religion", _parse_religion_code(spouse_religion))
            if pd2.get("job"):
                _sub(p2, "job", _val(pd2.get("job")))
            if pd2.get("employer"):
                _sub(p2, "employer", _val(pd2.get("employer")))
            if pd2.get("place_of_work"):
                _sub(p2, "placeOfWork", _val(pd2.get("place_of_work")))
            spouse_work = ded.get("spouse_work") or {}
            spouse_pension_member = _first_reported(spouse_work.get("has_pillar2"), pd2.get("has_pillar2"), pd2.get("pk"))
            if spouse_pension_member is not None:
                _sub(p2, "paymentPension", "true" if spouse_pension_member else "false")

            tax_muni2 = _sub(p2, "taxMunicipality")
            _sub_ns(tax_muni2, NS_0007, "municipalityId", municipality_code)
            _sub_ns(tax_muni2, NS_0007, "municipalityName", municipality_name)
            _sub_ns(tax_muni2, NS_0007, "cantonAbbreviation", canton_code)

        for child in pd.get("children") or []:
            if not isinstance(child, dict):
                continue
            given_name = str(child.get("first_name") or "").strip()
            family_name = str(child.get("last_name") or "").strip()
            if not (given_name or family_name):
                parts = str(child.get("name") or "").strip().rsplit(maxsplit=1)
                if len(parts) == 2:
                    given_name, family_name = parts
                elif parts:
                    given_name = parts[0]
            year = str(child.get("birth_year") or "")
            birth_date = str(child.get("date_of_birth") or "").strip()
            if not (given_name or family_name or year or birth_date):
                continue
            child_element = _sub(main_form, form_element("personal.children_in_household", "mainForm", "childData"))
            identity = _sub(child_element, "personIdentification")
            if family_name:
                _sub_ns(identity, NS_0044, "officialName", family_name)
            if given_name:
                _sub_ns(identity, NS_0044, "firstName", given_name)
            if birth_date:
                _sub_ns(_sub_ns(identity, NS_0044, "dateOfBirth"), NS_0044, "yearMonthDay", birth_date)
            elif year.isdigit() and 1900 <= int(year) <= tax_year:
                _sub_ns(_sub_ns(identity, NS_0044, "dateOfBirth"), NS_0044, "year", year)

            if child.get("address"):
                address = _sub(child_element, "addressInformation")
                postal = _sub_ns(address, NS_0046, "postalAddress")
                info = _sub_ns(postal, NS_0010, "addressInformation")
                _sub_ns(info, NS_0010, "addressLine1", child["address"])
            residence = child.get("residence") or ded.get("child_residence", pd.get("child_residence"))
            if residence is not None:
                _sub(child_element, "homeOrExternal", "true" if residence == "other" else "false")
            if child.get("school_or_company"):
                _sub(child_element, "schoolOrCompany", child["school_or_company"])
            if child.get("education_end"):
                _sub(child_element, "correctTo", child["education_end"])
            if child.get("alimony_other_person") is not None:
                _sub(child_element, "alimonyOtherPerson", "true" if child["alimony_other_person"] else "false")

        for person in pd.get("supported_persons") or []:
            if not isinstance(person, dict) or not any(person.get(key) for key in ("first_name", "last_name", "support_amount")):
                continue
            support = _sub(main_form, form_element("personal.supported_persons", "mainForm", "disabledPersonSupport"))
            if person.get("first_name") and person.get("last_name"):
                identity = _sub(support, "personIdentification")
                _sub_ns(identity, NS_0044, "officialName", person["last_name"])
                _sub_ns(identity, NS_0044, "firstName", person["first_name"])
                if person.get("birth_year"):
                    _sub_ns(_sub_ns(identity, NS_0044, "dateOfBirth"), NS_0044, "year", person["birth_year"])
            if person.get("address"):
                address = _sub(support, "addressInformation")
                postal = _sub_ns(address, NS_0046, "postalAddress")
                info = _sub_ns(postal, NS_0010, "addressInformation")
                _sub_ns(info, NS_0010, "addressLine1", person["address"])
            if person.get("support_amount") is not None:
                _sub(support, "supportAmount", _num(person["support_amount"]))

        # ── REVENUE (Page 2) ──────────────────────────────────────────────────
        revenue = _sub(main_form, "revenue")
        emp_rev = _sub(revenue, mapped_xml_element(
            form_mapping, "income.main_employment", "mainForm/revenue", "employedMainRevenue"
        ))
        reported_salary = get_reported_primary_salary(inc)
        salary_p1 = _num(reported_salary)
        if reported_salary is not None:
            _sub(emp_rev, "partner1Amount", salary_p1)

        salary_p2 = 0
        if is_married and ded.get("spouse_works") != "no":
            reported_spouse_salary = inc.get("employment_income_spouse")
            if reported_spouse_salary is None:
                reported_spouse_salary = inc.get("spouse_employment_income", inc.get("salary_p2"))
            if reported_spouse_salary is not None:
                salary_p2 = _num(reported_spouse_salary)
                _sub(emp_rev, "partner2Amount", salary_p2)

        def partner_income(tag, primary, secondary=None):
            if _num(primary) or (is_married and _num(secondary)):
                element = _sub(revenue, tag)
                if primary is not None:
                    _sub(element, "partner1Amount", _num(primary))
                if is_married and secondary is not None:
                    _sub(element, "partner2Amount", _num(secondary))

        partner_income(form_element("income.side_employment", "mainForm/revenue", "employedSidelineRevenue"), inc.get("side_job_income"), inc.get("side_job_income_spouse"))
        partner_income(form_element("income.ahv_iv_pension", "mainForm/revenue", "insuranceAHVIV100Amount"), inc.get("ahv_pension") or inc.get("pension_income"), inc.get("ahv_pension_spouse"))
        for variant, (tag, key) in enumerate((("pension1Partner1", "pk_pension"), ("pension2FPartner1", "other_pension_2"),
                         ("pension1Partner2", "pk_pension_spouse"), ("pension2FPartner2", "other_pension_2_spouse"))):
            if _num(inc.get(key)) and (is_married or not tag.endswith("Partner2")):
                pension = _sub(revenue, form_element("income.other_pensions", "mainForm/revenue", tag, variant))
                _sub(pension, "amountFinal", _num(inc[key]))
        partner_income(form_element("income.unemployment", "mainForm/revenue", "unemploymentInsurance"), inc.get("unemployment_income"), inc.get("unemployment_income_spouse"))
        partner_income(form_element("income.allowances_daily", "mainForm/revenue", "childAllowances"), inc.get("daily_allowances"), inc.get("daily_allowances_spouse"))

        raw_sec_income = next(
            (value for value in (
                inc.get("securities_income"), inc.get("interest_dividends"),
                inc.get("dividend_income"), inc.get("dividends"),
                inc.get("interest_income"), wealth.get("total_gross_income"),
            ) if value not in (None, "")),
            None,
        )
        breakdown = details.get("breakdown") or results.get("breakdown") or []
        for line in breakdown:
            if line.get("rule_key") == "asset_yield":
                raw_sec_income = line.get("amount")
                break
        sec_income = _num(raw_sec_income)
        if raw_sec_income is not None:
            _pair(_sub(revenue, mapped_xml_element(form_mapping, "income.securities", "mainForm/revenue", "securitiesRevenue")), sec_income, sec_income)

        if _num(inc.get("qualified_participations_income")):
            if _num(inc["qualified_participations_income"]) > sec_income:
                raise ValueError("Qualifizierte Beteiligungserträge dürfen den gesamten Wertschriftenertrag nicht übersteigen.")
            _sub(revenue, form_element("income.qualified_participations", "mainForm/revenue", "securitiesRevenueQualified"), _num(inc["qualified_participations_income"]))
        adapted = _adapt_profile(profile, tax_return=tax_return)
        if adapted.alimony_received:
            _sub(revenue, form_element("income.alimony_partner", "mainForm/revenue", "restRevenueAlimony"), _num(adapted.alimony_received))
        if adapted.child_alimony_received:
            _sub(revenue, form_element("income.alimony_children", "mainForm/revenue", "restRevenueAlimonyChild"), _num(adapted.child_alimony_received))
        other_items = inc.get("other_income_items") or inc.get("other_income")
        other_value = sum(_num(item.get("amount")) for item in other_items if isinstance(item, dict)) if isinstance(other_items, list) else _num(other_items)
        if other_value:
            if isinstance(other_items, list):
                descriptions = ", ".join(str(item.get("description") or "") for item in other_items if isinstance(item, dict) and item.get("description"))
                if descriptions:
                    _sub(revenue, form_element("income.other", "mainForm/revenue", "restRevenueFreeText"), descriptions)
            _sub(revenue, form_element("income.other", "mainForm/revenue", "restRevenueFreeTextAmount", 1), other_value)
        other_inc = _num(adapted.alimony_received) + _num(adapted.child_alimony_received) + _num(inc.get("self_employment_income") or 0) + _num(inc.get("pension_income") or 0)
        reported_total = _first_reported(results.get("gross_income"), details.get("gross_income"))
        tot_rev_c = Decimal(str(reported_total)) if reported_total is not None else salary_p1 + salary_p2 + sec_income + other_inc
        tot_rev_f = tot_rev_c
        tot_rev = _sub(revenue, form_element("income.total", "mainForm/revenue", "totalAmountRevenue"))
        _pair(tot_rev, tot_rev_c, tot_rev_f)

        # ── DEDUCTIONS (Page 3) ───────────────────────────────────────────────
        deduction = _sub(main_form, "deduction")

        # Extract approved deductions snapshot directly from calculation details
        ded_applied = details.get("deductions_applied") or {}
        if not isinstance(ded_applied, dict):
            ded_applied = getattr(ded_applied, "__dict__", {}) or {}

        canton_ded_list = details.get("canton_deductions_list")
        federal_ded_list = details.get("federal_deductions_list")
        if not isinstance(canton_ded_list, list) or not isinstance(federal_ded_list, list):
            raise ValueError("Calculation snapshot is missing cantonal or federal deduction lists. Please recalculate before export.")

        def _find_ded(d_list: list, *codes: str) -> Optional[Decimal]:
            for item in d_list:
                if isinstance(item, dict):
                    c = str(item.get("code") or "")
                    if c in codes:
                        return Decimal(str(item.get("amount") or 0))
            return None

        # Validate both sides before emitting anything. An absent entry is distinct
        # from an explicit zero, even when the other side also happens to be zero.
        for name, codes, input_keys in (
            ("commuting", ("commute_total", "commute_car", "commute_bike", "commute_foot", "commute_car_oev_fallback", "commute"), ("commuting", "commuting_deduction", "travel_expenses")),
            ("meals", ("meal_deduction_canteen", "meal_deduction_full", "meal_deduction_shift", "meals"), ("meals", "meal_deduction", "meal_expenses")),
            ("professional expenses", ("work_expenses_flat", "professional_expenses"), ("professional_expenses", "other_job_costs")),
            ("pillar 3a", ("pillar3a",), ("pillar3a", "pillar3a_p1", "pillar3a_contributions", "p3a")),
            ("insurance", ("health_insurance", "insurance"), ("health_insurance", "insurance_canton", "health_insurance_premiums")),
            ("donations", ("donations",), ("donations",)),
        ):
            cantonal = _find_ded(canton_ded_list, *codes)
            federal = _find_ded(federal_ded_list, *codes)
            if (cantonal is None) != (federal is None):
                raise ValueError(f"Calculation snapshot is missing a cantonal or federal {name} deduction; values cannot silently fall back. Please recalculate before export.")
            if cantonal is None and any(_num(source.get(k)) != 0 for source in (ded_applied, ded) for k in input_keys if source.get(k) is not None):
                raise ValueError(f"Calculation snapshot is missing {name} deductions for both tax levels. Please recalculate before export.")

        # 1. Commute
        commute_cost_c = _find_ded(canton_ded_list, "commute_total", "commute_car", "commute_bike", "commute_foot", "commute_car_oev_fallback", "commute")
        if commute_cost_c is None:
            commute_cost_c = 0

        commute_cost_f = _find_ded(federal_ded_list, "commute_total", "commute_car", "commute_bike", "commute_foot", "commute_car_oev_fallback", "commute")
        if commute_cost_f is None:
            if commute_cost_c > 0:
                raise ValueError(
                    "Calculation snapshot is missing explicit federal commuting deduction (DBG Art. 26). "
                    "Federal deductions cannot silently fall back to cantonal values. Please recalculate."
                )
            commute_cost_f = 0

        # 2. Meals
        meal_cost_c = _find_ded(canton_ded_list, "meal_deduction_canteen", "meal_deduction_full", "meal_deduction_shift", "meals")
        if meal_cost_c is None:
            meal_cost_c = 0

        meal_cost_f = _find_ded(federal_ded_list, "meal_deduction_canteen", "meal_deduction_full", "meal_deduction_shift", "meals")
        if meal_cost_f is None:
            if meal_cost_c > 0:
                raise ValueError(
                    "Calculation snapshot is missing explicit federal meal deduction. "
                    "Federal deductions cannot silently fall back to cantonal values. Please recalculate."
                )
            meal_cost_f = 0

        # 3. Professional expenses (no calculation formulas or silent fallbacks in exporter)
        other_job_costs_c = _find_ded(canton_ded_list, "work_expenses_flat", "professional_expenses")
        if other_job_costs_c is None:
            other_job_costs_c = 0

        other_job_costs_f = _find_ded(federal_ded_list, "work_expenses_flat", "professional_expenses")
        if other_job_costs_f is None:
            if other_job_costs_c > 0:
                raise ValueError(
                    "Calculation snapshot is missing explicit federal professional expenses deduction (DBG Art. 26). "
                    "Federal deductions cannot silently fall back to cantonal values. Please recalculate."
                )
            other_job_costs_f = 0

        job_expenses_c = commute_cost_c + meal_cost_c + other_job_costs_c + (_find_ded(canton_ded_list, "side_job_expenses") or 0)
        job_expenses_f = commute_cost_f + meal_cost_f + other_job_costs_f + (_find_ded(federal_ded_list, "side_job_expenses") or 0)

        if job_expenses_c > 0 or job_expenses_f > 0:
            job_exp_p1 = _sub(deduction, form_element("deduction.professional_expenses", "mainForm/deduction", "jobExpensesPartner1"))
            _pair(job_exp_p1, job_expenses_c, job_expenses_f)

        spouse_job_c = spouse_job_f = 0
        if is_married:
            spouse_job_codes = (
                "commute_total_spouse", "commute_car_spouse", "commute_bike_spouse", "commute_foot_spouse",
                "commute_car_oev_fallback_spouse", "meal_deduction_canteen_spouse", "meal_deduction_full_spouse",
                "meal_deduction_shift_spouse", "work_expenses_flat_spouse", "side_job_expenses_spouse",
            )
            spouse_job_c = sum(_find_ded(canton_ded_list, code) or 0 for code in spouse_job_codes)
            spouse_job_f = sum(_find_ded(federal_ded_list, code) or 0 for code in spouse_job_codes)
            if spouse_job_c or spouse_job_f:
                _pair(_sub(deduction, form_element("deduction.professional_expenses", "mainForm/deduction", "jobExpensesPartner2", 1)), spouse_job_c, spouse_job_f)

        def emit_deduction(parent, name, code):
            if code == "other_form_deductions":
                group = ("party_donations", "other_deductions", "qualified_participation_deduction")
                cantonal = sum((_find_ded(canton_ded_list, k) or 0 for k in group))
                federal = sum((_find_ded(federal_ded_list, k) or 0 for k in group))
            else:
                cantonal = _find_ded(canton_ded_list, code)
                federal = _find_ded(federal_ded_list, code)
            if code == "married_deduction" and canton_code == "ZH" and federal is not None and cantonal is None:
                # Zürich form 300, Ziffer 24.3 has no cantonal married-couple
                # deduction. This is an assessed non-applicable amount.
                cantonal = 0
            if cantonal or federal:
                if cantonal is None or federal is None:
                    raise ValueError(f"Incomplete cantonal/federal deduction: {code}")
                _pair(_sub(parent, name), cantonal, federal)

        emit_deduction(deduction, form_element("deduction.debt_interest", "mainForm/deduction", "amountLiabilitiesInterest"), "debt_interest")
        emit_deduction(deduction, form_element("deduction.alimony_partner_paid", "mainForm/deduction", "paymentAlimony"), "alimony_partner_paid")
        emit_deduction(deduction, form_element("deduction.alimony_children_paid", "mainForm/deduction", "paymentAlimonyChild"), "alimony_children_paid")

        # Pillar 3a partner 1
        p3a_p1_c = _find_ded(canton_ded_list, "pillar3a")
        if p3a_p1_c is None:
            p3a_p1_c = 0
        p3a_p1_f = _find_ded(federal_ded_list, "pillar3a")
        if p3a_p1_f is None:
            if p3a_p1_c > 0:
                raise ValueError(
                    "Calculation snapshot is missing explicit federal Pillar 3a deduction. "
                    "Please recalculate before export."
                )
            p3a_p1_f = 0

        if p3a_p1_c > 0 or p3a_p1_f > 0:
            p3a_el = _sub(deduction, form_element("deduction.pillar3a", "mainForm/deduction", "provision3aPartner1Deduction"))
            _pair(p3a_el, p3a_p1_c, p3a_p1_f)

        if is_married:
            spouse_p3a_c = _find_ded(canton_ded_list, "pillar3a_spouse")
            spouse_p3a_f = _find_ded(federal_ded_list, "pillar3a_spouse")
            if (spouse_p3a_c is None) != (spouse_p3a_f is None):
                raise ValueError("Calculation snapshot is missing a Pillar 3a deduction for partner 2. Please recalculate before export.")
            if spouse_p3a_c or spouse_p3a_f:
                _pair(_sub(deduction, form_element("deduction.pillar3a", "mainForm/deduction", "provision3aPartner2Deduction", 1)), spouse_p3a_c, spouse_p3a_f)

        # Insurance premiums & bank interest
        ins_c = _find_ded(canton_ded_list, "health_insurance", "insurance")
        if ins_c is None:
            ins_c = 0

        ins_f = _find_ded(federal_ded_list, "health_insurance", "insurance")
        if ins_f is None:
            if ins_c > 0:
                raise ValueError(
                    "Calculation snapshot is missing explicit federal health insurance deduction. "
                    "Federal health insurance limits differ from cantonal limits and cannot silently fall back. Please recalculate."
                )
            ins_f = 0

        if ins_c > 0 or ins_f > 0:
            ins_el = _sub(deduction, mapped_xml_element(form_mapping, "deduction.insurance_premiums", "mainForm/deduction", "insuranceAndInterest"))
            _pair(ins_el, ins_c, ins_f)

        donations_c = _find_ded(canton_ded_list, "donations")
        if donations_c is None:
            donations_c = 0

        donations_f = _find_ded(federal_ded_list, "donations")
        if donations_f is None:
            if donations_c > 0:
                raise ValueError(
                    "Calculation snapshot is missing explicit federal donations deduction (DBG Art. 33a). "
                    "Federal deductions cannot silently fall back to cantonal values. Please recalculate."
                )
            donations_f = 0

        for name, code in (
            ("furtherDeductionProvision", "pension_buyin"),
            ("furtherDeductionJobOrientedFurtherEducationCost", "education"),
            ("furtherDeductionFinancialManagement", "wealth_management"),
            ("furtherDeductionHandicap", "disability_costs"),
            ("furtherDeductionFreeTextAmount", "other_form_deductions"),
            ("furtherDeductionNonparentalSuperVision", "childcare_costs"),
            ("employmentBothPartner", "two_earner"),
        ):
            emit_deduction(deduction, name, code)

        # Totals
        tot_ded_c = Decimal(str(details.get("canton_deductions_total"))) if details.get("canton_deductions_total") is not None else (job_expenses_c + p3a_p1_c + ins_c + donations_c)
        tot_ded_f = Decimal(str(details.get("federal_deductions_total"))) if details.get("federal_deductions_total") is not None else (job_expenses_f + p3a_p1_f + ins_f + donations_f)
        additional_and_social = ("medical_expenses", "donations", "child_deduction", "support_deduction", "married_deduction")
        regular_c = tot_ded_c - sum(_find_ded(canton_ded_list, code) or 0 for code in additional_and_social)
        regular_f = tot_ded_f - sum(_find_ded(federal_ded_list, code) or 0 for code in additional_and_social)
        tot_ded = _sub(deduction, form_element("deduction.total", "mainForm/deduction", "totalAmountDeduction"))
        _pair(tot_ded, regular_c, regular_f)

        actual_3a = _first_reported(ded.get("pillar3a_total"), ded.get("pillar3a_contributions"), ded.get("pillar3a_p1"), ded.get("pillar3a"))
        if actual_3a is not None:
            _sub(deduction, "provision3aPartner1Effective", _num(actual_3a))
        if is_married and ded.get("pillar3a_spouse") is not None:
            _sub(deduction, "provision3aPartner2Effective", _num(ded["pillar3a_spouse"]))

        if any(_find_ded(canton_ded_list, key) or _find_ded(federal_ded_list, key) for key in ("qualified_participation_deduction",)):
            _sub(deduction, "furtherDeductionFreeText", "Weitere Abzüge inkl. Teilbesteuerung qualifizierter Beteiligungen (Formular 345)")

        # ── REVENUE CALCULATION (Page 3) ──────────────────────────────────────
        rev_calc = _sub(main_form, "revenueCalculation")
        r_tot = _sub(rev_calc, "totalAmountRevenue")
        _pair(r_tot, tot_rev_c, tot_rev_f)

        d_tot = _sub(rev_calc, "totalAmountDeduction")
        _pair(d_tot, regular_c, regular_f)

        calc_taxable_c = _first_reported(
            getattr(calculation, "taxable_income", None), details.get("canton_taxable_income"),
            details.get("cantonal_taxable_income"), details.get("taxable_income"),
            results.get("cantonal_taxable_income"), results.get("taxable_income"),
        )
        calc_taxable_f = _first_reported(
            getattr(calculation, "federal_taxable_income", None), details.get("federal_taxable_income"),
            results.get("federal_taxable_income"),
        )
        net_c = tot_rev_c - regular_c
        net_f = tot_rev_f - regular_f
        _pair(_sub(rev_calc, form_element("income.net", "mainForm/revenueCalculation", "netIncome")), net_c, net_f)
        emit_deduction(rev_calc, form_element("deduction.medical_costs", "mainForm/revenueCalculation", "deductionDiseaseAndAccident"), "medical_expenses")
        emit_deduction(rev_calc, form_element("deduction.donations", "mainForm/revenueCalculation", "deductionCharity"), "donations")
        adjusted_c = _num(net_c) - _num(_find_ded(canton_ded_list, "medical_expenses")) - _num(donations_c)
        adjusted_f = _num(net_f) - _num(_find_ded(federal_ded_list, "medical_expenses")) - _num(donations_f)
        _pair(_sub(rev_calc, form_element("income.net_pure", "mainForm/revenueCalculation", "adjustedNetIncome")), adjusted_c, adjusted_f)
        child_is_external = ded.get("child_residence", pd.get("child_residence", "me")) == "other"
        for outside, tag, key in ((False, "socialDeductionHomeChild", "home_amount"), (True, "socialDeductionExternalChild", "external_amount")):
            amounts = []
            for d_list in (canton_ded_list, federal_ded_list):
                item = next((entry for entry in d_list or [] if entry.get("code") == "child_deduction"), {})
                amounts.append(_num(item[key]) if key in item else (_find_ded(d_list, "child_deduction") or 0 if child_is_external == outside else 0))
            if any(amounts):
                _pair(_sub(rev_calc, tag), *amounts)
        emit_deduction(rev_calc, form_element("deduction.supported_persons", "mainForm/revenueCalculation", "socialDeductionSupportedPerson"), "support_deduction")
        emit_deduction(rev_calc, "socialDeductionPartner", "married_deduction")
        _pair(_sub(rev_calc, form_element("income.taxable", "mainForm/revenueCalculation", "totalAmountFiscalRevenue")),
              max(0, _num(calc_taxable_c) if calc_taxable_c is not None else tot_rev_c - tot_ded_c),
              max(0, _num(calc_taxable_f) if calc_taxable_f is not None else tot_rev_f - tot_ded_f))

        # ── ASSETS (Page 4) ───────────────────────────────────────────────────
        asset = _sub(main_form, "asset")
        bank_accounts_list = wealth.get("bank_accounts") or []
        securities_positions_list = wealth.get("securities_positions") or wealth.get("securities") or []
        reported_positions = [
            value
            for entry in (*bank_accounts_list, *securities_positions_list)
            if isinstance(entry, dict)
            for value in (_first_reported(entry.get("balance"), entry.get("balance_chf"),
                                         entry.get("total_value_chf"), entry.get("value")),)
            if value is not None
        ]
        gross_wealth_val = _first_reported(
            sum(float(value) for value in reported_positions) if reported_positions else None,
            wealth.get("total_wealth"), wealth.get("bank_balance"),
        )
        if gross_wealth_val is not None:
            gross_wealth_val = _num(gross_wealth_val)

        reported_debt = _first_reported(
            liab.get("total_debt"), liab.get("total"), liab.get("debt"),
            wealth.get("debts"), wealth.get("total_debts"),
        )
        debts_val = _num(reported_debt) if reported_debt is not None else None
        saved_taxable_wealth = results.get("taxable_wealth")
        if saved_taxable_wealth is None:
            saved_taxable_wealth = details.get("taxable_wealth")
        if saved_taxable_wealth is not None:
            for line in details.get("breakdown") or results.get("breakdown") or []:
                if line.get("rule_key") == "gross_wealth":
                    gross_wealth_val = _num(line.get("amount"))
                if line.get("rule_key") == "liabilities":
                    debts_val = abs(_num(line.get("amount")))
        adapted = _adapt_profile(profile, tax_return=tax_return)
        cash_value = _num(wealth.get("cash") or wealth.get("cash_value")) + _num(wealth.get("gold_value") or wealth.get("precious_metals_value"))
        vehicle_value = sum(_num(item.get("value") if isinstance(item, dict) else item) for item in wealth.get("vehicles") or [])
        listed_other = sum(_num(item.get("value") or item.get("value_chf")) if isinstance(item, dict) else _num(item) for item in wealth.get("other_assets") or [])
        securities_value = int(adapted.bank_accounts_balance + adapted.securities_tax_value)
        if gross_wealth_val is not None and not (bank_accounts_list or securities_positions_list or cash_value or vehicle_value or adapted.other_assets or adapted.real_estate_tax_value):
            securities_value = gross_wealth_val
        if securities_value:
            _sub(_sub(asset, form_element("assets.securities_cash_accounts", "mainForm/asset", "movablePropertySecuritiesAndAssets")), "fiscalValue", securities_value)
        if cash_value:
            _sub(_sub(asset, form_element("assets.cash_gold", "mainForm/asset", "movablePropertyCashValue")), "fiscalValue", cash_value)
        life_value = _num(wealth.get("life_insurance_value"))
        if life_value:
            _sub(_sub(asset, form_element("assets.life_insurance", "mainForm/asset", "movablePropertyLifeInsurances")), "lifeInsuranceFiscalValue", life_value)
        if vehicle_value:
            _sub(_sub(asset, form_element("assets.vehicles", "mainForm/asset", "movablePropertyVehicle")), "fiscalValue", vehicle_value)
        if listed_other:
            _sub(_sub(asset, form_element("assets.other", "mainForm/asset", "movablePropertyFreeTextAmount")), "fiscalValue", listed_other)
        if gross_wealth_val is not None:
            _sub(_sub(asset, form_element("assets.total", "mainForm/asset", "totalAmountAssets")), "fiscalValue", gross_wealth_val)
        if debts_val is not None:
            _sub(_sub(asset, form_element("assets.debts", "mainForm/asset", "totalAmountLiabilities")), "fiscalValue", debts_val)
        if saved_taxable_wealth is not None or gross_wealth_val is not None:
            taxable_wealth = _num(saved_taxable_wealth) if saved_taxable_wealth is not None else gross_wealth_val - (debts_val or 0)
            _sub(_sub(asset, form_element("assets.taxable", "mainForm/asset", "totalAmountFiscalAssets")), "fiscalValue", max(0, taxable_wealth))

        if life_value:
            _sub(asset, form_element("assets.life_insurance", "mainForm/asset", "moveablePropertyLifeInsurancesTotal", 1), life_value)

        amount_received = _num(wealth.get("inheritance_gift_received"))
        capital = _num(inc.get("capital_payments"))
        if amount_received or capital:
            benefit = _sub(main_form, "benefit")
            if amount_received:
                received = _sub(benefit, "restBenefitPaymentReceived")
                _sub(received, form_element("special.gifts_inheritance_received", "mainForm/benefit/restBenefitPaymentReceived", "amount"), amount_received)
                _sub(benefit, "benefitNote", "Ziffer 50 – Erbschaften und Schenkungen im Steuerjahr (Gesamtbetrag)")
            if capital:
                _sub(benefit, form_element("special.capital_payments", "mainForm/benefit", "paymentAmountTotal"), capital)

        # ── ANNEX: LIST OF SECURITIES & WITHHOLDING TAX REFUND (eCH-0196) ─────
        if bank_accounts_list or securities_positions_list or sec_income > 0:
            sec_list = _sub(content, "listOfSecurities")
            first_acc = bank_accounts_list[0] if bank_accounts_list else {}
            iban = _val(first_acc.get("iban") or wealth.get("iban") or "")
            bank_name = _val(first_acc.get("bank_name") or wealth.get("bank_name") or "")
            if iban or bank_name:
                bank_acc = _sub(sec_list, "bankAccount")
                if iban and iban != "–":
                    _sub(bank_acc, "ibanNumber", re.sub(r"\s+", "", iban))
                if bank_name:
                    _sub(bank_acc, "bankName", bank_name)
                _sub(bank_acc, "accountOwner", f"{first_name} {last_name}".strip())

            if securities_positions_list:
                for sp in securities_positions_list:
                    sec_entry = _sub(sec_list, "securityEntry")
                    _sub(sec_entry, "originalCurrency", _val(sp.get("currency") or "CHF"))
                    desc = f"{sp.get('name', 'Wertschrift')} {sp.get('isin', '')} (eCH-0196)".strip()
                    _sub(sec_entry, "detailedDescription", desc)
                    _sub(sec_entry, "countryOfDepositaryBank", "CH")
                    pos_val = _first_reported(sp.get("tax_value"), sp.get("val"), sp.get("total_value_chf"), sp.get("value"), sp.get("value_chf"))
                    if pos_val is not None:
                        _pair(_sub(sec_entry, "taxValueEndOfYear"), pos_val, pos_val)
                    pos_inc = _first_reported(sp.get("gross_revenue_with_tax"), sp.get("mit"), sp.get("income_chf"), sp.get("dividend"))
                    if pos_inc is not None:
                        _pair(_sub(sec_entry, "grossRevenueA"), pos_inc, pos_inc)
                    without_tax = _first_reported(sp.get("gross_revenue_without_tax"), sp.get("ohne"))
                    if without_tax is not None:
                        _pair(_sub(sec_entry, "grossRevenueB"), without_tax, without_tax)
            elif bank_accounts_list:
                sec_entry = _sub(sec_list, "securityEntry")
                _sub(sec_entry, "originalCurrency", "CHF")
                desc = f"Bankkonto {bank_name}".strip()
                if iban and iban != "–":
                    desc += f" {iban}"
                _sub(sec_entry, "detailedDescription", f"{desc} (eCH-0196)".strip())
                _sub(sec_entry, "countryOfDepositaryBank", "CH")
                if gross_wealth_val is not None:
                    _pair(_sub(sec_entry, "taxValueEndOfYear"), gross_wealth_val, gross_wealth_val)
                if raw_sec_income is not None:
                    _pair(_sub(sec_entry, "grossRevenueA"), sec_income, sec_income)

            if securities_value:
                _pair(_sub(sec_list, "totalTaxValue"), securities_value, securities_value)

            if raw_sec_income is not None:
                _pair(_sub(sec_list, "subtotalGrossRevenueA1"), sec_income, sec_income)
                _pair(_sub(sec_list, "totalGrossRevenue"), sec_income, sec_income)

            # Withholding tax is not inferable from interest or dividend income.
            # It is exported only when the taxpayer (or a verified security
            # statement) supplied an explicit amount.  A 35% assumption would
            # create a false reclaim claim.
            reported_withholding_tax = sum(
                _num(
                    position.get("withholding_tax")
                    or position.get("withholding_tax_chf")
                    or position.get("verrechnungssteuer")
                    or 0
                )
                for position in securities_positions_list
                if isinstance(position, dict)
            )
            if reported_withholding_tax <= 0:
                reported_withholding_tax = _num(
                    wealth.get("withholding_tax")
                    or wealth.get("withholding_tax_chf")
                    or inputs.get("withholding_tax")
                    or 0
                )
            if reported_withholding_tax > 0:
                _sub(sec_list, "withholdingTax", f"{reported_withholding_tax:.2f}")

        qualified_revenue = _num(inc.get("qualified_participations_income"))
        if qualified_revenue:
            qualified_annex = _sub(content, "qualifiedInvestmentsPrivate")
            _sub(qualified_annex, "totalGrossRevenuePrivate", qualified_revenue)
            qualified_c = _find_ded(canton_ded_list, "qualified_participation_deduction")
            qualified_f = _find_ded(federal_ded_list, "qualified_participation_deduction")
            if qualified_c is not None or qualified_f is not None:
                _pair(_sub(qualified_annex, "deductionPartialTaxation"), qualified_c, qualified_f)

        # ── ANNEX: JOB EXPENSES FORM ──────────────────────────────────────────
        if job_expenses_c or job_expenses_f or spouse_job_c or spouse_job_f:
            annex = _sub(content, "jobExpenses")
            for partner, total_c, total_f in ((1, job_expenses_c, job_expenses_f), (2, spouse_job_c, spouse_job_f)):
                if not total_c and not total_f:
                    continue
                block = _sub(annex, f"jobExpensePartner{partner}")
                suffix = "_spouse" if partner == 2 else ""
                for code, tag in (
                    ("commute_total", "ticketCostPublicTransport"),
                    ("commute_car_oev_fallback", "ticketCostPublicTransport"),
                    ("commute_bike", "bicycleOrSmallMotorbike"),
                    ("commute_car", "amountMotorvehicle"),
                    ("meal_deduction_canteen", "cateringSubsidized"),
                    ("meal_deduction_full", "cateringNonSubsidized"),
                    ("meal_deduction_shift", "cateringShiftWork"),
                    ("work_expenses_flat", "remainingJobCostFlatrate"),
                    ("side_job_expenses", "sidelineFlatrate"),
                ):
                    c = _find_ded(canton_ded_list, code + suffix)
                    f = _find_ded(federal_ded_list, code + suffix)
                    if c or f:
                        _pair(_sub(block, tag), c, f)
                _pair(_sub(block, "totalAmountJobExpenses"), total_c, total_f)
                if partner == 1 and pow_val:
                    _sub(block, "placeOfWorkAddress", pow_val)

        # ── ANNEX: INSURANCE PREMIUMS FORM ────────────────────────────────────
        if ins_c > 0 or ins_f > 0:
            ins_annex = _sub(content, "insurancePremiums")
            single_ins = _sub(ins_annex, "deductionInsuranceAndInterestSingle" if not is_married else "deductionInsuranceAndInterestMarried")
            _pair(single_ins, ins_c, ins_f)

            final_ins = _sub(ins_annex, "finalDeduction")
            _pair(final_ins, ins_c, ins_f)

            # Never represent a capped deduction as actual premium if unknown (Client Compliance Rule)
            raw_paid = (
                ded.get("health_insurance_actual")
                or ded.get("health_insurance_premium_paid")
                or ded.get("health_insurance_paid")
                or (inputs.get("health_insurance_premium_paid") if isinstance(inputs, dict) else None)
                or (inputs.get("health_insurance_actual") if isinstance(inputs, dict) else None)
                or getattr(calculation, "health_insurance_premium_paid", None)
            )
            if raw_paid is not None and _num(raw_paid) > 0:
                _sub(ins_annex, "privateHealthInsurance", _num(raw_paid))

            _sub(ins_annex, "interestSavings", sec_income)

        # Format and output UTF-8 XML string
        raw_xml = ET.tostring(root, encoding="utf-8")
        dom = xml.dom.minidom.parseString(raw_xml)
        pretty_xml = dom.toprettyxml(indent="  ", encoding="utf-8").decode("utf-8")

        # Strip extra blank lines minidom might introduce
        clean_lines = [line for line in pretty_xml.splitlines() if line.strip()]
        return "\n".join(clean_lines)


# Singleton instance
ech_export_service = Ech0119ExportService()


def generate_ech_xml(
    tax_return: Any,
    profile: Any,
    calculation: Any,
    attachments: Optional[List[Dict[str, Any]]] = None,
) -> str:
    """Public helper function for exporting eCH-0119 v4 XML."""
    return ech_export_service.generate_ech0119_xml(tax_return, profile, calculation, attachments)


def validate_ech_xml(xml_content: str) -> Tuple[bool, List[str]]:
    """Public helper function for validating XML against official eCH-0119 v4 XSD."""
    return ech_export_service.validate_xml(xml_content)
