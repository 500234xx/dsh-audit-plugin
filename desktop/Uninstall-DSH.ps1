param(
  [switch]$Preview,
  [switch]$Yes
)

# Windows PowerShell 5.1 and PowerShell 7. No network or additional runtime required.
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'

function Get-DshValue($Object,[string]$Name) {
  if($null -eq $Object){return $null}
  $property=$Object.PSObject.Properties[$Name]
  if($property){return $property.Value}
  return $null
}

function Convert-DshPath([string]$Path) {
  if([string]::IsNullOrWhiteSpace($Path)){return $null}
  $value=[Environment]::ExpandEnvironmentVariables($Path.Trim().Trim('"'))
  if($value -notmatch '^[A-Za-z]:[\\/]'){throw "不是本机绝对路径，已跳过：$value"}
  return [IO.Path]::GetFullPath($value).TrimEnd('\','/')
}

function Test-DshWithin([string]$Path,[string]$Root) {
  return $Path.Equals($Root,[StringComparison]::OrdinalIgnoreCase) -or
    $Path.StartsWith($Root+'\',[StringComparison]::OrdinalIgnoreCase)
}

function Get-DshAttributes([string]$Path) {
  try{return [IO.File]::GetAttributes(('\\?\'+$Path))}
  catch [IO.FileNotFoundException]{return $null}
  catch [IO.DirectoryNotFoundException]{return $null}
}

function Assert-DshTarget([string]$Path,$Context) {
  $path=Convert-DshPath $Path
  if(-not $path){throw '清理路径为空'}
  if($path -eq [IO.Path]::GetPathRoot($path).TrimEnd('\')){throw "已跳过磁盘根目录：$path"}
  foreach($protected in $Context.ProtectedPaths){
    if($protected -and (Test-DshWithin $protected $path)){throw "已跳过受保护目录：$path"}
  }
  if(Test-DshWithin $path $Context.Windows){throw "已跳过 Windows 系统目录：$path"}
  $parent=[IO.Path]::GetDirectoryName($path)
  while($parent -and $parent.TrimEnd('\') -ne [IO.Path]::GetPathRoot($parent).TrimEnd('\')){
    $attributes=Get-DshAttributes $parent.TrimEnd('\')
    if($null -ne $attributes -and ($attributes -band [IO.FileAttributes]::ReparsePoint)){
      throw "父目录是链接，已跳过：$path"
    }
    $parent=[IO.Path]::GetDirectoryName($parent)
  }
  return $path
}

function Get-DshContext {
  $profile=Convert-DshPath $env:USERPROFILE
  $local=Convert-DshPath $env:LOCALAPPDATA
  $roaming=Convert-DshPath $env:APPDATA
  $windows=Convert-DshPath $env:SystemRoot
  $desktop=Convert-DshPath ([Environment]::GetFolderPath('Desktop'))
  $start=Convert-DshPath ([Environment]::GetFolderPath('Programs'))
  $commonStart=Convert-DshPath ([Environment]::GetFolderPath('CommonPrograms'))
  return [pscustomobject]@{
    Profile=$profile; Local=$local; Roaming=$roaming; Windows=$windows
    Desktop=$desktop; StartMenus=@($start,$commonStart)
    RegistryRoots=@(
      'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
      'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
      'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'
    )
    EnvironmentKeys=@('HKCU:\Environment','HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment')
    ProcessEnvironment=@{
      DSH_HOME=[Environment]::GetEnvironmentVariable('DSH_HOME')
      DSH_DESKTOP_USER_DATA_DIR=[Environment]::GetEnvironmentVariable('DSH_DESKTOP_USER_DATA_DIR')
    }
    ProtectedPaths=@(
      $profile,$local,$roaming,$windows,$desktop,$start,$commonStart,
      (Join-Path $profile 'Documents'),(Join-Path $profile 'Downloads'),(Join-Path $local 'Programs'),
      (Convert-DshPath ([Environment]::GetFolderPath('MyDocuments'))),
      (Convert-DshPath ([Environment]::GetFolderPath('ProgramFiles'))),
      (Convert-DshPath ([Environment]::GetEnvironmentVariable('ProgramFiles(x86)'))),
      (Convert-DshPath $env:ProgramData),(Convert-DshPath $PSScriptRoot)
    ) | Where-Object {$_}
    LogDirectory=[IO.Path]::GetTempPath()
  }
}

function Get-DshInstallations($Context) {
  foreach($key in $Context.RegistryRoots){
    if(-not(Test-Path -LiteralPath $key)){continue}
    foreach($entry in Get-ChildItem -LiteralPath $key){
      $value=Get-ItemProperty -LiteralPath $entry.PSPath
      $name=[string](Get-DshValue $value 'DisplayName')
      if($name -notmatch '^(DeepSeek Harness(?:\s+\d.*)?|审计智能体(?:\s+\d.*)?|DSH ?审计试用)$'){continue}
      $command=[string](Get-DshValue $value 'UninstallString')
      $exe=$null
      if($command -match '^\s*(?:"([^"]+\.exe)"|(.+?\.exe))(?:\s|$)'){
        $exe=if($Matches[1]){$Matches[1]}else{$Matches[2]}
      }
      $location=[string](Get-DshValue $value 'InstallLocation')
      if(-not $location -and $exe){$location=[IO.Path]::GetDirectoryName($exe)}
      [pscustomobject]@{
        Name=$name; RegistryPath=$entry.PSPath; Location=$location
        Uninstaller=$exe; Scope=if($command -match '/allusers'){'/allusers'}else{'/currentuser'}
      }
    }
  }
}

function New-DshCleanupPlan($Context) {
  $issues=[Collections.Generic.List[string]]::new()
  $targets=[Collections.Generic.List[string]]::new()
  $installs=@(Get-DshInstallations $Context)
  $environment=[Collections.Generic.List[object]]::new()
  $known=@(
    (Join-Path $Context.Local 'Programs\DeepSeek Harness'),
    (Join-Path $Context.Local 'Programs\审计智能体'),
    (Join-Path $Context.Profile '.dsh'),
    (Join-Path $Context.Local 'DSH-Audit-Workbench'),
    (Join-Path $Context.Local 'DSH'),
    (Join-Path $Context.Roaming '@deepseek-ai\dsh-desktop'),
    (Join-Path $Context.Roaming 'DeepSeek Harness'),
    (Join-Path $Context.Local '@deepseek-aidsh-desktop-updater')
  )
  $programs=Join-Path $Context.Local 'Programs'
  if(Test-Path -LiteralPath $programs){
    $known+=@(Get-ChildItem -LiteralPath $programs -Directory -Force |
      Where-Object {$_.Name -match '^DeepSeek Harness\.(?:new|old)-[0-9a-f{}-]+$'} |
      ForEach-Object {$_.FullName})
  }
  $custom=[Collections.Generic.List[object]]::new()
  foreach($key in $Context.EnvironmentKeys){
    if(-not(Test-Path -LiteralPath $key)){continue}
    $values=Get-ItemProperty -LiteralPath $key
    foreach($name in @('DSH_HOME','DSH_DESKTOP_USER_DATA_DIR')){
      $value=[string](Get-DshValue $values $name)
      if($value){
        $environment.Add([pscustomobject]@{Key=$key;Name=$name})
        $custom.Add([pscustomobject]@{Name=$name;Path=$value})
      }
    }
  }
  foreach($name in @('DSH_HOME','DSH_DESKTOP_USER_DATA_DIR')){
    if($Context.ProcessEnvironment[$name]){
      $custom.Add([pscustomobject]@{Name=$name;Path=$Context.ProcessEnvironment[$name]})
    }
  }
  foreach($row in $custom){
    try{
      $path=Assert-DshTarget $row.Path $Context
      if($null -eq (Get-DshAttributes $path)){continue}
      $markers=if($row.Name -eq 'DSH_HOME'){
        @('.credentials.yaml','profiles\desktop','storages\workspace.json','sessions')
      }else{@('Preferences','Local State','Session Storage','logs')}
      $recognized=@($markers|Where-Object {Test-Path -LiteralPath (Join-Path $path $_)}).Count -gt 0
      $link=(Get-DshAttributes $path) -band [IO.FileAttributes]::ReparsePoint
      if($recognized -or $link){$known+=$path}
      elseif(-not @(Get-ChildItem -LiteralPath $path -Force | Select-Object -First 1).Count){$known+=$path}
      else{$issues.Add("自定义目录缺少 DSH 数据标识，需人工核对：$path")}
    }catch{$issues.Add($_.Exception.Message)}
  }
  foreach($install in $installs){
    try{
      $location=Assert-DshTarget $install.Location $Context
      if([IO.Path]::GetFileName($location) -match '^(DeepSeek Harness|审计智能体|DSH ?审计试用)$'){
        $known+=$location
      }
    }catch{$issues.Add($_.Exception.Message)}
  }
  foreach($path in $known){
    try{
      $checked=Assert-DshTarget $path $Context
      $attributes=Get-DshAttributes $checked
      if($null -ne $attributes -and -not $targets.Contains($checked)){
        $targets.Add($checked)
        if($attributes -band [IO.FileAttributes]::ReparsePoint){
          $issues.Add("目录是链接，将移除链接；链接指向的数据需另行核对：$checked")
        }
      }
    }catch{$issues.Add($_.Exception.Message)}
  }
  $roots=@($targets | Where-Object {
    $candidate=$_
    -not @($targets|Where-Object {$_ -ne $candidate -and (Test-DshWithin $candidate $_)}).Count
  })
  $shortcuts=[Collections.Generic.List[string]]::new()
  $names=@('DeepSeek Harness.lnk','审计智能体.lnk','DSH 审计试用.lnk','DSH审计试用.lnk')
  foreach($folder in @($Context.Desktop)+$Context.StartMenus){
    foreach($name in $names){
      $file=Join-Path $folder $name
      if(Test-Path -LiteralPath $file){$shortcuts.Add($file)}
    }
  }
  foreach($folder in $Context.StartMenus){
    foreach($name in @('DeepSeek Harness','审计智能体','DSH 审计试用')){
      $dir=Join-Path $folder $name
      if(Test-Path -LiteralPath $dir){
        foreach($file in Get-ChildItem -LiteralPath $dir -File -Force){
          if($names -contains $file.Name){$shortcuts.Add($file.FullName)}
        }
      }
    }
  }
  return [pscustomobject]@{
    Context=$Context; Roots=$roots; Installations=$installs
    Environment=@($environment.ToArray()); Shortcuts=@($shortcuts.ToArray()|ForEach-Object {
      try{Assert-DshTarget $_ $Context}catch{$issues.Add($_.Exception.Message)}
    })
    Issues=@($issues.ToArray())
  }
}

function Remove-DshTree([string]$Path) {
  $attributes=Get-DshAttributes $Path
  if($null -eq $attributes){return}
  $extended='\\?\'+$Path
  $directory=($attributes -band [IO.FileAttributes]::Directory) -ne 0
  if($attributes -band [IO.FileAttributes]::ReparsePoint){
    if($directory){[IO.Directory]::Delete($extended,$false)}else{[IO.File]::Delete($extended)}
    return
  }
  if($directory){
    $childErrors=[Collections.Generic.List[string]]::new()
    foreach($entry in ([IO.DirectoryInfo]::new($extended)).GetFileSystemInfos()){
      $child=$entry.FullName
      if($child.StartsWith('\\?\')){$child=$child.Substring(4)}
      try{Remove-DshTree $child}catch{$childErrors.Add($_.Exception.Message)}
    }
    if($childErrors.Count){throw ($childErrors.ToArray() -join [Environment]::NewLine)}
  }
  if($attributes -band [IO.FileAttributes]::ReadOnly){
    [IO.File]::SetAttributes($extended,($attributes -band (-bnot [IO.FileAttributes]::ReadOnly)))
  }
  if($directory){[IO.Directory]::Delete($extended,$false)}else{[IO.File]::Delete($extended)}
}

function Stop-DshProcesses($Plan) {
  $programRoots=@($Plan.Installations|ForEach-Object {
    if($_.Location){try{Assert-DshTarget $_.Location $Plan.Context}catch{}}
  })
  $owned=@(Get-CimInstance Win32_Process|Where-Object {
    $path=$_.ExecutablePath
    if(-not $path){return $false}
    $dataMatch=@($Plan.Roots|Where-Object {Test-DshWithin $path $_}).Count -gt 0
    $programMatch=$_.Name -in @('DeepSeek Harness.exe','审计智能体.exe') -and
      @($programRoots|Where-Object {Test-DshWithin $path $_}).Count -gt 0
    $dataMatch -or $programMatch
  })
  foreach($process in $owned){
    try{Stop-Process -Id $process.ProcessId -Force -ErrorAction Stop}
    catch{if(Get-Process -Id $process.ProcessId -ErrorAction SilentlyContinue){throw}}
  }
}

function Invoke-DshUninstaller($Install,$Context) {
  if(-not $Install.Uninstaller){return}
  $location=Assert-DshTarget $Install.Location $Context
  $exe=Assert-DshTarget $Install.Uninstaller $Context
  if(-not(Test-DshWithin $exe $location)){throw "卸载器不在安装目录内：$location"}
  if([IO.Path]::GetFileName($exe) -notmatch '^Uninstall (DeepSeek Harness|审计智能体|DSH ?审计试用)\.exe$'){
    throw "未识别的卸载器，需人工卸载：$($Install.Name)"
  }
  if($null -eq (Get-DshAttributes $exe)){return}
  # NSIS _?= keeps the worker in place, so Wait observes the actual uninstaller.
  $arguments='/S '+$Install.Scope+' _?='+$location
  $process=Start-Process -FilePath $exe -ArgumentList $arguments -PassThru
  $process.WaitForExit()
  $process.Refresh()
  if($process.ExitCode -notin @(0,3010)){throw "卸载器返回 $($process.ExitCode)：$($Install.Name)"}
  Remove-DshTree $exe
  if($null -ne (Get-DshAttributes $location) -and
    -not @([IO.Directory]::EnumerateFileSystemEntries(('\\?\'+$location))|Select-Object -First 1).Count){
    [IO.Directory]::Delete(('\\?\'+$location),$false)
  }
}

function Invoke-DshCleanup($Plan,[switch]$Preview,[switch]$Yes) {
  $messages=[Collections.Generic.List[string]]::new()
  $failures=[Collections.Generic.List[string]]::new()
  Write-Host 'DSH 旧版与新版清理工具'
  Write-Host '将卸载两版程序，并清空当前账户的会话、模型密钥、插件和缓存。'
  Write-Host '工作区项目、原始资料和导出的 Word 属于独立文件，请按业务需要另行处理。'
  foreach($install in $Plan.Installations){Write-Host ('程序  '+$install.Name+'  '+$install.Location)}
  foreach($path in $Plan.Roots){Write-Host ('目录  '+$path)}
  foreach($path in $Plan.Shortcuts){Write-Host ('快捷方式  '+$path)}
  foreach($issue in $Plan.Issues){Write-Host ('待核对  '+$issue) -ForegroundColor Yellow}
  if($Preview){
    Write-Host '以上是只读预览。'
    return [pscustomobject]@{ExitCode=0;Messages=@();Failures=@()}
  }
  if(-not $Yes -and (Read-Host '确认清空请键入 Y，其他输入取消') -ine 'Y'){
    Write-Host '已取消。'
    return [pscustomobject]@{ExitCode=0;Messages=@();Failures=@()}
  }
  try{Stop-DshProcesses $Plan}catch{
    $message='DSH 进程尚未退出，清理未执行。请关闭程序后重试。'+$_.Exception.Message
    Write-Host $message -ForegroundColor Red
    return [pscustomobject]@{ExitCode=1;Messages=@($message);Failures=@($message)}
  }
  $done=@{}
  foreach($install in $Plan.Installations){
    if($install.Uninstaller -and -not $done.ContainsKey($install.Uninstaller)){
      $done[$install.Uninstaller]='attempted'
      try{
        Invoke-DshUninstaller $install $Plan.Context
        $done[$install.Uninstaller]='success'
        $messages.Add('已处理卸载器  '+$install.Name)
      }catch{$failures.Add($_.Exception.Message)}
    }
  }
  foreach($path in @($Plan.Shortcuts)+@($Plan.Roots)){
    try{
      Remove-DshTree $path
      if($null -ne (Get-DshAttributes $path)){throw "仍有残留：$path"}
      $messages.Add('已清理  '+$path)
    }catch{$failures.Add("未清理成功  $path  "+$_.Exception.Message)}
  }
  foreach($install in $Plan.Installations){
    try{
      $location=Convert-DshPath $install.Location
      $mainPresent=$location -and @('DeepSeek Harness.exe','审计智能体.exe'|
        Where-Object {$null -ne (Get-DshAttributes (Join-Path $location $_))}).Count -gt 0
      $nativeDone=$install.Uninstaller -and $done[$install.Uninstaller] -eq 'success'
      if($location -and (($null -eq (Get-DshAttributes $location)) -or ($nativeDone -and -not $mainPresent))){
        if(Test-Path -LiteralPath $install.RegistryPath){Remove-Item -LiteralPath $install.RegistryPath -Recurse -Force}
      }
      if(Test-Path -LiteralPath $install.RegistryPath){throw "卸载记录仍在：$($install.Name)"}
    }catch{$failures.Add($_.Exception.Message)}
  }
  foreach($setting in $Plan.Environment){
    try{
      Remove-ItemProperty -LiteralPath $setting.Key -Name $setting.Name -ErrorAction Stop
      $messages.Add('已移除环境变量  '+$setting.Name)
    }catch{$failures.Add("环境变量未移除  $($setting.Name)  "+$_.Exception.Message)}
  }
  foreach($issue in $Plan.Issues){$failures.Add($issue)}
  foreach($message in $messages){Write-Host $message}
  foreach($failure in $failures){Write-Host $failure -ForegroundColor Red}
  $log=Join-Path $Plan.Context.LogDirectory ('DSH-cleanup-'+(Get-Date -Format 'yyyyMMdd-HHmmss')+'-'+[guid]::NewGuid().ToString('N')+'.txt')
  $result=if($failures.Count){'部分项目未清理完成，请按上方提示处理。'}else{'清理完成。建议重启电脑后重新安装。'}
  Write-Host $result
  try{
    [IO.File]::WriteAllLines($log,@($messages.ToArray())+@($failures.ToArray())+@($result),[Text.UTF8Encoding]::new($true))
    Write-Host ('结果日志  '+$log)
  }catch{Write-Host '结果日志写入失败，请查看当前窗口。' -ForegroundColor Yellow}
  return [pscustomobject]@{ExitCode=[int]($failures.Count -gt 0);Messages=@($messages.ToArray());Failures=@($failures.ToArray())}
}

if($MyInvocation.InvocationName -ne '.'){
  try{
    $plan=New-DshCleanupPlan (Get-DshContext)
    $result=Invoke-DshCleanup $plan -Preview:$Preview -Yes:$Yes
    exit $result.ExitCode
  }catch{
    Write-Host ('清理失败  '+$_.Exception.Message) -ForegroundColor Red
    exit 1
  }
}

