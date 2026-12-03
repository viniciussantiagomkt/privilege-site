import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createHash } from "node:crypto";

test("profile25 preserves old contract and rejects wrong CRM/Auth/Storage histories", {skip:process.platform!=="win32"}, () => {
  const script = `
  $ErrorActionPreference='Stop'
  . './scripts/recovery-preview25/crm-recovery-contract.ps1'
  $h=@(0..81 | ForEach-Object {[pscustomobject]@{id=$_;name='fixture';hash='fixture'}})
  $h[80].hash='18cfbf5c5b356469e1e95f3aa1b59ba111d82a06'
  $h[81].name='s3-multipart-uploads-parts-index';$h[81].hash='ffc7c8ec576435de8231e5d2f5b3f76679fde502'
  $p=[pscustomobject]@{crm_history=@($RecoveryCrmVersions.Split(',') | ForEach-Object {[pscustomobject]@{version=$_}});storage_history=$h;auth_history=$RecoveryAuthVersions}
  Assert-RecoveryHistory $p
  $p.crm_history=$p.crm_history[0..23]
  $rejected=$false;try {Assert-RecoveryHistory $p}catch{$rejected=$true};if(!$rejected){throw '24 accepted'}
  $p.crm_history=@($RecoveryCrmVersions.Split(',') | ForEach-Object {[pscustomobject]@{version=$_}})
  $p.auth_history=$RecoveryAuthVersions[0..82]
  $rejected=$false;try {Assert-RecoveryHistory $p}catch{$rejected=$true};if(!$rejected){throw 'Missing Auth accepted'}
  $p.auth_history=$RecoveryAuthVersions;$h[81].hash='unexpected'
  $rejected=$false;try {Assert-RecoveryHistory $p}catch{$rejected=$true};if(!$rejected){throw 'Unexpected Storage accepted'}
  foreach($f in @('backup-crm-staging.ps1','restore-crm-backup-local.ps1','crm-recovery-contract.ps1')) {
    $tokens=$null;$errors=$null
    [void][Management.Automation.Language.Parser]::ParseFile((Join-Path (Resolve-Path './scripts/recovery-preview25') $f),[ref]$tokens,[ref]$errors)
    if($errors.Count){throw 'Invalid recovery script syntax'}
  }
  'PASS'
  `;
  const out=spawnSync("powershell.exe",["-NoProfile","-Command",script],{encoding:"utf8"});
  assert.equal(out.status,0,out.stderr);
  assert.match(out.stdout,/PASS/);
  assert.match(fs.readFileSync("scripts/crm-recovery-contract.ps1","utf8"),/Count -ne 22/);
  assert.match(fs.readFileSync("scripts/recovery-preview25/restore-crm-backup-local.ps1","utf8"),/migration_count -ne 25/);
});

test("guard correction preserves the complete previously reviewed functional SQL", () => {
  const sql=fs.readFileSync("supabase/proposed/20261126200403_crm_restricted_preview_capabilities.sql","utf8");
  const tail=sql.slice(sql.indexOf("create policy crm_preview_no_media_insert"));
  assert.equal(createHash("sha256").update(tail).digest("hex"),"90ea86b98da7a137adee4baee747eff90e6d161f14953e5a5f2533cb06cc564d");
});
