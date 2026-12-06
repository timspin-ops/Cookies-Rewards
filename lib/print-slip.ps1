$ErrorActionPreference = 'Stop'
if (-not $args[0] -or -not (Test-Path -LiteralPath $args[0])) {
  throw 'Missing slip payload JSON file.'
}

Add-Type -AssemblyName System.Drawing

$raw = Get-Content -LiteralPath $args[0] -Raw -Encoding UTF8
$data = $raw | ConvertFrom-Json

if (-not $data.printer) {
  throw 'No printer name provided.'
}

$pd = New-Object System.Drawing.Printing.PrintDocument
$pd.PrintController = New-Object System.Drawing.Printing.StandardPrintController
$pd.PrinterSettings.PrinterName = [string]$data.printer

if (-not $pd.PrinterSettings.IsValid) {
  $pd.Dispose()
  throw ("Printer not found or unavailable: " + [string]$data.printer)
}

$pd.add_PrintPage({
  param($sender, $e)
  $g = $e.Graphics
  $pageW = [Math]::Min([Math]::Max([int]$e.PageBounds.Width, 180), 280)
  $x = 4
  $w = $pageW - 8
  $y = 6

  $fTitle = New-Object System.Drawing.Font('Consolas', 11, [System.Drawing.FontStyle]::Bold)
  $fSub = New-Object System.Drawing.Font('Consolas', 8.5)
  $fHead = New-Object System.Drawing.Font('Consolas', 10, [System.Drawing.FontStyle]::Bold)
  $fBody = New-Object System.Drawing.Font('Consolas', 9)
  $fBig = New-Object System.Drawing.Font('Consolas', 11, [System.Drawing.FontStyle]::Bold)
  $brush = [System.Drawing.Brushes]::Black
  $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::Black, 1)
  $pen.DashStyle = [System.Drawing.Drawing2D.DashStyle]::Dash

  $sfCenter = New-Object System.Drawing.StringFormat
  $sfCenter.Alignment = [System.Drawing.StringAlignment]::Center
  $sfLeft = New-Object System.Drawing.StringFormat
  $sfLeft.Alignment = [System.Drawing.StringAlignment]::Near
  $sfRight = New-Object System.Drawing.StringFormat
  $sfRight.Alignment = [System.Drawing.StringAlignment]::Far

  try {
    if ($data.title) {
      $g.DrawString([string]$data.title, $fTitle, $brush, (New-Object System.Drawing.RectangleF($x, $y, $w, 22)), $sfCenter)
      $y += 20
    }
    if ($data.subtitle) {
      $g.DrawString([string]$data.subtitle, $fSub, $brush, (New-Object System.Drawing.RectangleF($x, $y, $w, 16)), $sfCenter)
      $y += 16
    }
    if ($data.heading) {
      $g.DrawString([string]$data.heading, $fHead, $brush, (New-Object System.Drawing.RectangleF($x, $y, $w, 20)), $sfCenter)
      $y += 19
    }

    foreach ($line in $data.lines) {
      $t = [string]$line.type
      if ($t -eq 'hr') {
        $y += 3
        $g.DrawLine($pen, $x, $y, $x + $w, $y)
        $y += 5
      } elseif ($t -eq 'text') {
        $txt = [string]$line.text
        $sz = $g.MeasureString($txt, $fBody, $w)
        $h = [Math]::Max(16, [int][Math]::Ceiling($sz.Height))
        $g.DrawString($txt, $fBody, $brush, (New-Object System.Drawing.RectangleF($x, $y, $w, $h + 2)), $sfLeft)
        $y += $h
      } elseif ($t -eq 'center') {
        $txt = [string]$line.text
        $sz = $g.MeasureString($txt, $fBody, $w)
        $h = [Math]::Max(16, [int][Math]::Ceiling($sz.Height))
        $g.DrawString($txt, $fBody, $brush, (New-Object System.Drawing.RectangleF($x, $y, $w, $h + 2)), $sfCenter)
        $y += $h
      } elseif ($t -eq 'kv') {
        $g.DrawString([string]$line.label, $fBody, $brush, (New-Object System.Drawing.RectangleF($x, $y, $w, 18)), $sfLeft)
        $g.DrawString([string]$line.value, $fBody, $brush, (New-Object System.Drawing.RectangleF($x, $y, $w, 18)), $sfRight)
        $y += 16
      } elseif ($t -eq 'kv_big') {
        $g.DrawString([string]$line.label, $fBig, $brush, (New-Object System.Drawing.RectangleF($x, $y, $w, 24)), $sfLeft)
        $g.DrawString([string]$line.value, $fBig, $brush, (New-Object System.Drawing.RectangleF($x, $y, $w, 24)), $sfRight)
        $y += 22
      } elseif ($t -eq 'hero') {
        if ($line.label) {
          $g.DrawString([string]$line.label, $fTitle, $brush, (New-Object System.Drawing.RectangleF($x, $y, $w, 20)), $sfCenter)
          $y += 20
        }
        $val = [string]$line.value
        $fHero = $null
        foreach ($pt in @(24, 20, 16, 13)) {
          $cand = New-Object System.Drawing.Font('Consolas', $pt, [System.Drawing.FontStyle]::Bold)
          $sz = $g.MeasureString($val, $cand)
          if ($sz.Width -le $w -or $pt -eq 13) {
            $fHero = $cand
            break
          }
          $cand.Dispose()
        }
        $szH = $g.MeasureString($val, $fHero, $w)
        $hH = [Math]::Max(28, [int][Math]::Ceiling($szH.Height))
        $g.DrawString($val, $fHero, $brush, (New-Object System.Drawing.RectangleF($x, $y, $w, $hH + 4)), $sfCenter)
        $y += $hH + 4
        $fHero.Dispose()
      } elseif ($t -eq 'image') {
        $imgPath = [string]$line.path
        if ($imgPath -and (Test-Path -LiteralPath $imgPath)) {
          $srcImg = $null
          $bmp = $null
          $bg = $null
          try {
            $srcImg = [System.Drawing.Image]::FromFile($imgPath)
            $drawW = [Math]::Min($w - 8, [Math]::Max(80, [int]($w * 0.78)))
            $drawH = [Math]::Max(20, [int][Math]::Round($srcImg.Height * ($drawW / [double]$srcImg.Width)))
            $bmp = New-Object System.Drawing.Bitmap($drawW, $drawH)
            $bg = [System.Drawing.Graphics]::FromImage($bmp)
            $bg.Clear([System.Drawing.Color]::White)
            $bg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
            $bg.DrawImage($srcImg, 0, 0, $drawW, $drawH)
            $imgX = [int]($x + (($w - $drawW) / 2))
            $g.DrawImage($bmp, $imgX, $y, $drawW, $drawH)
            $y += $drawH + 6
          } finally {
            if ($bg) { $bg.Dispose() }
            if ($bmp) { $bmp.Dispose() }
            if ($srcImg) { $srcImg.Dispose() }
          }
        }
      }
    }
    $y += 18
    $g.DrawString(' ', $fBody, $brush, $x, $y)
  } finally {
    $fTitle.Dispose()
    $fSub.Dispose()
    $fHead.Dispose()
    $fBody.Dispose()
    $fBig.Dispose()
    $pen.Dispose()
    $sfCenter.Dispose()
    $sfLeft.Dispose()
    $sfRight.Dispose()
  }
  $e.HasMorePages = $false
})

try {
  $pd.Print()
} finally {
  $pd.Dispose()
}
