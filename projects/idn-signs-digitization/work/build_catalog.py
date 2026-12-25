"""Сборка закрытого каталога ИДН и дорожных знаков 1.17 для слоя префектуры.

Источник: папка выгрузки АСУ ОДС (по умолчанию
C:\\Users\\root\\Downloads\\IDN_Znaki_SAO_2026-12-23), файлы:
  - geojson/idn_polygons_wgs84.geojson (691 полигон ИДН)
  - geojson/znaki_1_17_points_wgs84.geojson (757 точек знаков 1.17)

Выход (вне открытого репозитория, в .gitignore):
  photo-service/assets/idn-signs-points.json

Правила распределения по 16 картам районов:
  - Объект попадает на карту своего географического района.
  - ИДН 982648551 («Вне границ САО» за береговой вырезкой) относится к nearest_district
    («Войковский») с флагом outsideBoundary: true и исходным sourceDistrict.
  - Объекты «АвД САО» остаются на карте района, где расположены физически.
  - Если балансодержатель ГБУ «Жилищник …» не совпадает с картой района,
    ставится флаг balanceMismatch: true (в карточке и фильтре префектуры).
"""
from __future__ import annotations

import argparse
import json
import math
from collections import Counter
from pathlib import Path
from typing import Any

DEFAULT_SOURCE = Path(r"C:\Users\root\Downloads\IDN_Znaki_SAO_2026-12-23")
REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_OUTPUT = REPO_ROOT / "photo-service" / "assets" / "idn-signs-points.json"

SAO_DISTRICTS = frozenset({
    "Аэропорт", "Беговой", "Бескудниковский", "Войковский", "Восточное Дегунино",
    "Головинский", "Дмитровский", "Западное Дегунино", "Коптево", "Левобережный",
    "Молжаниновский", "Савеловский", "Сокол", "Тимирязевский", "Ховрино", "Хорошевский",
})

ALLOWED_ASU_PREFIX = "https://reestr-ogh.mos.ru/"


def _is_finite_coord(lon: Any, lat: Any) -> bool:
    return (
        isinstance(lon, (int, float))
        and isinstance(lat, (int, float))
        and not isinstance(lon, bool)
        and not isinstance(lat, bool)
        and math.isfinite(lon)
        and math.isfinite(lat)
        and 37.0 <= lon <= 38.0
        and 55.4 <= lat <= 56.1
    )


def _validate_ring(ring: Any, uid: str) -> None:
    if not isinstance(ring, list) or len(ring) < 4:
        raise ValueError(f"{uid}: некорректное кольцо полигона (меньше 4 точек).")
    for pt in ring:
        if not isinstance(pt, list) or len(pt) < 2 or not _is_finite_coord(pt[0], pt[1]):
            raise ValueError(f"{uid}: некорректная координата полигона: {pt!r}.")
    if ring[0][0] != ring[-1][0] or ring[0][1] != ring[-1][1]:
        raise ValueError(f"{uid}: кольцо полигона не замкнуто.")


def _validate_geometry(geometry: Any, kind: str, uid: str) -> dict[str, Any]:
    if not isinstance(geometry, dict):
        raise ValueError(f"{uid}: отсутствует геометрия.")
    gtype = geometry.get("type")
    coords = geometry.get("coordinates")
    if kind == "idn":
        if gtype == "Polygon" and isinstance(coords, list) and coords:
            for ring in coords:
                _validate_ring(ring, uid)
            return {"type": "Polygon", "coordinates": coords}
        if gtype == "MultiPolygon" and isinstance(coords, list) and coords:
            for poly in coords:
                if not isinstance(poly, list) or not poly:
                    raise ValueError(f"{uid}: пустой полигон в MultiPolygon.")
                for ring in poly:
                    _validate_ring(ring, uid)
            return {"type": "MultiPolygon", "coordinates": coords}
        raise ValueError(f"{uid}: ожидается Polygon/MultiPolygon для ИДН, получено {gtype!r}.")
    if gtype != "Point" or not isinstance(coords, list) or len(coords) < 2 or not _is_finite_coord(coords[0], coords[1]):
        raise ValueError(f"{uid}: ожидается корректная Point для знака 1.17.")
    return {"type": "Point", "coordinates": [coords[0], coords[1]]}


def _safe_asu_url(value: Any) -> str:
    text = str(value or "").strip()
    return text if text.startswith(ALLOWED_ASU_PREFIX) else ""


def _num_or_none(value: Any) -> float | int | None:
    if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value):
        return value
    return None


def _text(value: Any) -> str:
    return str(value or "").strip()


def _holder_district(balance_holder: str) -> str | None:
    if not balance_holder or balance_holder == "АвД САО":
        return None
    prefix = "Жилищник "
    if balance_holder.startswith(prefix):
        candidate = balance_holder[len(prefix):].strip()
        if candidate in SAO_DISTRICTS:
            return candidate
    return None


def _build_entry(feature: dict[str, Any], kind: str) -> dict[str, Any]:
    props = feature.get("properties")
    if not isinstance(props, dict):
        raise ValueError(f"{kind}: feature без properties.")
    uid = _text(props.get("feature_uid"))
    asu_id = _text(props.get("asu_id"))
    if not uid or not asu_id:
        raise ValueError(f"{kind}: отсутствует feature_uid или asu_id.")

    geometry = _validate_geometry(feature.get("geometry"), kind, uid)
    lon = _num_or_none(props.get("lon"))
    lat = _num_or_none(props.get("lat"))
    if not _is_finite_coord(lon, lat):
        if kind == "sign_1_17":
            lon, lat = geometry["coordinates"][0], geometry["coordinates"][1]
        else:
            raise ValueError(f"{uid}: некорректный центроид lon={lon!r}, lat={lat!r}.")

    source_district = _text(props.get("district"))
    nearest_district = _text(props.get("nearest_district"))
    outside_boundary = source_district not in SAO_DISTRICTS
    district = nearest_district if outside_boundary else source_district
    if district not in SAO_DISTRICTS:
        raise ValueError(f"{uid}: не удалось определить район САО (district={source_district!r}, nearest={nearest_district!r}).")

    balance_holder = _text(props.get("balance_holder"))
    holder_group = _text(props.get("holder_group")) or ("АвД САО" if balance_holder == "АвД САО" else "ГБУ Жилищник")
    expected_district = _holder_district(balance_holder)
    balance_mismatch = expected_district is not None and expected_district != district

    geom_check = _text(props.get("geom_check")) or "ОК"
    subtype = _text(props.get("subtype"))
    odh_name = _text(props.get("odh_name"))
    is_idn = kind == "idn"
    title_prefix = "ИДН" if is_idn else "Знак 1.17"
    label = f"{title_prefix} · {odh_name}" if odh_name else f"{title_prefix} · ID {asu_id}"

    entry: dict[str, Any] = {
        "id": uid,
        "kind": kind,
        "asuId": asu_id,
        "rootId": _text(props.get("root_id")),
        "recordId": _text(props.get("record_id")),
        "district": district,
        "sourceDistrict": source_district,
        "nearestDistrict": nearest_district,
        "outsideBoundary": outside_boundary,
        "balanceHolder": balance_holder,
        "holderGroup": holder_group,
        "balanceMismatch": balance_mismatch,
        "label": label,
        "subtype": subtype,
        "color": _text(props.get("color")) or ("#E63946" if is_idn else "#1D4ED8"),
        "stroke": _text(props.get("stroke")) or ("#7F1D1D" if is_idn else "#1E3A8A"),
        "coordinates": [round(float(lon), 7), round(float(lat), 7)],
        "geometry": geometry if is_idn else None,
        "odhId": _text(props.get("odh_id")),
        "odhName": odh_name,
        "status": _text(props.get("status")),
        "typeName": _text(props.get("type_name")),
        "axis": _text(props.get("axis")),
        "side": _text(props.get("side")),
        "placement": _text(props.get("placement")),
        "note": _text(props.get("note")),
        "startDate": _text(props.get("start_date")),
        "signDate": _text(props.get("sign_date")),
        "nearestPairId": _text(props.get("nearest_pair_id")),
        "nearestPairM": _num_or_none(props.get("nearest_pair_m")),
        "hasPair100m": bool(props.get("has_pair_100m")),
        "pairStatus": _text(props.get("pair_status")),
        "geomCheck": geom_check,
        "asuUrl": _safe_asu_url(props.get("asu_url")),
        "slots": [{"id": f"idn-sign:{uid}"}],
    }

    if is_idn:
        entry.update({
            "material": _text(props.get("material")) or "Не указан",
            "areaCoordXlsM2": _num_or_none(props.get("area_coord_xls_m2")),
            "areaMskM2": _num_or_none(props.get("area_msk_m2")),
            "areaUtmM2": _num_or_none(props.get("area_utm_m2")),
            "lengthM": _num_or_none(props.get("length_m")),
            "startM": _num_or_none(props.get("start_m")),
            "endM": _num_or_none(props.get("end_m")),
            "inOdhArea": _text(props.get("in_odh_area")),
        })
    else:
        entry.update({
            "gostName": _text(props.get("gost_name")),
            "axisPosM": _num_or_none(props.get("axis_pos_m")),
            "areaM2": _num_or_none(props.get("area_m2")),
            "installType": _text(props.get("install_type")),
            "heightM": _num_or_none(props.get("height_m")),
            "yellowBg": bool(props.get("yellow_bg")),
        })
    return entry


def build_catalog(source_dir: Path) -> dict[str, Any]:
    idn_path = source_dir / "geojson" / "idn_polygons_wgs84.geojson"
    signs_path = source_dir / "geojson" / "znaki_1_17_points_wgs84.geojson"
    for path in (idn_path, signs_path):
        if not path.is_file():
            raise FileNotFoundError(f"Не найден файл источника: {path}")

    idn_fc = json.loads(idn_path.read_text(encoding="utf-8"))
    signs_fc = json.loads(signs_path.read_text(encoding="utf-8"))
    if idn_fc.get("type") != "FeatureCollection" or signs_fc.get("type") != "FeatureCollection":
        raise ValueError("Исходные файлы должны быть GeoJSON FeatureCollection.")

    points: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for feature in idn_fc.get("features") or []:
        entry = _build_entry(feature, "idn")
        if entry["id"] in seen_ids:
            raise ValueError(f"Дубликат id: {entry['id']}")
        seen_ids.add(entry["id"])
        points.append(entry)
    for feature in signs_fc.get("features") or []:
        entry = _build_entry(feature, "sign_1_17")
        if entry["id"] in seen_ids:
            raise ValueError(f"Дубликат id: {entry['id']}")
        seen_ids.add(entry["id"])
        points.append(entry)

    if not points:
        raise ValueError("Каталог пуст.")

    points.sort(key=lambda item: (item["district"], item["kind"], item["odhName"], item["asuId"]))
    return {
        "version": 1,
        "sourceDate": "2026-12-23",
        "points": points,
    }


def summarize(catalog: dict[str, Any]) -> dict[str, Any]:
    points = catalog["points"]
    return {
        "total": len(points),
        "by_kind": dict(Counter(p["kind"] for p in points)),
        "outside_boundary": sum(1 for p in points if p["outsideBoundary"]),
        "balance_mismatch": sum(1 for p in points if p["balanceMismatch"]),
        "geom_check_non_ok": sum(1 for p in points if p["geomCheck"] != "ОК"),
        "districts": len({p["district"] for p in points}),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Сборка закрытого каталога ИДН и знаков 1.17 САО")
    parser.add_argument("--source", type=Path, default=DEFAULT_SOURCE, help="Папка выгрузки IDN_Znaki_SAO_2026-12-23")
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT, help="Путь к idn-signs-points.json")
    args = parser.parse_args()

    catalog = build_catalog(args.source)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(catalog, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(json.dumps({"output": str(args.output), "bytes": args.output.stat().st_size, **summarize(catalog)}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
