"""Проверка слоя «Оцифровка Тротуаров ОДХ (Плитка)» на всех 16 картах районов САО."""
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parent.parent
ALL_16_DISTRICTS = {
    "аэропорт",
    "беговой",
    "бескудниковский",
    "войковский",
    "восточное дегунино",
    "головинский",
    "дмитровский",
    "западное дегунино",
    "коптево",
    "левобережный",
    "молжаниновский",
    "савеловский",
    "сокол",
    "тимирязевский",
    "ховрино",
    "хорошевский",
}
ALL_16_SLUGS = [
    "aeroport",
    "begovoy",
    "beskudnikovskiy",
    "dmitrovskiy",
    "golovinskiy",
    "horoshevskiy",
    "hovrino",
    "koptevo",
    "levoberezhnyy",
    "molzhaninovskiy",
    "savelovskiy",
    "sokol",
    "timiryazevskiy",
    "vostochnoe-degunino",
    "voykovskiy",
    "zapadnoe-degunino",
]
EXPECTED_VIOLATIONS = [
    "Наличие локальных подтоплений",
    "Просадки",
    "Клавишность",
    "Вспучивание покрытия",
    "Применение крупногабаритной и большегрузной техники на плиточном покрытии (самосвалы, фронтальные погрузчики)",
    "Плиточное покрытие зачищено полностью от снега и льда",
    "Невыполнение уборки валов, снежных масс, образованных на пешеходных переходах в ходе зачистки",
    "Наличие незаполненных межплиточных швов",
]


def test_plitka_district_layer_assets_cover_all_16_districts_and_match_backend():
    js = (ROOT / "districts" / "plitka-digitization-layer.js").read_text(encoding="utf-8")
    css = (ROOT / "districts" / "plitka-digitization-layer.css").read_text(encoding="utf-8")
    bridge = (ROOT / "photo-service" / "src" / "tpu-points" / "plitka-bridge.js").read_text(encoding="utf-8")

    assert "Оцифровка Тротуаров ОДХ (Плитка)" in js
    assert "Есть плитка" in js and "Нет плитки" in js
    assert "+ Зафиксировать нарушение" in js
    assert "review.html#plitka" in js
    assert "https://obhod-sao.ru/api/plitka/review/" not in js
    assert "#plitkaDigitizationLayer" in css

    for kind in EXPECTED_VIOLATIONS:
        assert kind in js, f"Отсутствует вид нарушения: {kind}"

    # Список всех 16 районов САО в JS совпадает с backend-мостом фотослужбы.
    js_block = re.search(r"SAO_DISTRICTS\s*=\s*new Set\(\[(.*?)\]\)", js, re.S)
    assert js_block, "SAO_DISTRICTS не найден в plitka-digitization-layer.js"
    js_districts = {m.lower().replace("ё", "е") for m in re.findall(r"'([^']+)'", js_block.group(1))}
    assert js_districts == ALL_16_DISTRICTS

    bridge_block = re.search(r"PLITKA_DISTRICT_MAP_DISTRICTS\s*=\s*Object\.freeze\(\[(.*?)\]\)", bridge, re.S)
    assert bridge_block, "PLITKA_DISTRICT_MAP_DISTRICTS не найден в plitka-bridge.js"
    bridge_districts = {m.lower().replace("ё", "е") for m in re.findall(r"'([^']+)'", bridge_block.group(1))}
    assert bridge_districts == ALL_16_DISTRICTS


def test_all_16_district_pages_template_hub_and_review_cabinet_wire_plitka_layer():
    template = (ROOT / "work" / "district_page_template.html").read_text(encoding="utf-8")
    assert "plitka-digitization-layer.css?v=20261223-all16" in template
    assert "plitka-digitization-layer.js?v=20261223-all16" in template

    for slug in ALL_16_SLUGS:
        page = (ROOT / "districts" / f"{slug}.html").read_text(encoding="utf-8")
        assert "plitka-digitization-layer.css?v=20261223-all16" in page, f"{slug}.html missing plitka CSS"
        assert "plitka-digitization-layer.js?v=20261223-all16" in page, f"{slug}.html missing plitka JS"

    sidewalk_js = (ROOT / "districts" / "sidewalk-shoot-layer.js").read_text(encoding="utf-8")
    assert "initPlitkaDigitizationLayer" in sidewalk_js
    assert "plitkaLayer?.setVisible(on)" in sidewalk_js

    review_html = (ROOT / "districts" / "review.html").read_text(encoding="utf-8")
    assert 'data-mode="plitka"' in review_html
    assert "plitka-review-tab.js?v=20261225-pptx" in review_html
    assert "plitka-review-tab.css?v=20261223" in review_html
    assert (ROOT / "districts" / "plitka-review-tab.js").is_file()
    assert (ROOT / "districts" / "plitka-review-tab.css").is_file()
    review_tab_js = (ROOT / "districts" / "plitka-review-tab.js").read_text(encoding="utf-8")
    assert "/review/report.xlsx" in review_tab_js
    assert "Excel: свод по фото" in review_tab_js
    assert "/review/issues.pptx" in review_tab_js
    assert "Презентация нарушений (.pptx)" in review_tab_js
    assert "nextPointAfter" in review_tab_js
    assert "Пропустить →" in review_tab_js
    assert 'class="mode" href="https://obhod-sao.ru/api/plitka/review/"' not in review_html

    hub_html = (ROOT / "hub" / "index.html").read_text(encoding="utf-8")
    assert "1 105 точек · 16 районов" in hub_html
    assert "отдельный контур" in hub_html
    assert "подстраховка" not in hub_html
    assert "650 точек" not in hub_html
    assert "8 карт районов + 8 отдельная карта" not in hub_html
