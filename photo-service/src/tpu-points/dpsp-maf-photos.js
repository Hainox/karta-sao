// Одна строка на запись МАФ даже при нескольких снимках. Старые потребители
// сохраняют photo_id/photo_token первого снимка; кабинеты получают всю галерею.
export const mafPhotoColumns=`gallery.photos, jsonb_array_length(gallery.photos) AS photo_count,
 gallery.photos->0->>'id' AS photo_id, gallery.photos->0->>'photo_token' AS photo_token`;
export const mafPhotoJoin=`LEFT JOIN LATERAL (
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',f.id,'photo_filename',f.photo_filename,
  'uploaded_at',f.uploaded_at,'photo_token',(SELECT tk.token FROM dpsp_maf_photo_tokens tk
  WHERE tk.photo_id=f.id AND tk.revoked_at IS NULL ORDER BY tk.created_at DESC LIMIT 1))
  ORDER BY f.uploaded_at,f.id),'[]'::jsonb) AS photos
 FROM dpsp_maf_photos f WHERE f.item_id=m.id AND f.status='active'
) gallery ON true`;
