"""Проверка закрытого слоя префектуры «Оцифровка ИДН и знаков 1.17»."""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ALL_16_DISTRICTS = {
    "Аэропорт", "Беговой", "Бескудниковский", "Войковский", "Восточное Дегунино",
    "Головинский", "Дмитровский", "Западное Дегунино", "Коптево", "Левобережный",
    "Молжаниновский", "Савеловский", "Сокол", "Тимирязевский", "Ховрино", "Хорошевский",
}
ALL_16_SLUGS = [
    "aeroport", "begovoy", "beskudnikovskiy", "dmitrovskiy", "golovinskiy",
    "horoshevskiy", "hovrino", "koptevo", "levoberezhnyy", "molzhaninovskiy",
    "savelovskiy", "sokol", "timiryazevskiy", "vostochnoe-degunino", "voykovskiy",
    "zapadnoe-degunino",
]


def test_private_catalog_is_gitignored_and_not_in_public_layers():
    gitignore = (ROOT / ".gitignore").read_text(encoding="utf-8")
    assert "/photo-service/assets/idn-signs-points.json" in gitignore
    public_layers = ROOT / "districts" / "layers"
    leaked = list(public_layers.rglob("*idn*")) + list(public_layers.rglob("*znak*"))
    assert not leaked, f"Закрытый слой не должен лежать в публичных districts/layers: {leaked}"


def test_district_pages_template_sidewalk_bridge_and_review_wire_idn_signs():
    template = (ROOT / "work" / "district_page_template.html").read_text(encoding="utf-8")
    for needle in (
        "map-fallback.js?v=20261225-idn",
        "point-popover.js?v=20261225-idn",
        "idn-signs-layer.css?v=20261228-gbu",
        "idn-signs-layer.js?v=20261228-gbu",
        "sidewalk-shoot-layer.js?v=20261225-idn2",
        "state.sidewalkLayer.setIdnSignsVisible?.(isPrefecture() || isDistrictEditor());",
    ):
        assert needle in template, f"Шаблон без {needle}"

    for slug in ALL_16_SLUGS:
        page = (ROOT / "districts" / f"{slug}.html").read_text(encoding="utf-8")
        assert "idn-signs-layer.css?v=20261228-gbu" in page, slug
        assert "idn-signs-layer.js?v=20261228-gbu" in page, slug
        assert "setIdnSignsVisible?.(isPrefecture() || isDistrictEditor())" in page, slug

    sidewalk_js = (ROOT / "districts" / "sidewalk-shoot-layer.js").read_text(encoding="utf-8")
    assert "initIdnSignsLayer" in sidewalk_js
    assert "setIdnSignsVisible: on => idnSignsLayer?.setVisible(on)" in sidewalk_js
    assert "idnSignsLayer?.setVisible(false)" in sidewalk_js

    review_html = (ROOT / "districts" / "review.html").read_text(encoding="utf-8")
    assert 'data-mode="idn-signs"' in review_html
    assert "MODES['idn-signs']" in review_html
    assert "/api/object-photo-points/idn-signs/district" in review_html
    assert "['yard-paths','stairs','idn-signs'].includes(state.mode)" in review_html


def test_idn_signs_frontend_guards_and_features():
    js = (ROOT / "districts" / "idn-signs-layer.js").read_text(encoding="utf-8")
    css = (ROOT / "districts" / "idn-signs-layer.css").read_text(encoding="utf-8")
    assert "Оцифровка ИДН и знаков 1.17" in js
    assert "getUser?.()?.role === 'prefecture_admin'" in js
    assert "innerHTML" not in js, "Слой должен рендерить данные только через DOM API без innerHTML"
    assert "https://reestr-ogh.mos.ru/" in js
    for label in ("Тип и материал", "Статус фото", "Балансодержатель", "Сверка пар ≤ 100 м"):
        assert label in js
    assert "Скачать GeoJSON" in js
    assert "OVERVIEW_MAX_ZOOM = 18" in js
    assert "spreadStackedPoints" in js
    assert "isPicking?.()" in js
    assert "Открыть пару →" in js
    assert "makeBumpIconSvg" in js and "makeSign117Svg" in js
    assert "#idnSignsDigitizationLayer" in css

    popover_js = (ROOT / "districts" / "point-popover.js").read_text(encoding="utf-8")
    assert "idn: { color: '#E63946', label: 'ИДН' }" in popover_js
    assert "sign_1_17: { color: '#1D4ED8', label: 'Знак 1.17' }" in popover_js

    fallback_js = (ROOT / "districts" / "map-fallback.js").read_text(encoding="utf-8")
    assert "idn-poly:" in fallback_js

    backend_js = (ROOT / "photo-service" / "src" / "tpu-points" / "idn-signs-layer.js").read_text(encoding="utf-8")
    assert "IDN_SIGNS_CATALOG_PATH" in backend_js


def test_generated_private_catalog_integrity():
    catalog_path = ROOT / "photo-service" / "assets" / "idn-signs-points.json"
    if not catalog_path.exists():
        return
    data = json.loads(catalog_path.read_text(encoding="utf-8"))
    assert data["version"] == 1
    points = data["points"]
    assert len(points) == 1448
    idn = [p for p in points if p["kind"] == "idn"]
    signs = [p for p in points if p["kind"] == "sign_1_17"]
    assert len(idn) == 691
    assert len(signs) == 757
    assert {p["district"] for p in points} == ALL_16_DISTRICTS
    assert len({p["id"] for p in points}) == 1448
    assert len({p["slots"][0]["id"] for p in points}) == 1448
    assert all("azimuth" not in p["slots"][0] for p in points)
    assert all(p["geometry"]["type"] in ("Polygon", "MultiPolygon") for p in idn)
    assert all(p["asuUrl"].startswith("https://reestr-ogh.mos.ru/") for p in points)

    outside = [p for p in points if p["outsideBoundary"]]
    assert len(outside) == 1
    assert outside[0]["asuId"] == "982648551"
    assert outside[0]["district"] == "Войковский"
    assert outside[0]["sourceDistrict"] == "Вне границ САО"

    assert sum(1 for p in points if p["balanceMismatch"]) == 6
    assert sum(1 for p in points if p["geomCheck"] != "ОК") == 4
