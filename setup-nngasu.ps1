$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $ProjectRoot
$Host.UI.RawUI.WindowTitle = 'ННГАСУ — настройка и запуск'

function Stop-WithMessage([string]$Message) {
  Write-Host "`nОШИБКА: $Message" -ForegroundColor Red
  Read-Host 'Нажмите Enter для выхода'
  exit 1
}

Write-Host '=== ННГАСУ: подготовка и запуск ===' -ForegroundColor Cyan

$node = Get-Command node -ErrorAction SilentlyContinue
$npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
if (-not $node -or -not $npm) {
  Stop-WithMessage 'Node.js не найден. Установите Node.js версии 20 или новее с https://nodejs.org/ , затем перезапустите этот файл.'
}
$nodeVersionText = (& node -p "process.versions.node").Trim()
try { $nodeMajor = [int]($nodeVersionText.Split('.')[0]) } catch { $nodeMajor = 0 }
if ($nodeMajor -lt 20) {
  Stop-WithMessage "Обнаружен Node.js $nodeVersionText. Требуется версия 20 или новее. Обновите Node.js и повторите запуск."
}
Write-Host "Node.js $nodeVersionText найден." -ForegroundColor Green

$envPath = Join-Path $ProjectRoot 'server\.env'
$envExample = Join-Path $ProjectRoot 'server\.env.example'
if (-not (Test-Path $envPath)) {
  if (-not (Test-Path $envExample)) { Stop-WithMessage 'Не найден server\.env.example.' }
  Copy-Item $envExample $envPath
  Write-Host 'Создан server\.env из шаблона.' -ForegroundColor Yellow
  Write-Host 'Сейчас откроется файл настроек. Укажите пароль MySQL и JWT_SECRET (не менее 32 символов), сохраните и закройте Блокнот.'
  Start-Process notepad.exe -ArgumentList "`"$envPath`"" -Wait
  $answer = Read-Host 'Вы сохранили настройки? Продолжить запуск (Д/Н)'
  if ($answer -notmatch '^(д|да|y|yes)$') { Write-Host 'Запуск отменён. Настройте server\.env и запустите файл ещё раз.'; exit 0 }
}

$envText = Get-Content $envPath -Raw
if ($envText -match 'replace_me|replace_with_a_long_random_secret_at_least_32_chars') {
  Write-Host 'ВНИМАНИЕ: в server\.env остались значения-заглушки. Исправьте DB_PASSWORD и JWT_SECRET перед продолжением.' -ForegroundColor Yellow
  Start-Process notepad.exe -ArgumentList "`"$envPath`"" -Wait
  $envText = Get-Content $envPath -Raw
  if ($envText -match 'replace_me|replace_with_a_long_random_secret_at_least_32_chars') {
    Stop-WithMessage 'Настройки server\.env не заполнены.'
  }
}

if (-not (Test-Path (Join-Path $ProjectRoot 'node_modules'))) {
  Write-Host 'Устанавливаю npm-зависимости. Требуется подключение к интернету...' -ForegroundColor Cyan
  & npm.cmd install
  if ($LASTEXITCODE -ne 0) { Stop-WithMessage 'npm install завершился с ошибкой. Проверьте интернет и сообщения npm выше.' }
} else {
  Write-Host 'node_modules уже существует; повторная установка пропущена.'
}

Write-Host ''
Write-Host 'Применяю миграции базы данных (безопасно для существующей базы)...' -ForegroundColor Cyan
& npm.cmd run migrate
if ($LASTEXITCODE -ne 0) { Stop-WithMessage 'Не удалось применить миграции. Проверьте MySQL, server\.env и что выполнен server\sql\schema.sql для новой базы.' }
Write-Host 'Проверьте, что служба MySQL запущена и server\.env подключается к нужной базе.' -ForegroundColor Yellow
Write-Host 'Для существующей базы НЕ запускайте schema.sql повторно: это может повредить текущую структуру или данные.' -ForegroundColor Yellow
$seed = Read-Host 'Запустить npm run seed для создания демо-данных? Для существующей базы рекомендуется Н (Д/Н)'
if ($seed -match '^(д|да|y|yes)$') {
  & npm.cmd run seed
  if ($LASTEXITCODE -ne 0) {
    Write-Host 'Не удалось создать демо-данные. Проверьте MySQL и параметры server\.env.' -ForegroundColor Red
    Read-Host 'Нажмите Enter для выхода'
    exit 1
  }
}

Write-Host ''
Write-Host 'Запускаю сервер и интерфейс. Не закрывайте это окно.' -ForegroundColor Green
Write-Host 'После запуска откройте http://localhost:5173' -ForegroundColor Green
Write-Host 'Для остановки нажмите Ctrl+C.'
& npm.cmd run dev
$rc = $LASTEXITCODE
if ($rc -ne 0) {
  Write-Host "Приложение завершилось с кодом $rc." -ForegroundColor Red
  Read-Host 'Нажмите Enter для выхода'
}
exit $rc
