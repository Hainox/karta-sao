# Оцифровка ИДН и дорожных знаков 1.17 (слой префектуры)

Закрытый слой оцифровки на всех 16 районных картах САО (`districts/`) и отдельная вкладка **«ИДН и знаки 1.17»** в кабинете приёмки (`districts/review.html#idn-signs`). Доступ — **только** для учётных записей `prefecture_admin`:

- Районные учётки (`district_editor`, `dpsp_district_editor`, `АвД САО`) и гости не видят переключатель на карте и получают `401` / `403` от всех маршрутов `/object-photo-points/idn-signs/*`.
- Каталог `photo-service/assets/idn-signs-points.json` добавлен в `.gitignore` и **не публикуется** в GitHub Pages (`districts/layers/`).

## Источник и состав данных

Выгрузка АСУ ОДС от 23 декабря 2026 года (`IDN_Znaki_SAO_2026-12-23`):

- `geojson/idn_polygons_wgs84.geojson` — **691** полигон ИДН (материал: пластик, резина, металл, асфальт/АБП, не указан).
- `geojson/znaki_1_17_points_wgs84.geojson` — **757** точек дорожных знаков 1.17 «Искусственная неровность» (обычный, на жёлтом фоне, ТПУ).
- Всего **1 448** объектов (1 объект = 1 фотослот без азимута, формат по образцу «Оцифровки Лестниц»).
- По балансодержателям: ГБУ Жилищник (16 районов) — 499 знаков и 507 ИДН; АвД САО — 258 знаков и 184 ИДН.
- Сверка парности ≤ 100 м: 419 ИДН со знаком, 272 ИДН без знака; 641 знак с ИДН, 116 знаков без ИДН.

### Особые случаи

- **ИДН `982648551`** (Проезд от Ленинградского ш. до д. 23Б, Жилищник Войковский) лежит в 43,4 м за береговой вырезкой САО: отображается на карте района `Войковский` (`nearest_district`) с пометкой `outsideBoundary: true` и исходным `sourceDistrict: "Вне границ САО"`.
- **6 пограничных расхождений** между полигоном границы района и балансодержателем ГБУ «Жилищник» сохраняют географический район на карте и помечаются `balanceMismatch: true` в карточке, фильтре и очереди приёмки.
- **3 технических примечания геометрии** (`geomCheck`): `1111083926` (исправлено самопересечение), `925002255` и `953491167` (расхождение площади с Excel на 0,68 и 0,88 м²).

## Сборка закрытого каталога

```bash
python projects/idn-signs-digitization/work/build_catalog.py \
  --source "C:\Users\root\Downloads\IDN_Znaki_SAO_2026-12-23" \
  --output photo-service/assets/idn-signs-points.json
```

Скрипт проверяет замкнутость колец полигонов, конечность координат WGS84, уникальность `feature_uid`, безопасный префикс ссылок `https://reestr-ogh.mos.ru/` и привязку всех объектов к 16 каноническим районам САО.

## Хранение и маршруты

- Миграция: `photo-service/migrations/042_idn_signs_digitization.sql` (`idn_sign_slot_photos`, `idn_sign_photo_previews`, с поддержкой `archived_at` / `archived_by` / `archive_reason`).
- Маршруты: `photo-service/src/tpu-points/idn-signs-layer.js`, смонтированы в `/object-photo-points/idn-signs`. Путь к каталогу настраивается через `IDN_SIGNS_CATALOG_PATH` (по умолчанию `photo-service/assets/idn-signs-points.json`).
- Каждый запрос защищён `authenticate` + `prefecture_admin` и возвращает `Cache-Control: private, no-store` (кроме неизменяемых фото/превью по UUID с `private, max-age=86400, immutable`).
- Доступны свод Excel с разбивкой «ИДН / Знак 1.17» (`/district/report.xlsx`), выгрузка принятых фото Excel с фильтром `?kind=idn|sign_1_17` (`/district/accepted.xlsx`) и фоновый ZIP-архив (`/district/photos.zip/prepare`).
- Интеграционный тест против реального PostgreSQL: `IDN_SIGNS_TEST_DATABASE_URL=postgres://... node scripts/test-idn-signs-postgres.mjs`.

## Внедрение и откат

1. Проверить резервную копию БД по `deploy/SAO_PHOTO_PRODUCTION_RUNBOOK.md`.
2. Перенести сгенерированный `photo-service/assets/idn-signs-points.json` на сервер фотослужбы (вне git).
3. Пересобрать фотослужбу и выполнить миграции (`node scripts/migrate.js`), проверить `GET /object-photo-points/idn-signs?district=Аэропорт` (`401` без токена, `403` под районом, `200` под префектурой).
4. После подтверждения API вылить страницы `districts/`. Для отката вернуть предыдущую версию страниц и образа фотослужбы; таблицы `idn_sign_slot_photos` и `idn_sign_photo_previews` не затрагивают существующие данные и сохраняются для безопасного повторного запуска.
