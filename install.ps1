# Colonist Sensei を Windows に入れる（更新も同じコマンド）
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  $url = 'https://github.com/mksmkss/colonist-sensei/releases/latest/download/ColonistSensei-Setup.exe'
  $setup = Join-Path $env:TEMP 'ColonistSensei-Setup.exe'
  Write-Host 'ダウンロードしています（約100MB）…'
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  Invoke-WebRequest -Uri $url -OutFile $setup -UseBasicParsing
  Write-Host 'インストールしています…'
  $p = Start-Process -FilePath $setup -ArgumentList '/S' -Wait -PassThru
  Remove-Item $setup -ErrorAction SilentlyContinue
  if ($p.ExitCode -ne 0) { throw "インストールに失敗しました（コード $($p.ExitCode)）" }
  $exe = Get-ChildItem (Join-Path $env:LOCALAPPDATA 'Programs') -Recurse -Depth 1 -Filter 'Colonist Sensei.exe' | Select-Object -First 1
  if (-not $exe) { throw 'インストール先が見つかりません' }
  Write-Host "入れました: $($exe.FullName)"
  if (-not $env:SENSEI_NO_LAUNCH) { Start-Process $exe.FullName }
}
