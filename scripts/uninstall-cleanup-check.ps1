$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$source=Join-Path $PSScriptRoot '..\desktop\Uninstall-DSH.ps1'
. $source
$run=Join-Path ([IO.Path]::GetTempPath()) ('dsh-cleanup-tests-'+[guid]::NewGuid().ToString('N'))
$registry='HKCU:\Software\DSH-Cleanup-Tests\'+[guid]::NewGuid().ToString('N')
[IO.Directory]::CreateDirectory($run)|Out-Null
$script:passed=0
$script:failed=0
$script:caseNumber=0
$originalTrace=[Environment]::GetEnvironmentVariable('DSH_CLEANUP_TEST_TRACE')
function Assert($Value,[string]$Message){if(-not $Value){throw $Message}}
function Write-TestFile([string]$Path,[string]$Value='fixture') {
  [IO.Directory]::CreateDirectory(('\\?\'+[IO.Path]::GetDirectoryName($Path)))|Out-Null
  [IO.File]::WriteAllText(('\\?\'+$Path),$Value)
}
function New-Fixture {
  $script:caseNumber++
  $dir=Join-Path $run ('case-'+$script:caseNumber)
  $profile=Join-Path $dir 'User'
  $local=Join-Path $profile 'AppData\Local'
  $roaming=Join-Path $profile 'AppData\Roaming'
  $desktop=Join-Path $profile 'Desktop'
  $start=Join-Path $roaming 'Start Menu\Programs'
  $key=$registry+'\case-'+$script:caseNumber
  foreach($p in @($profile,$local,$roaming,$desktop,$start,(Join-Path $profile 'Documents'),(Join-Path $dir 'logs'))){
    [IO.Directory]::CreateDirectory($p)|Out-Null
  }
  $context=[pscustomobject]@{
    Profile=$profile;Local=$local;Roaming=$roaming;Windows=(Join-Path $dir 'Windows')
    Desktop=$desktop;StartMenus=@($start);RegistryRoots=@($key+'\Uninstall')
    EnvironmentKeys=@($key+'\Environment');ProcessEnvironment=@{}
    ProtectedPaths=@($dir,$profile,$local,$roaming,$desktop,$start,(Join-Path $profile 'Documents'),(Join-Path $profile 'Downloads'),(Join-Path $local 'Programs'))
    LogDirectory=(Join-Path $dir 'logs')
  }
  return [pscustomobject]@{Dir=$dir;Context=$context;Key=$key;Home=(Join-Path $profile '.dsh')}
}
function Add-Registration($Fixture,[string]$Name='DeepSeek Harness',[string]$Location='',[string]$Exe='') {
  if(-not $Location){$Location=Join-Path $Fixture.Context.Local 'Programs\DeepSeek Harness'}
  if(-not $Exe){$Exe=Join-Path $Location 'Uninstall DeepSeek Harness.exe'}
  $key=$Fixture.Key+'\Uninstall\'+[guid]::NewGuid().ToString('N')
  New-Item -Path $key -Force|Out-Null
  New-ItemProperty -LiteralPath $key -Name DisplayName -Value $Name|Out-Null
  New-ItemProperty -LiteralPath $key -Name InstallLocation -Value $Location|Out-Null
  New-ItemProperty -LiteralPath $key -Name UninstallString -Value ('"'+$Exe+'" /currentuser')|Out-Null
  return $key
}
function Add-Environment($Fixture,[string]$Name,[string]$Value) {
  $key=$Fixture.Key+'\Environment'
  if(-not(Test-Path -LiteralPath $key)){New-Item -Path $key -Force|Out-Null}
  New-ItemProperty -LiteralPath $key -Name $Name -Value $Value -Force|Out-Null
}
function Check([string]$Name,[scriptblock]$Work){
  try{& $Work;$script:passed++;Write-Host ('PASS '+$Name)}
  catch{$script:failed++;Write-Host ('FAIL '+$Name+'  '+$_.Exception.Message) -ForegroundColor Red}
}
try{
  $errors=$null;$tokens=$null
  [Management.Automation.Language.Parser]::ParseFile($source,[ref]$tokens,[ref]$errors)|Out-Null
  Assert ($errors.Count -eq 0) 'The cleanup source must parse'

  $fake=Join-Path $run 'Uninstall DeepSeek Harness.exe'
  Add-Type -TypeDefinition @'
using System;
using System.IO;
public class TestUninstaller {
  public static void Main() {
    File.AppendAllText(Environment.GetEnvironmentVariable("DSH_CLEANUP_TEST_TRACE"),Environment.CommandLine+Environment.NewLine);
    var main=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"DeepSeek Harness.exe");
    if(File.Exists(main))File.Delete(main);
  }
}
'@ -OutputAssembly $fake -OutputType ConsoleApplication
  $worker=Join-Path $run 'Worker.exe'
  Add-Type -TypeDefinition @'
using System.Threading;
public class TestDshWorker {
  public static void Main() { Thread.Sleep(120000); }
}
'@ -OutputAssembly $worker -OutputType ConsoleApplication

  Check 'protected directories and non-local paths' {
    $f=New-Fixture
    foreach($bad in @('C:\','.\relative','\\server\share',$f.Context.Profile,$f.Context.Local,$f.Context.Roaming,$f.Context.Desktop,(Join-Path $f.Context.Profile 'Documents'),(Join-Path $f.Context.Local 'Programs'),(Join-Path $f.Context.Windows 'System32'))){
      $rejected=$false
      try{Assert-DshTarget $bad $f.Context|Out-Null}catch{$rejected=$true}
      Assert $rejected ('Unsafe target accepted: '+$bad)
    }
  }
  Check 'only the two DSH product families are selected' {
    $f=New-Fixture
    Add-Registration $f|Out-Null
    Add-Registration $f '审计智能体 0.3.0'|Out-Null
    Add-Registration $f 'DeepSeek Chat'|Out-Null
    Add-Registration $f 'My DSH Notes'|Out-Null
    Assert (@(Get-DshInstallations $f.Context).Count -eq 2) 'Unrelated products must remain outside the plan'
  }
  Check 'old workbench, native home and failed installation roots' {
    $f=New-Fixture
    $old=Join-Path $f.Context.Local 'DSH-Audit-Workbench\home\settings.yaml'
    $failed=Join-Path $f.Context.Local 'Programs\DeepSeek Harness.new-1234abcd'
    Write-TestFile $old
    Write-TestFile (Join-Path $f.Home '.credentials.yaml')
    Write-TestFile (Join-Path $failed 'partial.bin')
    $plan=New-DshCleanupPlan $f.Context
    Assert ($plan.Roots -contains (Join-Path $f.Context.Local 'DSH-Audit-Workbench')) 'Old workbench missing'
    Assert ($plan.Roots -contains $f.Home) 'Native home missing'
    Assert ($plan.Roots -contains $failed) 'Failed installer missing'
  }
  Check 'preview leaves files, registration and environment untouched' {
    $f=New-Fixture
    $key=Add-Registration $f
    Add-Environment $f 'DSH_HOME' $f.Home
    Write-TestFile (Join-Path $f.Home '.credentials.yaml') 'preview-secret'
    $before=[IO.File]::ReadAllText((Join-Path $f.Home '.credentials.yaml'))
    $result=Invoke-DshCleanup (New-DshCleanupPlan $f.Context) -Preview
    Assert ($result.ExitCode -eq 0) 'Preview failed'
    Assert ([IO.File]::ReadAllText((Join-Path $f.Home '.credentials.yaml')) -eq $before) 'Preview changed data'
    Assert (Test-Path -LiteralPath $key) 'Preview removed a registration'
    Assert ((Get-ItemPropertyValue -LiteralPath ($f.Key+'\Environment') -Name DSH_HOME) -eq $f.Home) 'Preview changed environment'
    Assert (@(Get-ChildItem $f.Context.LogDirectory).Count -eq 0) 'Preview wrote a log'
  }
  Check 'cancel performs no cleanup' {
    $f=New-Fixture
    Write-TestFile (Join-Path $f.Home '.credentials.yaml')
    function global:Read-Host {return 'N'}
    try{$result=Invoke-DshCleanup (New-DshCleanupPlan $f.Context)}
    finally{Remove-Item Function:\Read-Host}
    Assert ($result.ExitCode -eq 0 -and (Test-Path $f.Home)) 'Cancelled cleanup changed files'
  }
  Check 'registered native uninstaller and complete per-user cleanup' {
    $f=New-Fixture
    $program=Join-Path $f.Context.Local 'Programs\DeepSeek Harness'
    $exe=Join-Path $program 'Uninstall DeepSeek Harness.exe'
    Write-TestFile (Join-Path $program 'DeepSeek Harness.exe')
    Copy-Item $fake $exe
    $trace=Join-Path $f.Dir 'native-call.txt'
    $env:DSH_CLEANUP_TEST_TRACE=$trace
    $key=Add-Registration $f
    $unrelated=Add-Registration $f 'Other App'
    Add-Environment $f 'DSH_HOME' $f.Home
    Write-TestFile (Join-Path $f.Home '.credentials.yaml') 'never-print-this-key'
    Write-TestFile (Join-Path $f.Context.Local 'DSH-Audit-Workbench\cache\old.bin')
    $readonly=Join-Path $f.Home 'settings[1].yaml'
    Write-TestFile $readonly
    [IO.File]::SetAttributes($readonly,[IO.FileAttributes]::ReadOnly)
    Write-TestFile (Join-Path $f.Context.Desktop 'DeepSeek Harness.lnk')
    Write-TestFile (Join-Path $f.Context.Desktop 'Keep This.lnk')
    Write-TestFile (Join-Path $f.Context.Profile 'Documents\审计工作区\original.pdf')
    $result=Invoke-DshCleanup (New-DshCleanupPlan $f.Context) -Yes
    Assert ($result.ExitCode -eq 0) ($result.Failures -join '; ')
    Assert (-not(Test-Path $program)) 'Program root remains'
    Assert (-not(Test-Path $f.Home)) 'Native home remains'
    Assert (-not(Test-Path $key)) 'Product registry remains'
    Assert (Test-Path $unrelated) 'Unrelated registration removed'
    Assert (Test-Path (Join-Path $f.Context.Desktop 'Keep This.lnk')) 'Unrelated shortcut removed'
    Assert (Test-Path (Join-Path $f.Context.Profile 'Documents\审计工作区\original.pdf')) 'Workspace original removed'
    Assert ([IO.File]::ReadAllText($trace).Contains('/S /currentuser _?='+$program)) 'Native command arguments changed'
    Assert (-not(Get-DshValue (Get-ItemProperty -LiteralPath ($f.Key+'\Environment')) 'DSH_HOME')) 'Environment remains'
    Assert (-not(($result.Messages -join ' ').Contains('never-print-this-key'))) 'Credential value leaked'
    $retry=Invoke-DshCleanup (New-DshCleanupPlan $f.Context) -Yes
    Assert ($retry.ExitCode -eq 0) 'Repeated cleanup failed'
  }
  Check 'custom installation leaves unrelated siblings' {
    $f=New-Fixture
    $program=Join-Path $f.Dir 'Shared Applications'
    Write-TestFile (Join-Path $program 'Other App.txt')
    Write-TestFile (Join-Path $program 'DeepSeek Harness.exe')
    $exe=Join-Path $program 'Uninstall DeepSeek Harness.exe'
    Copy-Item $fake $exe
    $env:DSH_CLEANUP_TEST_TRACE=Join-Path $f.Dir 'trace.txt'
    $key=Add-Registration $f 'DeepSeek Harness' $program
    $result=Invoke-DshCleanup (New-DshCleanupPlan $f.Context) -Yes
    Assert ($result.ExitCode -eq 0) ($result.Failures -join '; ')
    Assert (Test-Path (Join-Path $program 'Other App.txt')) 'Unrelated custom-directory file removed'
    Assert (-not(Test-Path $exe) -and -not(Test-Path $key)) 'Custom program uninstaller or registry remains'
  }
  Check 'recognized custom home and userdata are cleaned' {
    $f=New-Fixture
    $customHome=Join-Path $f.Dir 'Custom Harness Home'
    $ui=Join-Path $f.Dir 'Custom Desktop Data'
    Write-TestFile (Join-Path $customHome '.credentials.yaml')
    Write-TestFile (Join-Path $ui 'Preferences')
    Add-Environment $f 'DSH_HOME' $customHome
    Add-Environment $f 'DSH_DESKTOP_USER_DATA_DIR' $ui
    $result=Invoke-DshCleanup (New-DshCleanupPlan $f.Context) -Yes
    Assert ($result.ExitCode -eq 0 -and -not(Test-Path $customHome) -and -not(Test-Path $ui)) 'Custom data remains'
  }
  Check 'protected custom home is reported without erasing documents' {
    $f=New-Fixture
    $documents=Join-Path $f.Context.Profile 'Documents'
    Write-TestFile (Join-Path $documents '.credentials.yaml')
    Add-Environment $f 'DSH_HOME' $documents
    $result=Invoke-DshCleanup (New-DshCleanupPlan $f.Context) -Yes
    Assert ($result.ExitCode -eq 1 -and (Test-Path $documents)) 'Protected path handling failed'
  }
  Check 'unrecognized custom directory is reported and preserved' {
    $f=New-Fixture
    $other=Join-Path $f.Dir 'Personal Data'
    Write-TestFile (Join-Path $other 'important.txt')
    Add-Environment $f 'DSH_HOME' $other
    $result=Invoke-DshCleanup (New-DshCleanupPlan $f.Context) -Yes
    Assert ($result.ExitCode -eq 1 -and (Test-Path $other)) 'Unrecognized data was erased'
  }
  Check 'long paths and literal wildcard characters' {
    $f=New-Fixture
    $file=Join-Path $f.Home ((('nested-directory-'*4+'\')*5)+'settings[1].yaml')
    Assert ($file.Length -gt 320) 'The fixture is not long enough'
    Write-TestFile $file
    $result=Invoke-DshCleanup (New-DshCleanupPlan $f.Context) -Yes
    Assert ($result.ExitCode -eq 0 -and $null -eq (Get-DshAttributes $f.Home)) 'Long path cleanup failed'
  }
  Check 'nested junction is unlinked without traversing external data' {
    $f=New-Fixture
    $outside=Join-Path $f.Dir 'outside'
    Write-TestFile (Join-Path $outside 'keep.txt')
    Write-TestFile (Join-Path $f.Home '.credentials.yaml')
    New-Item -ItemType Junction -Path (Join-Path $f.Home 'external') -Target $outside|Out-Null
    $result=Invoke-DshCleanup (New-DshCleanupPlan $f.Context) -Yes
    Assert ($result.ExitCode -eq 0 -and (Test-Path (Join-Path $outside 'keep.txt'))) 'External junction target changed'
  }
  Check 'root junction is reported and only the link is removed' {
    $f=New-Fixture
    $outside=Join-Path $f.Dir 'external-home'
    Write-TestFile (Join-Path $outside '.credentials.yaml')
    New-Item -ItemType Junction -Path $f.Home -Target $outside|Out-Null
    $result=Invoke-DshCleanup (New-DshCleanupPlan $f.Context) -Yes
    Assert ($result.ExitCode -eq 1 -and (Test-Path $outside) -and -not(Test-Path $f.Home)) 'Root junction escaped its boundary'
  }
  Check 'reparse ancestor is rejected' {
    $f=New-Fixture
    $outside=Join-Path $f.Dir 'external-parent'
    Write-TestFile (Join-Path $outside 'data\.credentials.yaml')
    $link=Join-Path $f.Dir 'linked-parent'
    New-Item -ItemType Junction -Path $link -Target $outside|Out-Null
    $rejected=$false
    try{Assert-DshTarget (Join-Path $link 'data') $f.Context|Out-Null}catch{$rejected=$true}
    Assert $rejected 'A linked ancestor was accepted'
  }
  Check 'locked file reports failure, clears siblings, and permits retry' {
    $f=New-Fixture
    $locked=Join-Path $f.Home 'locked.bin'
    Write-TestFile $locked
    Write-TestFile (Join-Path $f.Home 'remove-me.txt')
    $stream=[IO.File]::Open($locked,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::None)
    try{$result=Invoke-DshCleanup (New-DshCleanupPlan $f.Context) -Yes}
    finally{$stream.Dispose()}
    Assert ($result.ExitCode -eq 1 -and (Test-Path $locked)) 'Locked file was not reported'
    Assert (-not(Test-Path (Join-Path $f.Home 'remove-me.txt'))) 'Sibling cleanup stopped at the locked file'
    $retry=Invoke-DshCleanup (New-DshCleanupPlan $f.Context) -Yes
    Assert ($retry.ExitCode -eq 0 -and -not(Test-Path $f.Home)) 'Retry after releasing the file failed'
  }
  Check 'shortcut cleanup refuses a linked parent' {
    $f=New-Fixture
    $outside=Join-Path $f.Dir 'external-desktop'
    Write-TestFile (Join-Path $outside 'DeepSeek Harness.lnk')
    [IO.Directory]::Delete($f.Context.Desktop)
    New-Item -ItemType Junction -Path $f.Context.Desktop -Target $outside|Out-Null
    $result=Invoke-DshCleanup (New-DshCleanupPlan $f.Context) -Yes
    Assert ($result.ExitCode -eq 1) 'A linked shortcut parent was not reported'
    Assert (Test-Path (Join-Path $outside 'DeepSeek Harness.lnk')) 'External desktop shortcut was erased'
  }
  Check 'untrusted uninstall executable is refused' {
    $f=New-Fixture
    $key=Add-Registration $f 'DeepSeek Harness' $f.Context.Windows (Join-Path $f.Context.Windows 'System32\cmd.exe')
    $result=Invoke-DshCleanup (New-DshCleanupPlan $f.Context) -Yes
    Assert ($result.ExitCode -eq 1) 'An unsafe uninstaller was accepted'
  }
  Check 'process cleanup is limited to owned paths' {
    $f=New-Fixture
    $own=Join-Path $f.Context.Local 'Programs\DeepSeek Harness\DeepSeek Harness.exe'
    $other=Join-Path $f.Dir 'Unrelated\node.exe'
    Write-TestFile $own;Write-TestFile $other
    Copy-Item $worker $own -Force
    Copy-Item $worker $other -Force
    $owned=Start-Process -FilePath $own -PassThru
    $unrelated=Start-Process -FilePath $other -PassThru
    try{
      Stop-DshProcesses (New-DshCleanupPlan $f.Context)
      $owned.WaitForExit(5000)|Out-Null
      Assert $owned.HasExited 'Owned DSH worker is still running'
      $unrelated.Refresh()
      Assert (-not $unrelated.HasExited) 'Unrelated Node process was terminated'
    }finally{
      foreach($process in @($owned,$unrelated)){if(-not $process.HasExited){Stop-Process -Id $process.Id -Force}}
    }
  }
}finally{
  [Environment]::SetEnvironmentVariable('DSH_CLEANUP_TEST_TRACE',$originalTrace)
  if(Test-Path -LiteralPath $registry){Remove-Item -LiteralPath $registry -Recurse -Force}
  Remove-DshTree $run
}
Write-Host ('uninstall-cleanup-check: '+$script:passed+' passed, '+$script:failed+' failed')
if($script:failed){exit 1}

