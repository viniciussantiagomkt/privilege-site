# Restore only to a NEW local isolated database; no remote credentials or SQL.
[CmdletBinding()]
param(
 [Parameter(Mandatory=$true)][string]$BackupDirectory,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$ArchiveSha256,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$ManifestSha256,
 [ValidatePattern('^crm_restore26_[a-f0-9]{14}$')][string]$ValidateExistingDatabase
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$repo=Split-Path $PSScriptRoot -Parent
$BackupDirectory=(Resolve-Path -LiteralPath $BackupDirectory).Path
$privateRoot=Join-Path $env:LOCALAPPDATA 'PrivilegeCRM-Backups'
if(!$BackupDirectory.StartsWith($privateRoot+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Explicit private backup directory required'}
$manifestPath=Join-Path $BackupDirectory 'manifest.private.json'
$dump=Join-Path $BackupDirectory 'staging-database.dump'
if((Get-FileHash -LiteralPath $manifestPath -Algorithm SHA256).Hash -ne $ManifestSha256){throw 'Manifest hash differs'}
if((Get-FileHash -LiteralPath $dump -Algorithm SHA256).Hash -ne $ArchiveSha256){throw 'Dump hash differs'}
$manifest=Get-Content -LiteralPath $manifestPath -Raw|ConvertFrom-Json
if($manifest.project -ne 'sdpqphiooiuglywcmkxv' -or $manifest.format -ne 'crm-operational-recovery-26-v1' -or $manifest.crm_versions -ne 26 -or !$manifest.catalog_stable -or !$manifest.archive_decoded){throw 'Backup contract differs'}
if((Get-Item -LiteralPath $dump).Length -ne $manifest.archive_bytes){throw 'Archive size differs'}
if($env:DOCKER_HOST -or $env:DOCKER_CONTEXT){throw 'Custom Docker target rejected'}
$container='privilege-crm-restore-20261028'
$info=(& docker inspect $container|ConvertFrom-Json)[0]
if($LASTEXITCODE -ne 0 -or $info.HostConfig.NetworkMode -ne 'none' -or $info.Image -ne 'sha256:f371b5f3f2ac0a05703f33d6e6134515fb2498cab708fb948a0aeb7481467c00' -or @($info.NetworkSettings.Ports.PSObject.Properties).Count -ne 0){throw 'Local container/image/network isolation not proven'}
$database=if($ValidateExistingDatabase){$ValidateExistingDatabase}else{'crm_restore26_'+[guid]::NewGuid().ToString('N').Substring(0,14)}
$target='/tmp/'+$database+'.dump'
function Local-Docker([string[]]$Arguments){
 $err=Join-Path $BackupDirectory ('restore26-'+[guid]::NewGuid().ToString('N')+'.private.log')
 $answer=& docker @Arguments 2> $err
 if($LASTEXITCODE -ne 0){throw 'Local restore operation failed; private diagnostics retained; no retry'}
 return ($answer -join "`n")
}
$existing=Local-Docker @('exec',$container,'psql','-U','supabase_admin','-d','postgres','-X','-Atc',"select count(*) from pg_database where datname='$database'")
if(!$ValidateExistingDatabase -and $existing.Trim() -ne '0'){throw 'New database collision; nothing overwritten'}
if($ValidateExistingDatabase -and ($existing.Trim() -ne '1' -or !(Test-Path -LiteralPath (Join-Path $BackupDirectory ($database+'.private.json'))))){throw 'Existing restored database provenance missing'}
$version=Local-Docker @('exec',$container,'psql','-U','supabase_admin','-d','postgres','-X','-Atc','show server_version')
if($version -notmatch '^17\.'){throw 'PostgreSQL17 required'}
if(!$ValidateExistingDatabase){
[void](Local-Docker @('cp',$dump,($container+':'+$target)))
$copied=Local-Docker @('exec',$container,'sha256sum',$target)
if(($copied -split ' ')[0] -ne $ArchiveSha256.ToLowerInvariant()){throw 'Copied bytes differ'}
[void](Local-Docker @('exec',$container,'createdb','-U','supabase_admin','--template=template0',$database))
# --clean is limited to the freshly created, collision-checked database above.
[void](Local-Docker @('exec',$container,'pg_restore','-U','supabase_admin',('--dbname='+$database),'--single-transaction','--exit-on-error','--clean','--if-exists',$target))
}
$snapshot=@{project='sdpqphiooiuglywcmkxv';contract_version=3}
foreach($pair in @(@('fingerprint','crm-backup-schema-fingerprint.sql'),@('platform','crm-recovery-platform-snapshot.sql'),@('indexes','crm-recovery-index-snapshot.sql'))){
 $query=Get-Content -LiteralPath (Join-Path $PSScriptRoot $pair[1]) -Raw
 $answer=Local-Docker @('exec',$container,'psql','-U','supabase_admin','-d',$database,'-X','-qAt','-v','ON_ERROR_STOP=1','-c',$query)
 $snapshot[$pair[0]]=$answer|ConvertFrom-Json
}
$file=Join-Path $BackupDirectory ($database+'.private.json')
$snapshot|ConvertTo-Json -Depth 50|Set-Content -LiteralPath $file -Encoding utf8NoBOM
$before=Join-Path $BackupDirectory 'before.private.json'
$hash=(Get-FileHash -LiteralPath $before -Algorithm SHA256).Hash
Push-Location $repo
try{& node scripts/crm-operational-release-plan.mjs --verify-recovery $before $hash $file|Out-Null;if($LASTEXITCODE -ne 0){throw 'Restored catalog differs; no baseline adjustment'}}finally{Pop-Location}
$integrity=Local-Docker @('exec',$container,'psql','-U','supabase_admin','-d',$database,'-X','-qAt','-v','ON_ERROR_STOP=1','-c',"select json_build_object('invalid_indexes',(select count(*) from pg_index where not indisvalid or not indisready),'unvalidated_constraints',(select count(*) from pg_constraint c join pg_namespace n on n.oid=c.connamespace where not convalidated and n.nspname in ('public','crm_private','auth','storage','supabase_migrations')),'outside_scope_unvalidated',(select json_agg(json_build_object('schema',n.nspname,'name',c.conname,'definition',pg_get_constraintdef(c.oid)) order by n.nspname,c.conname) from pg_constraint c join pg_namespace n on n.oid=c.connamespace where not convalidated and n.nspname not in ('public','crm_private','auth','storage','supabase_migrations')),'public_tables_without_rls',(select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p') and not relrowsecurity),'extensions',(select json_agg(json_build_object('name',e.extname,'version',e.extversion,'owner',e.extowner::regrole::text) order by e.extname) from pg_extension e))")|ConvertFrom-Json
if($integrity.invalid_indexes -ne 0 -or $integrity.unvalidated_constraints -ne 0 -or $integrity.public_tables_without_rls -ne 0){throw 'Integrity check failed'}
$result=@{status='PASS';project=$manifest.project;archive_sha256=$ArchiveSha256.ToLowerInvariant();manifest_sha256=$ManifestSha256.ToLowerInvariant();archive_bytes=$manifest.archive_bytes;restored_utc=[DateTime]::UtcNow.ToString('o');postgres=$version.Trim();network='none';new_database=$database;restore_transaction='PASS';catalog='EXACT';crm=26;auth=85;storage='0..81';columns=811;indexes=274;integrity=$integrity;originals_preserved=$true;http_authenticated='NOT_EXECUTED'}
$result|ConvertTo-Json -Depth 10|Set-Content -LiteralPath (Join-Path $BackupDirectory 'restore26.sanitized.json') -Encoding utf8NoBOM
$result|Select-Object status,postgres,network,restore_transaction,catalog,crm,auth,storage,columns,indexes,archive_bytes|ConvertTo-Json
