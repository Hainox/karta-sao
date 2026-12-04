-- Общие типы МАФ для детских и спортивных площадок.
-- Повторный запуск сохраняет действующие коды и пользовательские данные.
INSERT INTO dpsp_maf_types (code, label, kind, sort) VALUES
  ('waste_bins', 'Урна', NULL, 810),
  ('benches', 'Лавочка', NULL, 820)
ON CONFLICT (code) DO NOTHING;
