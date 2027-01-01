'use strict'

// SQLite's default TRIM is just ASCII space. Match JS trim without case or
// inner-space folding; source identity must not accidentally merge names.
const spaces='CHAR(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)'
const knownName=expression=>{
  const text=`TRIM(${expression},${spaces})`
  return `CASE WHEN LENGTH(${text}) BETWEEN 1 AND 200 AND LOWER(${text}) NOT IN ('unknown','n/a','none','-') AND INSTR(${text},CHAR(0))=0 AND ${text} NOT GLOB ('*['||CHAR(1)||'-'||CHAR(31)||CHAR(127)||']*') THEN ${text} END`
}

// Call only with trusted query column expressions, never renderer text. The
// canonical catalog tile's key identifies provider evidence, not its display
// source flag (Atlas cards often advertise F95/LC/Steam). Publisher fallbacks
// are deliberately omitted from the developer identity expression.
function catalogCreatorProjection(keyExpression,rawDisplayExpression,joinNames='creator') {
  const source=`SUBSTR(${keyExpression},1,INSTR(${keyExpression},':')-1)`
  const item=`CAST(SUBSTR(${keyExpression},INSTR(${keyExpression},':')+1) AS INTEGER)`
  const name=`CASE ${source}
    WHEN 'atlas' THEN (SELECT COALESCE(${knownName('a.creator')},${knownName('a.developer')}) FROM atlas_data a WHERE a.atlas_id=${item})
    WHEN 'steam' THEN (SELECT ${knownName('s.developer')} FROM steam_data s WHERE s.steam_id=${item})
    WHEN 'gog' THEN (SELECT ${knownName('g.developer')} FROM gog_data g WHERE g.gog_id=${item})
    WHEN 'local' THEN (SELECT ${knownName('g.creator')} FROM games g WHERE g.record_id=${item})
  END`
  const alias=joinNames+'_alias',person=joinNames+'_person'
  // Exact primary-key lookup plus precedence for one title exception over a
  // confirmed source-name alias. No fan-out: COUNT and page remain identical.
  const joins=`LEFT JOIN creator_aliases ${alias} ON ${alias}.rowid=(SELECT ca.rowid FROM creator_aliases ca
    WHERE ca.source=${source} AND ca.role='developer' AND ca.raw_name=(${name}) AND ca.subject_key IN ('',${keyExpression})
    ORDER BY ca.subject_key DESC LIMIT 1)
    LEFT JOIN creator_identities ${person} ON ${person}.id=${alias}.creator_id AND ${person}.merged_into IS NULL AND ${person}.role='developer'`
  const identity=`CASE WHEN ${person}.id IS NOT NULL THEN 'creator-id:'||${person}.id WHEN (${name}) IS NOT NULL THEN 'creator-source:'||json_array(${source},'developer',(${name}),'') END`
  return {joins,identity,creatorId:`${person}.id`,display:`COALESCE(${person}.display_name,(${name}),${rawDisplayExpression})`,rawName:`(${name})`,source}
}
// Search both the chosen leader and exact observed aliases, without touching
// the raw displayed/source fields. Caller binds the escaped LIKE twice.
function creatorSearchPredicate(projection) {
  return `(LOWER(COALESCE(${projection.display},'')) LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM creator_aliases cs WHERE cs.creator_id=${projection.creatorId} AND LOWER(cs.raw_name) LIKE ? ESCAPE '\\'))`
}
module.exports={catalogCreatorProjection,creatorSearchPredicate,knownName}
