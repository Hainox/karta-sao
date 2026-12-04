-- Лимит активных фото равен количеству МАФ. Снимки и токены не изменяются.
BEGIN;
-- Имя индекса сохранено намеренно: migrate.js повторно запускает 033,
-- где CREATE UNIQUE INDEX IF NOT EXISTS должен пропустить этот индекс.
DROP INDEX IF EXISTS dpsp_maf_one_active_photo_idx;
CREATE INDEX dpsp_maf_one_active_photo_idx ON dpsp_maf_photos(item_id) WHERE status='active';
CREATE OR REPLACE FUNCTION dpsp_maf_photo_capacity() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE capacity integer; used integer;
BEGIN
 IF TG_TABLE_NAME='dpsp_maf_items' THEN
  SELECT count(*) INTO used FROM dpsp_maf_photos WHERE item_id=NEW.id AND status='active';
  IF used>NEW.quantity THEN
   RAISE EXCEPTION 'Количество МАФ меньше числа загруженных фото. Сначала уберите лишние снимки.'
    USING ERRCODE='23514',CONSTRAINT='dpsp_maf_photo_capacity';
  END IF;
 ELSE
  IF NEW.status<>'active' THEN RETURN NEW; END IF;
  SELECT quantity INTO capacity FROM dpsp_maf_items WHERE id=NEW.item_id FOR UPDATE;
  SELECT count(*) INTO used FROM dpsp_maf_photos WHERE item_id=NEW.item_id AND status='active' AND id<>NEW.id;
  IF used>=capacity THEN
   RAISE EXCEPTION 'Лимит фото достигнут. Увеличьте количество МАФ или уберите лишний снимок.'
    USING ERRCODE='23514',CONSTRAINT='dpsp_maf_photo_capacity';
  END IF;
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS dpsp_maf_quantity_capacity ON dpsp_maf_items;
CREATE TRIGGER dpsp_maf_quantity_capacity BEFORE UPDATE OF quantity ON dpsp_maf_items
 FOR EACH ROW EXECUTE FUNCTION dpsp_maf_photo_capacity();
DROP TRIGGER IF EXISTS dpsp_maf_photo_capacity ON dpsp_maf_photos;
CREATE TRIGGER dpsp_maf_photo_capacity BEFORE INSERT OR UPDATE ON dpsp_maf_photos
 FOR EACH ROW EXECUTE FUNCTION dpsp_maf_photo_capacity();
COMMIT;
