# Colonist Sensei を Windows に入れる（更新も同じコマンド）
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  $name = 'Colonist Sensei'
  $url = 'https://github.com/mksmkss/colonist-sensei/releases/latest/download/ColonistSensei-win-x64.zip'
  $dest = Join-Path $env:LOCALAPPDATA "Programs\$name"
  $zip = Join-Path $env:TEMP 'ColonistSensei.zip'
  if (Get-Process -Name $name -ErrorAction SilentlyContinue) { throw "$name を終了してから、もう一度実行してください。" }
  Write-Host 'ダウンロードしています（約150MB）…'
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing
  Write-Host 'インストールしています…'
  $new = "$dest.new"
  if (Test-Path $new) { Remove-Item $new -Recurse -Force }
  Expand-Archive -Path $zip -DestinationPath $new -Force
  Remove-Item $zip -ErrorAction SilentlyContinue
  $exe = Join-Path $dest "$name.exe"
  if (-not (Test-Path (Join-Path $new "$name.exe"))) { throw 'ダウンロードしたファイルにアプリがありません。' }
  if (Test-Path $dest) { Remove-Item $dest -Recurse -Force }
  Rename-Item $new $name
  $shell = New-Object -ComObject WScript.Shell
  foreach ($folder in @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop'))) {
    $link = $shell.CreateShortcut((Join-Path $folder "$name.lnk"))
    $link.TargetPath = $exe
    $link.WorkingDirectory = $dest
    $link.Save()
  }
  Write-Host "入れました。スタートメニューかデスクトップの $name から開けます。"
  if (-not $env:SENSEI_NO_LAUNCH) { Start-Process $exe }
}
