import { mafPhotoColumns, mafPhotoJoin } from './dpsp-maf-photos.js';
import crypto from 'node:crypto';
import express from 'express';
import { createDpspCaptureRouter, captureThumbnailHandler } from './dpsp-capture.js';
import { resizeJpeg } from '../image-resize.js';
import { safePhotoFilename, validatePhotoUpload } from './photo-markers.js';
import { DPSP_EDITOR, dpspDistrict, dpspDistrictClause, dpspPointChildClause, requireDpspAdmin } from './dpsp-access.js';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN=/^[0-9a-f]{32}$/;
const EXAMPLE_SITES=Object.freeze({
 dp:'e636cdbc-942d-569a-a24e-a72901bce1dd',
 sp:'a4700409-a480-5281-a571-dd5355f925ea',
});

// Слаги районных страниц districts/<slug>.html: по ним строятся ссылки
// «На карте» в кабинете и таблице. Дубли с «ё» — на случай старых написаний.
export const DISTRICT_SLUGS=Object.freeze({
 'Аэропорт':'aeroport','Беговой':'begovoy','Бескудниковский':'beskudnikovskiy','Войковский':'voykovskiy',
 'Восточное Дегунино':'vostochnoe-degunino','Головинский':'golovinskiy','Дмитровский':'dmitrovskiy',
 'Западное Дегунино':'zapadnoe-degunino','Коптево':'koptevo','Левобережный':'levoberezhnyy',
 'Молжаниновский':'molzhaninovskiy','Савеловский':'savelovskiy','Савёловский':'savelovskiy',
 'Сокол':'sokol','Тимирязевский':'timiryazevskiy','Хорошевский':'horoshevskiy','Хорошёвский':'horoshevskiy',
 'Ховрино':'hovrino'
});
export const DPSP_CONDITIONS=Object.freeze({ok:'Исправно',repair:'Требует ремонта',broken:'Неисправно'});
export const DPSP_KINDS=Object.freeze({dp:'ДП',sp:'СП'});

// Родители — активные точки площадок из фотофиксации ДП/СП; район и вид уже
// назначены при импорте, поэтому кабинет не спрашивает их у оператора.
const siteBase=`SELECT p.id AS point_id,p.source_id,p.district,p.kind,p.address,p.latitude,p.longitude,
 (SELECT count(*) FROM dpsp_maf_items m WHERE m.point_id=p.id AND m.retired_at IS NULL)::int AS maf_count,
 (SELECT max(m.updated_at) FROM dpsp_maf_items m WHERE m.point_id=p.id AND m.retired_at IS NULL) AS last_maf_at,
 c.checked_at,c.comment AS checked_comment,
 COALESCE((SELECT f.status FROM playground_photo_slot_photos f WHERE f.point_id=p.id AND f.status IN ('pending','accepted') ORDER BY f.uploaded_at DESC LIMIT 1),
 (SELECT 'rework' FROM playground_photo_slot_photos f WHERE f.point_id=p.id AND f.status='rejected' ORDER BY f.reviewed_at DESC NULLS LAST LIMIT 1),'empty') AS photo_state,
 (SELECT t.token FROM photo_public_tokens t JOIN playground_photo_slot_photos f ON f.id=t.photo_id
  WHERE f.point_id=p.id AND t.revoked_at IS NULL ORDER BY t.created_at DESC LIMIT 1) AS photo_token
 FROM playground_photo_points p LEFT JOIN dpsp_site_checks c ON c.point_id=p.id
 WHERE p.retired_at IS NULL`;

const summaryQuery=`SELECT p.district,count(*)::int AS sites,count(c.point_id)::int AS checked,
 COALESCE(sum((SELECT count(*) FROM dpsp_maf_items m WHERE m.point_id=p.id AND m.retired_at IS NULL)),0)::int AS maf,
 COALESCE(sum((SELECT count(*) FROM dpsp_maf_photos ph JOIN dpsp_maf_items m ON m.id=ph.item_id
  WHERE m.point_id=p.id AND m.retired_at IS NULL AND ph.status='active')),0)::int AS photos
 FROM playground_photo_points p LEFT JOIN dpsp_site_checks c ON c.point_id=p.id
 WHERE p.retired_at IS NULL GROUP BY p.district ORDER BY p.district`;

const itemsQuery=`SELECT m.id,m.type_code,t.label AS type_label,m.quantity,m.condition,m.comment,m.created_at,m.updated_at,
 ${mafPhotoColumns}
 FROM dpsp_maf_items m JOIN dpsp_maf_types t ON t.code=m.type_code
 ${mafPhotoJoin}
 WHERE m.point_id=$1 AND m.retired_at IS NULL ORDER BY t.sort,m.created_at,m.id`;

const mafSheetQuery=`SELECT m.id,m.point_id,p.source_id,p.district,p.kind,p.address,m.type_code,t.label AS type_label,
 m.quantity,m.condition,m.comment,m.created_at,m.updated_at,
 ${mafPhotoColumns}
 FROM dpsp_maf_items m JOIN dpsp_maf_types t ON t.code=m.type_code
 JOIN playground_photo_points p ON p.id=m.point_id
 ${mafPhotoJoin}
 WHERE m.retired_at IS NULL ORDER BY p.district,p.kind,p.source_row,m.created_at,m.id`;

// Фильтры списка площадок: вычисляемые колонки (maf_count, checked_at) живут
// во внешнем SELECT, поэтому запрос всегда оборачивается в подзапрос.
function sitesWhere(query){
 const where=[],params=[];
 if(query.district){params.push(query.district);where.push(`s.district=$${params.length}`)}
 if(query.kind&&['dp','sp'].includes(query.kind)){params.push(query.kind);where.push(`s.kind=$${params.length}`)}
 if(query.q){params.push(`%${query.q}%`);where.push(`(s.address ILIKE $${params.length} OR s.source_id ILIKE $${params.length})`)}
 if(query.status==='checked')where.push('s.checked_at IS NOT NULL');
 if(query.status==='unchecked')where.push('s.checked_at IS NULL');
 if(query.status==='maf')where.push('s.maf_count>0');
 if(query.status==='no_maf')where.push('s.maf_count=0');
 return {where,params};
}

const addSlug=row=>({...row,district_slug:DISTRICT_SLUGS[row.district]||null});

// Справочник отдаётся и отдельно (кабинет), и внутри sheet.json (таблица),
// чтобы скрипт таблицы не зашивал типы МАФ в код.
async function dictionaries(pool){
 const {rows:types}=await pool.query('SELECT code,label,kind,sort FROM dpsp_maf_types ORDER BY kind NULLS LAST,sort,label');
 const seen=new Map();
 for(const [name,slug] of Object.entries(DISTRICT_SLUGS)){
  if(!seen.has(slug)||!name.includes('ё'))seen.set(slug,{name,slug});
 }
 return {types,conditions:Object.entries(DPSP_CONDITIONS).map(([code,label])=>({code,label})),
  kinds:Object.entries(DPSP_KINDS).map(([code,label])=>({code,label})),
  districts:[...seen.values()].sort((a,b)=>a.name.localeCompare(b.name,'ru'))};
}

// Поля МАФ: тип — существующий код справочника, количество 1–999,
// состояние из трёх значений, комментарий до 2 000 символов.
function parseMafInput(body,{partial=false}={}){
 const out={};
 if(!partial||body.type_code!==undefined){
  const type=String(body.type_code||'').trim();
  if(!type||type.length>60)return {error:'Укажите тип МАФ.'};
  out.type_code=type;
 }
 if(!partial||body.quantity!==undefined){
  const quantity=body.quantity===undefined||body.quantity===''?1:Number(body.quantity);
  if(!Number.isInteger(quantity)||quantity<1||quantity>999)return {error:'Количество — целое число от 1 до 999.'};
  out.quantity=quantity;
 }
 if(!partial||body.condition!==undefined){
  const condition=body.condition===undefined||body.condition===''?'ok':String(body.condition);
  if(!DPSP_CONDITIONS[condition])return {error:'Неизвестное состояние.'};
  out.condition=condition;
 }
 if(!partial||body.comment!==undefined){
  const comment=String(body.comment||'').trim();
  if(comment.length>2000)return {error:'Комментарий длиннее 2 000 символов.'};
  out.comment=comment;
 }
 return out;
}

export function createDpspMafRouter({pool,authenticate}) {
 const router=express.Router();
 router.get('/capture-thumb/:token',captureThumbnailHandler(pool));
 // Превью по токену — единственный маршрут без сессии: Google Sheets =IMAGE()
 // не умеет заголовок Authorization. Токен неугадываемый и отзывается.
 router.get('/photo-thumb/:token',async(req,res,next)=>{try{
  const token=String(req.params.token||'').replace(/\.jpg$/i,'');
  if(!TOKEN.test(token))return res.status(404).json({error:'Фото не найдено.'});
  const {rows}=await pool.query(`SELECT t.photo_id,f.photo_bytes FROM dpsp_maf_photo_tokens t
   JOIN dpsp_maf_photos f ON f.id=t.photo_id WHERE t.token=$1 AND t.revoked_at IS NULL`,[token]);
  if(!rows[0])return res.status(404).json({error:'Фото не найдено.'});
  const cached=await pool.query('SELECT photo_bytes,photo_mime_type FROM dpsp_maf_thumbs WHERE photo_id=$1',[rows[0].photo_id]);
  let thumb=cached.rows[0];
  if(!thumb){
   const preview=await resizeJpeg(rows[0].photo_bytes,{max:320,quality:80});
   await pool.query(`INSERT INTO dpsp_maf_thumbs (photo_id,photo_bytes,photo_mime_type,photo_size,width,height)
    VALUES ($1,$2,'image/jpeg',$3,$4,$5) ON CONFLICT (photo_id) DO NOTHING`,
    [rows[0].photo_id,preview.bytes,preview.bytes.length,preview.width,preview.height]);
   thumb={photo_bytes:preview.bytes,photo_mime_type:'image/jpeg'};
  }
  res.set('Cache-Control','public, max-age=86400, immutable').set('X-Robots-Tag','noindex')
   .type(thumb.photo_mime_type).send(thumb.photo_bytes);
 }catch(e){next(e)}});
 router.use(authenticate,(req,res,next)=>{
  if(req.user.role==='prefecture_admin'||(req.user.role===DPSP_EDITOR&&dpspDistrict(req.user.district)))return next();
  return res.status(403).json({error:'Нет доступа к кабинету оцифровки ДП/СП.'});
 });
 router.use(['/summary','/sheet.json','/sites/:id/check'],requireDpspAdmin);
 router.use('/workflow',createDpspCaptureRouter({pool}));
 router.param('id',(req,res,next,id)=>UUID.test(id)?next():res.status(400).json({error:'Неверный ID.'}));
 const audit=(client,userId,action,objectKey,metadata)=>client.query(
  'INSERT INTO audit_log (actor_user_id,action,object_key,metadata) VALUES ($1,$2,$3,$4::jsonb)',
  [userId,action,objectKey,JSON.stringify(metadata)]);
 // Все изменения блокируют сначала площадку, затем запись МАФ, как submit.
 // Это сериализует загрузку/изменение количества и не даёт обойти приёмку.
 const fail=(status,message)=>Object.assign(new Error(message),{status});
 const transaction=async action=>{
  const c=await pool.connect();
  try{await c.query('BEGIN');const value=await action(c);await c.query('COMMIT');return value;}
  catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
 };
 const lockMaf=async(c,id,user)=>{
  const params=[id],scope=dpspPointChildClause(user,'m',params);
  const {rows:[found]}=await c.query(`SELECT m.point_id FROM dpsp_maf_items m WHERE m.id=$1 AND m.retired_at IS NULL${scope}`,params);
  if(!found)throw fail(404,'МАФ не найден.');
  const parentParams=[found.point_id],parentScope=dpspDistrictClause(user,'district',parentParams);
  if(!(await c.query(`SELECT id FROM playground_photo_points WHERE id=$1 AND retired_at IS NULL${parentScope} FOR UPDATE`,parentParams)).rowCount)
   throw fail(404,'Площадка не найдена.');
  const {rows:[w]}=await c.query('SELECT state FROM dpsp_capture_workflow WHERE point_id=$1',[found.point_id]);
  if(w&&w.state!=='rework')throw fail(409,'Объект уже передан на приёмку. Обновите список.');
  const {rows:[item]}=await c.query(`SELECT m.id,m.quantity FROM dpsp_maf_items m WHERE m.id=$1 AND m.retired_at IS NULL${scope} FOR UPDATE`,params);
  if(!item)throw fail(404,'МАФ не найден.');
  return item;
 };
 router.param('photoId',(req,res,next,id)=>UUID.test(id)?next():res.status(400).json({error:'Неверный ID фото.'}));
 router.get('/maf/:id/photos/:photoId',async(req,res,next)=>{try{
  const params=[req.params.id,req.params.photoId],scope=dpspPointChildClause(req.user,'m',params);
  const {rows:[photo]}=await pool.query(`SELECT f.photo_bytes,f.photo_mime_type FROM dpsp_maf_photos f
   JOIN dpsp_maf_items m ON m.id=f.item_id JOIN playground_photo_points p ON p.id=m.point_id
   WHERE m.id=$1 AND f.id=$2 AND m.retired_at IS NULL AND p.retired_at IS NULL AND f.status='active'${scope}`,params);
  if(!photo)throw fail(404,'Фото МАФ не найдено.');
  res.set('Cache-Control','private, no-store').type(photo.photo_mime_type).send(photo.photo_bytes);
 }catch(e){next(e)}});
 router.delete('/maf/:id/photos/:photoId',async(req,res,next)=>{try{
  await transaction(async c=>{
   await lockMaf(c,req.params.id,req.user);
   const removed=await c.query("UPDATE dpsp_maf_photos SET status='superseded' WHERE item_id=$1 AND id=$2 AND status='active'",[req.params.id,req.params.photoId]);
   if(!removed.rowCount)throw fail(404,'Фото МАФ не найдено.');
   await c.query('UPDATE dpsp_maf_photo_tokens SET revoked_at=now() WHERE photo_id=$1 AND revoked_at IS NULL',[req.params.photoId]);
   await audit(c,req.user.sub,'dpsp_maf_photo_removed',req.params.id,{photoId:req.params.photoId});
  });res.json({removed:true});
 }catch(e){next(e)}});
 router.get('/summary',async(req,res,next)=>{try{
  const {rows}=await pool.query(summaryQuery);
  const totals=rows.reduce((acc,row)=>({sites:acc.sites+row.sites,checked:acc.checked+row.checked,maf:acc.maf+row.maf,photos:acc.photos+row.photos}),
   {sites:0,checked:0,maf:0,photos:0});
  res.set('Cache-Control','no-store').json({generated_at:new Date().toISOString(),districts:rows,totals});
 }catch(e){next(e)}});
 router.get('/dictionaries',async(req,res,next)=>{try{
  const data=await dictionaries(pool);
  if(req.user.role===DPSP_EDITOR){
   const district=dpspDistrict(req.user.district);
   data.districts=data.districts.filter(row=>row.name===district);
  }
  res.set('Cache-Control','no-store').json(data);
 }catch(e){next(e)}});
 router.get('/examples/:kind',async(req,res,next)=>{try{
  if(!Object.hasOwn(EXAMPLE_SITES,req.params.kind))return res.sendStatus(404);
  const {rows:[photo]}=await pool.query(
   "SELECT photo_bytes FROM playground_photo_slot_photos WHERE point_id=$1 AND status='accepted' ORDER BY uploaded_at DESC LIMIT 1",
   [EXAMPLE_SITES[req.params.kind]]);
  if(!photo)return res.sendStatus(404);
  const preview=await resizeJpeg(photo.photo_bytes,{max:800});
  res.set('Cache-Control','private, max-age=3600').type('image/jpeg').send(preview.bytes);
 }catch(e){next(e)}});
 router.get('/sites',async(req,res,next)=>{try{
  const scoped=req.user.role===DPSP_EDITOR;
  const {where,params}=sitesWhere(scoped?{...req.query,district:null}:req.query);
  const scope=dpspDistrictClause(req.user,'s.district',params);
  const limit=Math.min(Math.max(Number(req.query.limit)||3000,1),5000);
  const offset=Math.max(Number(req.query.offset)||0,0);
  const sql=`SELECT * FROM (${siteBase}) s WHERE ${where.join(' AND ')||'true'}${scope}
   ORDER BY s.district,s.kind,s.address LIMIT ${limit} OFFSET ${offset}`;
  const {rows}=await pool.query(sql,params);
  res.set('Cache-Control','no-store').json({sites:rows.map(addSlug)});
 }catch(e){next(e)}});
 router.get('/sites/:id',async(req,res,next)=>{try{
  const params=[req.params.id];
  const scope=dpspDistrictClause(req.user,'p.district',params);
  const site=(await pool.query(`${siteBase} AND p.id=$1${scope}`,params)).rows[0];
  if(!site)return res.status(404).json({error:'Площадка не найдена.'});
  const {rows}=await pool.query(itemsQuery,[site.point_id]);
  res.set('Cache-Control','no-store').json({
   site:addSlug(site),
   items:rows.map(item=>({...item,condition_label:DPSP_CONDITIONS[item.condition]||item.condition})),
  });
 }catch(e){next(e)}});
 router.post('/sites/:id/maf',async(req,res,next)=>{try{
  const parsed=parseMafInput(req.body||{});
  if(parsed.error)return res.status(422).json({error:parsed.error});
  if(!(await pool.query('SELECT 1 FROM dpsp_maf_types WHERE code=$1',[parsed.type_code])).rows[0])
   return res.status(422).json({error:'Неизвестный тип МАФ.'});
  const id=crypto.randomUUID();
  const params=[id,req.params.id,parsed.type_code,parsed.quantity,parsed.condition,parsed.comment,req.user.sub];
  const scope=dpspDistrictClause(req.user,'district',params);
  const created=await pool.query(`INSERT INTO dpsp_maf_items (id,point_id,type_code,quantity,condition,comment,created_by)
   SELECT $1,id,$3,$4,$5,$6,$7 FROM playground_photo_points WHERE id=$2 AND retired_at IS NULL${scope} FOR UPDATE`,params);
  if(!created.rowCount)
   return res.status(404).json({error:'Площадка не найдена.'});
  await audit(pool,req.user.sub,'dpsp_maf_created',req.params.id,{mafId:id,type:parsed.type_code,quantity:parsed.quantity});
  res.status(201).json({id});
 }catch(e){next(e)}});
 router.patch('/maf/:id',async(req,res,next)=>{try{
  const parsed=parseMafInput(req.body||{},{partial:true});
  if(parsed.error)return res.status(422).json({error:parsed.error});
  const fields=Object.keys(parsed);
  if(!fields.length)return res.status(422).json({error:'Нет изменений.'});
  if(parsed.type_code&&!(await pool.query('SELECT 1 FROM dpsp_maf_types WHERE code=$1',[parsed.type_code])).rows[0])
   return res.status(422).json({error:'Неизвестный тип МАФ.'});
  await transaction(async c=>{
   await lockMaf(c,req.params.id,req.user);
   await c.query(`UPDATE dpsp_maf_items SET ${fields.map((field,i)=>`${field}=$${i+2}`).join(',')},updated_at=now() WHERE id=$1`,[req.params.id,...fields.map(f=>parsed[f])]);
   await audit(c,req.user.sub,'dpsp_maf_updated',req.params.id,{changes:fields});
  });res.json({id:req.params.id});
 }catch(e){next(e)}});
 router.delete('/maf/:id',async(req,res,next)=>{try{
  await transaction(async c=>{
   await lockMaf(c,req.params.id,req.user);
   await c.query('UPDATE dpsp_maf_items SET retired_at=now() WHERE id=$1',[req.params.id]);
   await c.query('UPDATE dpsp_maf_photo_tokens SET revoked_at=now() WHERE item_id=$1 AND revoked_at IS NULL',[req.params.id]);
   await audit(c,req.user.sub,'dpsp_maf_retired',req.params.id,{});
  });res.json({retired:true});
 }catch(e){next(e)}});
 // POST добавляет снимок. Старый PUT заменяет только одиночное фото;
 // многоснимочную галерею старый клиент не может незаметно стереть.
 const uploadPhoto=replace=>async(req,res,next)=>{
  const valid=validatePhotoUpload(req.body,req.get('content-type'));
  if(!valid.valid)return res.status(422).json({error:valid.error});
  const suppliedId=req.get('idempotency-key');
  if(suppliedId&&!UUID.test(suppliedId))return res.status(400).json({error:'Неверный ID фото.'});
  try{
   const result=await transaction(async c=>{
    const item=await lockMaf(c,req.params.id,req.user);
    const photoId=suppliedId||crypto.randomUUID();
    if(!replace&&suppliedId){
     const {rows:[previous]}=await c.query(`SELECT f.item_id,f.status,f.photo_bytes,f.photo_mime_type,t.token
      FROM dpsp_maf_photos f LEFT JOIN dpsp_maf_photo_tokens t ON t.photo_id=f.id AND t.revoked_at IS NULL WHERE f.id=$1`,[photoId]);
     if(previous){
      if(previous.item_id!==item.id||previous.status!=='active'||previous.photo_mime_type!==valid.mimeType||!previous.photo_bytes.equals(req.body))
       throw fail(409,'ID снимка уже использован. Обновите карточку.');
      return {photo_id:photoId,thumb_token:previous.token,repeated:true};
     }
    }
    const {rows:[{count}]}=await c.query("SELECT count(*)::int AS count FROM dpsp_maf_photos WHERE item_id=$1 AND status='active'",[item.id]);
    if(replace&&count>1)throw fail(409,'У МАФ несколько фото. Обновите кабинет и выберите конкретный снимок.');
    if(!replace&&count>=item.quantity)throw fail(422,'Лимит фото достигнут. Увеличьте количество МАФ или уберите лишний снимок.');
    if(replace){
     await c.query("UPDATE dpsp_maf_photos SET status='superseded' WHERE item_id=$1 AND status='active'",[item.id]);
     await c.query('UPDATE dpsp_maf_photo_tokens SET revoked_at=now() WHERE item_id=$1 AND revoked_at IS NULL',[item.id]);
    }
    await c.query(`INSERT INTO dpsp_maf_photos (id,item_id,status,photo_bytes,photo_mime_type,photo_filename,photo_size,uploaded_by)
     VALUES ($1,$2,'active',$3,$4,$5,$6,$7)`,
     [photoId,item.id,req.body,valid.mimeType,safePhotoFilename(req.get('x-photo-filename')),req.body.length,req.user.sub]);
    const token=crypto.randomBytes(16).toString('hex');
    await c.query('INSERT INTO dpsp_maf_photo_tokens (token,photo_id,item_id) VALUES ($1,$2,$3)',[token,photoId,item.id]);
    await audit(c,req.user.sub,'dpsp_maf_photo_uploaded',item.id,{photoId,itemId:item.id});
    return {photo_id:photoId,thumb_token:token};
   });res.status(result.repeated?200:201).json(result);
  }catch(e){next(e)}
 };
 const rawPhoto=express.raw({type:['image/jpeg','image/png','image/webp'],limit:'5mb'});
 router.post('/maf/:id/photos',rawPhoto,uploadPhoto(false));
 router.put('/maf/:id/photo',rawPhoto,uploadPhoto(true));
 // Отметка «оцифровано»: площадка без МАФ — тоже результат оцифровки.
 router.post('/sites/:id/check',async(req,res,next)=>{try{
  const checked=(req.body||{}).checked!==false;
  const comment=String((req.body||{}).comment||'').trim();
  if(comment.length>2000)return res.status(422).json({error:'Комментарий длиннее 2 000 символов.'});
  if(!(await pool.query('SELECT 1 FROM playground_photo_points WHERE id=$1 AND retired_at IS NULL',[req.params.id])).rows[0])
   return res.status(404).json({error:'Площадка не найдена.'});
  if(checked){
   await pool.query(`INSERT INTO dpsp_site_checks (point_id,checked_by,checked_at,comment) VALUES ($1,$2,now(),$3)
    ON CONFLICT (point_id) DO UPDATE SET checked_by=$2,checked_at=now(),comment=$3`,[req.params.id,req.user.sub,comment]);
   await audit(pool,req.user.sub,'dpsp_site_checked',req.params.id,{comment});
  }else{
   await pool.query('DELETE FROM dpsp_site_checks WHERE point_id=$1',[req.params.id]);
   await audit(pool,req.user.sub,'dpsp_site_unchecked',req.params.id,{});
  }
  res.json({checked});
 }catch(e){next(e)}});
 // Полный срез для Google-таблицы: площадки-родители, МАФ-дети и справочники.
 // Токены, а не готовые URL: базовый адрес знает скрипт таблицы.
 router.get('/sheet.json',async(req,res,next)=>{try{
  const sites=await pool.query(`${siteBase} ORDER BY p.district,p.kind,p.source_row`);
  const maf=await pool.query(mafSheetQuery);
  res.set('Cache-Control','no-store').json({
   generated_at:new Date().toISOString(),
   sites:sites.rows.map(addSlug),
   maf:maf.rows.map(addSlug),
   dictionaries:await dictionaries(pool),
  });
 }catch(e){next(e)}});
 router.use((err,_req,res,next)=>err.constraint==='dpsp_maf_photo_capacity'?res.status(422).json({error:err.message}):err.status?res.status(err.status).json({error:err.message}):err.code==='55000'?res.status(409).json({error:'Объект уже передан на приёмку. Обновите список.'}):next(err));
 return router;
}
