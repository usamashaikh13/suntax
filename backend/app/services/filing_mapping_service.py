"""Load canton and tax-year form mappings shared by the guide and XML exporter."""
import json
from functools import lru_cache
from pathlib import Path

_MAPPING_DIR = Path(__file__).resolve().parents[1] / "data" / "filing_mappings"


@lru_cache(maxsize=64)
def get_form_document(canton: str, year: int):
    if len(canton) != 2 or not canton.isascii() or not canton.isalpha():
        return {}
    path = _MAPPING_DIR / f"{canton.lower()}_{int(year)}.json"
    if not path.is_file():
        return {}
    data = json.loads(path.read_text(encoding="utf-8"))
    return data


def get_form_mapping(canton: str, year: int):
    return {field["key"]: field for field in get_form_document(canton, year).get("fields", [])}


def mapped_xml_element(mapping, key, expected_parent, fallback):
    """Use simple, verified paths; compound draft paths need dedicated serializers."""
    field = mapping.get(key)
    if not field:
        return fallback
    path = field.get("ech0119", {}).get("path") or ""
    parent, _, name = path.rpartition("/")
    if parent != expected_parent or not name.isascii() or not name.isalnum():
        raise ValueError(f"Invalid filing mapping path for {key}")
    return name
