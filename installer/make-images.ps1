# Draws Atomiq Studio's installer artwork in the Graphiq style:
#   sidebar.bmp  164 x 314  welcome / finish pages (Graphite, accent glow)
#   header.bmp   150 x 57   top of the other pages (Porcelain)
#
# Usage: powershell -NoProfile -File installer/make-images.ps1

Add-Type -AssemblyName System.Drawing
$ErrorActionPreference = "Stop"

$accent = [System.Drawing.Color]::FromArgb(0x64, 0x57, 0xF0)
$accentHi = [System.Drawing.Color]::FromArgb(0x83, 0x79, 0xF4)
$accentLo = [System.Drawing.Color]::FromArgb(0x4F, 0x43, 0xD6)

function New-RoundedRect([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
    $p = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = $r * 2
    $p.AddArc($x, $y, $d, $d, 180, 90)
    $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
    $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
    $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
    $p.CloseFigure()
    $p
}

# The app glyph, as in public/app-icon.svg: a lit accent tile, a database
# cylinder and an orbit around it (the atomic commit). Drawn on a 512 grid.
function Draw-Glyph($g, [float]$x, [float]$y, [float]$size) {
    $s = $size / 512
    function P([float]$v) { $v * $s }
    $tile = New-RoundedRect ($x + (P 24)) ($y + (P 24)) (P 464) (P 464) (P 112)
    $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
        (New-Object System.Drawing.PointF($x, $y)),
        (New-Object System.Drawing.PointF($x, ($y + $size))),
        [System.Drawing.Color]::FromArgb(0x7B, 0x70, 0xFF), [System.Drawing.Color]::FromArgb(0x4A, 0x3B, 0xD6))
    $g.FillPath($brush, $tile)
    $white = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
    $line = [System.Drawing.Color]::FromArgb(0x5B, 0x4D, 0xE8)
    # Cylinder: body, bottom curve, top.
    $body = New-Object System.Drawing.Drawing2D.GraphicsPath
    $body.AddLine(($x + (P 156)), ($y + (P 178)), ($x + (P 156)), ($y + (P 334)))
    $body.AddArc(($x + (P 156)), ($y + (P 288)), (P 200), (P 92), 180, -180)
    $body.AddLine(($x + (P 356)), ($y + (P 334)), ($x + (P 356)), ($y + (P 178)))
    $body.CloseFigure()
    $g.FillPath((New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(0xEE, 0xEC, 0xFF))), $body)
    $pen = New-Object System.Drawing.Pen($line, [Math]::Max(1, (P 14)))
    $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    $g.DrawArc($pen, ($x + (P 156)), ($y + (P 210)), (P 200), (P 92), 0, 180)
    $g.FillEllipse($white, ($x + (P 156)), ($y + (P 132)), (P 200), (P 92))
    # Orbit, tilted, and the electron.
    $state = $g.Save()
    $g.TranslateTransform(($x + (P 256)), ($y + (P 262)))
    $g.RotateTransform(-24)
    $orbit = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(230, 255, 255, 255), [Math]::Max(1, (P 14)))
    $g.DrawEllipse($orbit, (-(P 196)), (-(P 74)), (P 392), (P 148))
    $g.Restore($state)
    $g.FillEllipse($white, ($x + (P 398)), ($y + (P 156)), (P 44), (P 44))
}

function Save-Bmp($bitmap, $path) {
    # NSIS wants plain 24-bit bitmaps.
    $flat = New-Object System.Drawing.Bitmap($bitmap.Width, $bitmap.Height, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    $g = [System.Drawing.Graphics]::FromImage($flat)
    $g.DrawImage($bitmap, 0, 0, $bitmap.Width, $bitmap.Height)
    $g.Dispose()
    $flat.Save($path, [System.Drawing.Imaging.ImageFormat]::Bmp)
    $flat.Dispose()
}

function New-Canvas($w, $h) {
    $bmp = New-Object System.Drawing.Bitmap($w, $h)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    @($bmp, $g)
}

# ----- Sidebar -----
$bmp, $g = New-Canvas 164 314
$g.Clear([System.Drawing.Color]::FromArgb(0x0D, 0x0E, 0x11))
# Accent glow from the top right, like the app's background.
$glow = New-Object System.Drawing.Drawing2D.GraphicsPath
$glow.AddEllipse(20, -150, 260, 300)
$glowBrush = New-Object System.Drawing.Drawing2D.PathGradientBrush($glow)
$glowBrush.CenterColor = [System.Drawing.Color]::FromArgb(70, $accent)
$glowBrush.SurroundColors = @([System.Drawing.Color]::FromArgb(0, $accent))
$g.FillPath($glowBrush, $glow)
Draw-Glyph $g 24 40 56
$white = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(0xF1, 0xF2, 0xF4))
$muted = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(0xAE, 0xB3, 0xBD))
$faint = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(0x8A, 0x90, 0x9B))
$g.DrawString("Atomiq Studio", (New-Object System.Drawing.Font("Segoe UI Semibold", 15)), $white, 20, 110)
$g.DrawString("A fast, professional`ndatabase client.", (New-Object System.Drawing.Font("Segoe UI", 9.5)), $muted, 21, 142)
# The engines it speaks, as small chips along the bottom.
$chipFont = New-Object System.Drawing.Font("Consolas", 6.5)
$chipPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(0x2A, 0x2D, 0x35))
$px = 20; $py = 232
foreach ($label in @("Ma", "My", "Pg", "Ms", "Lt", "Dk")) {
    $r = New-RoundedRect $px $py 20 16 4
    $g.FillPath((New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(0x17, 0x19, 0x1E))), $r)
    $g.DrawPath($chipPen, $r)
    $g.DrawString($label, $chipFont, $muted, ($px + 3), ($py + 2.5))
    $px += 22
}
$g.DrawString("MariaDB · MySQL · PostgreSQL`nSQL Server · SQLite · DuckDB", (New-Object System.Drawing.Font("Segoe UI", 7)), $faint, 20, 256)
$g.Dispose()
Save-Bmp $bmp (Join-Path $PSScriptRoot "sidebar.bmp")
$bmp.Dispose()

# ----- Header -----
$bmp, $g = New-Canvas 150 57
$g.Clear([System.Drawing.Color]::White)
Draw-Glyph $g 104 10 36
$g.Dispose()
Save-Bmp $bmp (Join-Path $PSScriptRoot "header.bmp")
$bmp.Dispose()

Write-Host "Wrote sidebar.bmp and header.bmp"
