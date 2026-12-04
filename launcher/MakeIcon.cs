// Uygulama simgesini (icon.ico) üretir: kırmızı zemin üzerinde açık renk oynat üçgeni.
// build.ps1 tarafından, icon.ico yoksa derlenip çalıştırılır.

using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;

static class MakeIcon
{
    static readonly int[] Sizes = { 16, 20, 24, 32, 40, 48, 64, 256 };

    static int Main(string[] args)
    {
        if (args.Length < 1) { Console.Error.WriteLine("Kullanım: MakeIcon <çıktı.ico>"); return 1; }

        List<byte[]> images = new List<byte[]>();
        foreach (int size in Sizes)
        {
            using (Bitmap bmp = Render(size))
                images.Add(size >= 256 ? Png(bmp) : Dib(bmp));
        }

        using (FileStream fs = File.Create(args[0]))
        using (BinaryWriter w = new BinaryWriter(fs))
        {
            w.Write((short)0);
            w.Write((short)1);
            w.Write((short)Sizes.Length);
            int offset = 6 + 16 * Sizes.Length;
            for (int i = 0; i < Sizes.Length; i++)
            {
                byte dim = (byte)(Sizes[i] >= 256 ? 0 : Sizes[i]);
                w.Write(dim);
                w.Write(dim);
                w.Write((byte)0);
                w.Write((byte)0);
                w.Write((short)1);
                w.Write((short)32);
                w.Write(images[i].Length);
                w.Write(offset);
                offset += images[i].Length;
            }
            foreach (byte[] image in images) w.Write(image);
        }
        return 0;
    }

    static Bitmap Render(int s)
    {
        Bitmap bmp = new Bitmap(s, s, PixelFormat.Format32bppArgb);
        using (Graphics g = Graphics.FromImage(bmp))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            g.Clear(Color.Transparent);

            float pad = s * 0.03f;
            float side = s - 2 * pad;
            float d = side * 0.46f; // köşe yayı çapı
            RectangleF rect = new RectangleF(pad, pad, side, side);

            using (GraphicsPath tile = new GraphicsPath())
            {
                tile.AddArc(rect.X, rect.Y, d, d, 180, 90);
                tile.AddArc(rect.Right - d, rect.Y, d, d, 270, 90);
                tile.AddArc(rect.Right - d, rect.Bottom - d, d, d, 0, 90);
                tile.AddArc(rect.X, rect.Bottom - d, d, d, 90, 90);
                tile.CloseFigure();
                using (LinearGradientBrush fill = new LinearGradientBrush(rect,
                    Color.FromArgb(255, 0xE6, 0x0A, 0x42), Color.FromArgb(255, 0xC4, 0x00, 0x31), 55f))
                    g.FillPath(fill, tile);
            }

            // Oynat üçgeni (görsel denge için hafif sağa kaydırılır)
            float h = s * 0.42f;
            float w = h * 0.88f;
            float cx = s * 0.5f + s * 0.035f;
            float cy = s * 0.5f;
            PointF[] triangle =
            {
                new PointF(cx - w / 2, cy - h / 2),
                new PointF(cx + w / 2, cy),
                new PointF(cx - w / 2, cy + h / 2)
            };
            using (GraphicsPath play = new GraphicsPath())
            using (SolidBrush white = new SolidBrush(Color.FromArgb(255, 0xED, 0xED, 0xED)))
            using (Pen round = new Pen(Color.FromArgb(255, 0xED, 0xED, 0xED), Math.Max(1f, s * 0.05f)))
            {
                round.LineJoin = LineJoin.Round;
                play.AddPolygon(triangle);
                g.FillPath(white, play);
                if (s >= 32) g.DrawPath(round, play);
            }
        }
        return bmp;
    }

    static byte[] Png(Bitmap bmp)
    {
        using (MemoryStream ms = new MemoryStream())
        {
            bmp.Save(ms, ImageFormat.Png);
            return ms.ToArray();
        }
    }

    // ICO içindeki klasik biçim: BITMAPINFOHEADER + alttan üste BGRA pikseller + boş AND maskesi.
    static byte[] Dib(Bitmap bmp)
    {
        int s = bmp.Width;
        int maskStride = ((s + 31) / 32) * 4;
        using (MemoryStream ms = new MemoryStream())
        using (BinaryWriter w = new BinaryWriter(ms))
        {
            w.Write(40);
            w.Write(s);
            w.Write(s * 2);
            w.Write((short)1);
            w.Write((short)32);
            w.Write(0);
            w.Write(s * s * 4 + maskStride * s);
            w.Write(0);
            w.Write(0);
            w.Write(0);
            w.Write(0);
            for (int y = s - 1; y >= 0; y--)
            {
                for (int x = 0; x < s; x++)
                {
                    Color c = bmp.GetPixel(x, y);
                    w.Write(c.B);
                    w.Write(c.G);
                    w.Write(c.R);
                    w.Write(c.A);
                }
            }
            w.Write(new byte[maskStride * s]);
            w.Flush();
            return ms.ToArray();
        }
    }
}
