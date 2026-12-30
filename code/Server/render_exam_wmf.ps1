param([Parameter(Mandatory = $true)][string]$Directory)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

foreach ($file in Get-ChildItem -LiteralPath $Directory -Filter '*.wmf' -File) {
    $header = [System.IO.File]::ReadAllBytes($file.FullName)
    $unitsPerInch = [BitConverter]::ToUInt16($header, 14)
    $width = [BitConverter]::ToInt16($header, 10) - [BitConverter]::ToInt16($header, 6)
    $height = [BitConverter]::ToInt16($header, 12) - [BitConverter]::ToInt16($header, 8)
    $pixelWidth = [int][Math]::Max(1, [Math]::Round(384 * $width / $unitsPerInch))
    $pixelHeight = [int][Math]::Max(1, [Math]::Round(384 * $height / $unitsPerInch))

    # GDI+ preserves the glyph widths and positions in the MathType previews.
    $metafile = [System.Drawing.Imaging.Metafile]::new($file.FullName)
    $bitmap = [System.Drawing.Bitmap]::new($pixelWidth, $pixelHeight)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    try {
        $graphics.Clear([System.Drawing.Color]::White)
        $graphics.DrawImage($metafile, 0, 0, $pixelWidth, $pixelHeight)
        $target = [System.IO.Path]::ChangeExtension($file.FullName, '.png')
        $bitmap.Save($target, [System.Drawing.Imaging.ImageFormat]::Png)
    } finally {
        $graphics.Dispose()
        $bitmap.Dispose()
        $metafile.Dispose()
    }
}
