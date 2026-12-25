"""Проверки единого редизайна Городского атласа САО (Civic GIS):
общие стили/рантайм, вечерняя тёмная тема, пиктограммы слоёв, мобильная шторка.
"""
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

PAGES = [
    "hub/index.html",
    "index.html",
    "work/district_page_template.html",
    "districts/index.html",
    "districts/avd-sao/index.html",
    "districts/review.html",
    "districts/voykovskiy.html",
    "districts/aeroport.html",
    "odh-map/index.html",
    "odh-map/district-review.html",
    "flowerbeds/index.html",
    "object-maps/tpu-parking.html",
    "object-maps/tpu-review.html",
    "object-maps/index.html",
    "review-cabinet/index.html",
    "dp-sp-cabinet/index.html",
    "dp-sp-review/index.html",
]


def test_civic_gis_assets_declare_theme_motion_icons_and_sheet():
    css = (ROOT / "civic-gis.css").read_text(encoding="utf-8")
    js = (ROOT / "civic-gis.js").read_text(encoding="utf-8")

    for token in (
        'html[data-theme="dark"]',
        "--cg-accent: #0b7b74",
        "--cg-ease-out:",
        "prefers-reduced-motion",
        ".cg-theme-toggle",
        ".cg-layer-icon",
        ".cg-sheet-handle",
        ".cg-sheet-fab",
        "body.cg-kbd-nav",
    ):
        assert token in css, f"В civic-gis.css отсутствует {token}"

    for symbol in (
        "sao-atlas-theme",
        "window.SaoCivicTheme",
        "enhanceLayerIcons",
        "initMobileSheet",
        "LAYER_ICONS",
    ):
        assert symbol in js, f"В civic-gis.js отсутствует {symbol}"


def test_all_atlas_maps_and_cabinets_load_civic_gis():
    for rel in PAGES:
        markup = (ROOT / rel).read_text(encoding="utf-8")
        assert "civic-gis.css" in markup, f"{rel} не подключает civic-gis.css"
        assert "civic-gis.js" in markup, f"{rel} не подключает civic-gis.js"
