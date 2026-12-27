$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
$root=Split-Path $PSScriptRoot
$image=[Drawing.Image]::FromFile("$root\Brand\new-era.png")
$sizes=16,20,24,32,40,48,64,128,256
$icons=@()
foreach ($s in $sizes){
    $bmp=[Drawing.Bitmap]::new($s,$s)
    $g=[Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode=[Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode=[Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.DrawImage($image,0,0,$s,$s)
    $m=[IO.MemoryStream]::new()
    $bmp.Save($m,[Drawing.Imaging.ImageFormat]::Png)
    $icons+=,$m.ToArray()
    if($s -eq 128){[IO.File]::WriteAllBytes("$root\_internal\ui\favicon.png",$m.ToArray());[IO.File]::WriteAllBytes("$root\_internal\ui\img\mark.png",$m.ToArray())}
    $m.Dispose();$bmp.Dispose();$g.Dispose()
}
$image.Dispose()
$w=[IO.BinaryWriter]::new([IO.File]::Create("$root\Brand\new-era.ico"))
$w.Write([uint16]0);$w.Write([uint16]1);$w.Write([uint16]$icons.Count)
$offset=6+16*$icons.Count
for($i=0;$i -lt $icons.Count;$i++){
   $w.Write([byte]($sizes[$i]%256));$w.Write([byte]($sizes[$i]%256))
   $w.Write([uint16]0);$w.Write([uint16]1);$w.Write([uint16]32)
   $w.Write([uint32]$icons[$i].Length);$w.Write([uint32]$offset)
   $offset+=$icons[$i].Length
}
foreach($item in $icons){$w.Write([byte[]]$item)}
$w.Dispose()
