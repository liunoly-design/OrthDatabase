\set ON_ERROR_STOP on
SELECT current_database() LIKE 'orth37_capacity%' AS isolated \gset
\if :isolated
\else
\echo Refusing to seed a database outside orth37_capacity*
\quit 3
\endif

BEGIN;
CREATE TEMP TABLE load_price AS
SELECT n, 'aj_' || md5('orth37/capacity/' || n) AS id,
  (100 + (n * 97 % 3300000) / 100.0)::numeric(12,2) AS amount,
  (ARRAY['合金-聚乙烯类髋关节产品系统','膝关节产品系统','脊柱椎间融合器','髋关节假体-股骨柄',
         '钛合金人工髋关节','缝合锚钉','人工半髋关节','半月板修复系统'])[1 + (n % 8)] AS product,
  CASE WHEN n % 31 = 0 THEN '扩容天津正天样例' ELSE '扩容样例企业 ' || (n % 240) END AS company,
  (ARRAY['湖南省','湖北省','福建省','广东省','浙江省','四川省','北京市','山东省','上海市',
    '安徽省','辽宁省','云南省','河南省','河北省','江苏省','江西省','山西省','广西壮族自治区'])[1 + ((n / 11) % 18)] AS region,
  DATE '2022-01-01' + (n % 1600) AS effective,
  '扩容组 ' || (n % 5) AS grouping,
  jsonb_build_object('publisher','隔离容量样例','notice_title','扩容样例','notice_url','https://example.test/orth37/' || (n % 125),
    'attachment_url','https://example.test/orth37/' || (n % 125) || '/prices.xlsx','sheet_name','扩容样例','row_number',n,
    'sha256',repeat('a',64), 'procurement_scope',
    jsonb_build_object('round_id',(ARRAY['GH-HD2021-1','GH-HD2022-1','GH-HD2023-1','GH-HD2024-1'])[1 + ((n / 7) % 4)])) AS source
FROM generate_series(1, :price_count) n;
INSERT INTO orth_governance.import_candidate
  (price_id,amount,product_system,applicant,region,effective_from,service_fee_basis,source,original_rows,reviewed_at,reviewed_by)
SELECT id,amount,product,company,region,effective,'隔离容量样例',source,
  jsonb_build_array(
    jsonb_build_object('cells',jsonb_build_array('国家组织人工关节集中带量采购协议期满接续中选结果')),
    jsonb_build_object('cells',jsonb_build_array(NULL,NULL,'竞价单元')), '{}'::jsonb,
    jsonb_build_object('number',n,'cells',jsonb_build_array(product,company,grouping,amount))), now(),'orth37_capacity'
FROM load_price;

INSERT INTO orth_catalog.price_record
  (price_id,origin_candidate_id,amount,product_system,applicant,region,effective_from,service_fee_basis,
   source,published_by,published_group,supersedes_price_id)
SELECT id,id,amount,product,company,region,effective,'隔离容量样例',source,'orth37_capacity',grouping,
  CASE WHEN n % 1000 = 2 THEN 'aj_' || md5('orth37/capacity/' || (n - 1)) END
FROM load_price ORDER BY n;

INSERT INTO orth_catalog.publication_revision
  (price_id,record_version,candidate_id,operation,source,price,published_at,published_by)
SELECT p.price_id,1,p.price_id,CASE WHEN r.supersedes_price_id IS NOT NULL THEN 'official_correction' ELSE 'initial' END,
       p.source,to_jsonb(p)-'published_at',r.published_at,'orth37_capacity'
FROM orth_catalog.price_v1 p JOIN orth_catalog.price_record r USING (price_id);

INSERT INTO orth_governance.catalog_replay(replay_id,parser_version,evidence_version,scope,supply_source,award_source)
VALUES (repeat('a',64),'capacity-fixture',repeat('c',64),'{}',jsonb_build_object('sha256', repeat('a',64)),'{}');
INSERT INTO orth_governance.catalog_review(review_id,replay_id,items,submitted_by,reviewed_at,reviewed_by,published_at,published_by)
VALUES (repeat('b',64),repeat('a',64),'[{}]','orth37_capacity',now(),'orth37_capacity',now(),'orth37_capacity');
INSERT INTO orth_catalog.catalog_fact(kind,namespace,value,snapshot,review_id)
SELECT 'product_spec','capacity-fixture','spec-' || n,
  jsonb_build_object('key',jsonb_build_object('namespace','capacity-fixture','value','spec-' || n),
    'name','髋关节扩容样例','model','ORTH-容量','specification',(100+n%81) || ' mm','category','髋关节',
    'applicant','扩容样例 ' || (n%251),'status',jsonb_build_object('kind','unknown'),
    'scope',jsonb_build_object('round_id','GH-HD2024-1','source_region','湖北省','source_version','fixture'),
    'identifiers',jsonb_build_array(jsonb_build_object('scheme','udi_di','value',lpad(n::text,14,'0')))),
  repeat('b',64)
FROM generate_series(1, 5000) n;

INSERT INTO orth_governance.dossier_submission
  (id,object_kind,namespace,value,target_revision,kind,slot,business,evidence,status,submitted_by,reviewed_by,reviewed_at)
SELECT md5('orth37/hospital/' || n)::uuid,'product_spec','capacity-fixture','spec-'||n,md5(jsonb_build_array(repeat('b',64),NULL::bigint)::text),
  'hospital','hospital-'||n,
  jsonb_build_object('name','隔离样例医院 '||(n%120),'event','purchase','date','2024-11-01',
    'amount_kind','unit','amount','1200.00','unit','元/件'),
  jsonb_build_object('url','https://example.test/hospital','reference','扩容证据','scope','对应品规',
    'hospital','隔离样例医院 '||(n%120),'record_reference','原记录 '||n,'object_key','product_spec/capacity-fixture/spec-'||n),
  'published','orth37_capacity','orth37_capacity',now()
FROM generate_series(1,1000) n;
INSERT INTO orth_governance.udi_batch (id,kind,version,original_url,file_name,sha256,mapping,operator_name,total,failed)
VALUES ('00000000-0000-0000-0000-000000000037','detail','1','https://example.test/orth37/udi',
  'capacity-udi.json',repeat('c',64),'capacity-fixture','orth37_capacity',5000,0);

INSERT INTO orth_governance.udi_record (batch_id,ordinal,location,raw,business,issues,version_order,correction_order)
SELECT '00000000-0000-0000-0000-000000000037', n, '隔离扩容原记录 ' || n, '{}',
  jsonb_build_object('di',lpad(n::text,14,'0'),'issuer','GS1','version','1','product_name','隔离扩容产品 '||n,
    'registrant','扩容样例器械注册人','registrations','[]'::jsonb,'packages','[]'::jsonb,
    'model_specification','扩容规格 '||(n%81),'source',jsonb_build_object('url','https://example.test/orth37/udi',
    'title','隔离容量样例','location','')), '[]',1,0
FROM generate_series(1,5000) n;

INSERT INTO orth_catalog.udi_publication (system_id,version_order,correction_order,business,batch_id,ordinal)
SELECT 'udi_'||md5(jsonb_build_array('nmpa','GS1',business->>'di')::text),1,0,business,batch_id,ordinal
FROM orth_governance.udi_record WHERE batch_id='00000000-0000-0000-0000-000000000037';
COMMIT;
ANALYZE;
SELECT count(*) AS prices,count(DISTINCT region) AS regions,count(DISTINCT product_system) AS products,
  count(DISTINCT source#>>'{procurement_scope,round_id}') AS rounds,count(DISTINCT applicant) AS companies,
  count(*) FILTER (WHERE supersedes_price_id IS NOT NULL) AS corrections FROM orth_catalog.price_record;
SELECT count(*) AS price_evidence FROM orth_catalog.publication_revision;
SELECT count(*) AS specs_with_identifiers FROM orth_catalog.catalog_fact WHERE namespace='capacity-fixture';
SELECT count(*) AS published_di FROM orth_catalog.udi_v1;
SELECT count(*) AS hospital_links,count(DISTINCT business->>'name') AS hospitals
FROM orth_catalog.dossier_v1 WHERE namespace='capacity-fixture';
