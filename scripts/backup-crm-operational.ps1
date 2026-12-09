# New 26-version recovery contract. Read-only remote backup; never migration or restore.
[CmdletBinding()]
param(
 [Parameter(Mandatory=$true)][string]$BaselineFile,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$ExpectedBaselineSha256,
 [Parameter(Mandatory=$true)][string]$DestinationRoot,
 [string]$PgBin='C:\Program Files\PostgreSQL\17\bin'
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$ExpectedBaselineSha256=$ExpectedBaselineSha256.ToLowerInvariant()
if($PSVersionTable.PSVersion.Major -lt 7){throw 'PowerShell 7 required for exact UTF-8 JSON output'}
$repo=Split-Path $PSScriptRoot -Parent
$project='sdpqphiooiuglywcmkxv'
$privateRoot=Join-Path $env:LOCALAPPDATA 'PrivilegeCRM-Backups'
$destination=[IO.Path]::GetFullPath($DestinationRoot)
if($destination -ne $privateRoot -and !$destination.StartsWith($privateRoot+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'Private backup destination required'}
if((Get-FileHash -LiteralPath $BaselineFile -Algorithm SHA256).Hash -ne $ExpectedBaselineSha256){throw 'Explicit baseline hash differs'}
$baseline=Get-Content -LiteralPath $BaselineFile -Raw | ConvertFrom-Json
if($baseline.project -ne $project){throw 'Wrong project'}
Push-Location $repo
try {
 & node scripts/crm-operational-release-plan.mjs --verify-recovery $BaselineFile $ExpectedBaselineSha256 $BaselineFile | Out-Null
 if($LASTEXITCODE -ne 0){throw 'Reviewed baseline contract rejected'}
} finally {Pop-Location}
$root=Join-Path $destination ('operational26-'+[DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss')+'-'+[guid]::NewGuid().ToString('N').Substring(0,8))
[void](New-Item -ItemType Directory -Path $root)
$acl=[Security.AccessControl.DirectorySecurity]::new()
$acl.SetAccessRuleProtection($true,$false)
foreach($sid in @([Security.Principal.WindowsIdentity]::GetCurrent().User,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))}
Set-Acl -LiteralPath $root -AclObject $acl
$old=@{}
foreach($key in @('PGPASSWORD','PGSSLMODE','PGCONNECT_TIMEOUT','PGOPTIONS','PGPASSFILE','PGSERVICE','PGSERVICEFILE')){$old[$key]=[Environment]::GetEnvironmentVariable($key,'Process');Remove-Item -LiteralPath ('Env:'+$key) -ErrorAction SilentlyContinue}
$secure=$null
function Run-Pg([string]$Program,[string[]]$Arguments,[string]$Output){
 $err=Join-Path $root ($Program+'-private-error.log')
 & (Join-Path $PgBin ($Program+'.exe')) @Arguments 1> $Output 2> $err
 if($LASTEXITCODE -ne 0){throw "$Program failed; private diagnostics retained. No retry."}
}
$conn=@('-h',"db.$project.supabase.co",'-p','5432','-U','postgres','-w')
function Snapshot([string]$Suffix){
 $parts=@{}
 foreach($pair in @(@('fingerprint','crm-backup-schema-fingerprint.sql'),@('platform','crm-recovery-platform-snapshot.sql'),@('indexes','crm-recovery-index-snapshot.sql'))){
  $out=Join-Path $root ($pair[0]+'-'+$Suffix+'.private.json')
  Run-Pg 'psql' ($conn+@('-d','postgres','-X','-q','-A','-t','-v','ON_ERROR_STOP=1','-f',(Join-Path $PSScriptRoot $pair[1]))) $out
  $parts[$pair[0]]=Get-Content -LiteralPath $out -Raw | ConvertFrom-Json
 }
 $snapshot=Join-Path $root ($Suffix+'.private.json')
 @{project=$project;contract_version=3;fingerprint=$parts.fingerprint;platform=$parts.platform;indexes=$parts.indexes}|ConvertTo-Json -Depth 50|Set-Content -LiteralPath $snapshot -Encoding utf8NoBOM
 Push-Location $repo
 try{& node scripts/crm-operational-release-plan.mjs --verify-recovery $BaselineFile $ExpectedBaselineSha256 $snapshot | Out-Null;if($LASTEXITCODE -ne 0){throw 'Unexpected catalog/history delta; stopped'}}finally{Pop-Location}
 return $snapshot
}
try{
 foreach($program in @('psql','pg_dump','pg_restore','pg_dumpall')){if((& (Join-Path $PgBin ($program+'.exe')) --version) -notmatch '\b17\.'){throw 'PostgreSQL17 tools required'}}
 Write-Host 'STAGING ONLY: sdpqphiooiuglywcmkxv. Read-only backup; no migrations.'
 Add-Type -AssemblyName System.Windows.Forms
 $credentialForm=[Windows.Forms.Form]::new()
 $credentialForm.Text='Privilege CRM - backup 26 / senha STAGING'
 $credentialForm.Width=490;$credentialForm.Height=210;$credentialForm.StartPosition='CenterScreen';$credentialForm.TopMost=$true
 $promptLabel=[Windows.Forms.Label]::new();$promptLabel.Text='Senha do BANCO de staging. Somente backup de leitura.';$promptLabel.SetBounds(18,15,440,35)
 $passwordBox=[Windows.Forms.TextBox]::new();$passwordBox.UseSystemPasswordChar=$true;$passwordBox.SetBounds(18,55,430,28)
 $submitButton=[Windows.Forms.Button]::new();$submitButton.Text='Iniciar backup';$submitButton.SetBounds(18,100,190,32);$submitButton.DialogResult=[Windows.Forms.DialogResult]::OK
 $credentialForm.Controls.AddRange(@($promptLabel,$passwordBox,$submitButton));$credentialForm.AcceptButton=$submitButton
 if($credentialForm.ShowDialog() -ne [Windows.Forms.DialogResult]::OK -or !$passwordBox.Text){$credentialForm.Dispose();throw 'Credential entry cancelled; no connection attempted'}
 $secure=ConvertTo-SecureString -String $passwordBox.Text -AsPlainText -Force
 $passwordBox.Clear();$credentialForm.Dispose()
 $pointer=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
 try{$env:PGPASSWORD=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)}finally{[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)}
 $env:PGSSLMODE='require';$env:PGCONNECT_TIMEOUT='15';$env:PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=180000'
 $before=Snapshot 'before'
 $dump=Join-Path $root 'staging-database.dump'
 Run-Pg 'pg_dump' ($conn+@('-d','postgres','--format=custom','--lock-wait-timeout=5s','--file',$dump)) (Join-Path $root 'dump.private.log')
 Run-Pg 'pg_dumpall' ($conn+@('--database','postgres','--roles-only','--no-role-passwords','--file',(Join-Path $root 'roles.private.sql'))) (Join-Path $root 'roles.private.log')
 Run-Pg 'pg_restore' @('--list',$dump) (Join-Path $root 'archive-toc.private.txt')
 Run-Pg 'pg_restore' @('--file',(Join-Path $root 'decoded.private.sql'),$dump) (Join-Path $root 'decode.private.log')
 $after=Snapshot 'after'
 $manifest=@{format='crm-operational-recovery-26-v1';project=$project;created_utc=[DateTime]::UtcNow.ToString('o');baseline_sha256=$ExpectedBaselineSha256;archive_bytes=(Get-Item -LiteralPath $dump).Length;archive_sha256=(Get-FileHash -LiteralPath $dump -Algorithm SHA256).Hash.ToLowerInvariant();crm_versions=26;auth_versions=85;storage_ids='0..81';catalog_stable=$true;archive_decoded=$true;restore='PENDING';storage_bytes='NOT_INCLUDED';platform_configuration='NOT_INCLUDED';pg_dump=(& (Join-Path $PgBin 'pg_dump.exe') --version)}
 $manifest|ConvertTo-Json -Depth 6|Set-Content -LiteralPath (Join-Path $root 'manifest.private.json') -Encoding utf8NoBOM
 $manifest|Select-Object format,project,created_utc,archive_bytes,archive_sha256,crm_versions,auth_versions,storage_ids,restore|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $root 'result.sanitized.json') -Encoding utf8NoBOM
 Write-Host 'BACKUP PASS; restore still required. Private directory:' $root
}catch{Write-Host ('BLOCKED: '+$_.Exception.Message);Write-Host 'Private diagnostics:' $root;exit 1}
finally{foreach($key in $old.Keys){if($null -eq $old[$key]){Remove-Item -LiteralPath ('Env:'+$key) -ErrorAction SilentlyContinue}else{Set-Item -LiteralPath ('Env:'+$key) -Value $old[$key]}};if($secure){$secure.Dispose()}}
