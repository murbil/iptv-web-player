// Redbul IPTV Player başlatıcısı — tek .exe.
//
// Çalışınca:
//   1. Gömülü uygulamayı (server.js, public, node_modules) %LOCALAPPDATA%\IPTVPlayer\app içine açar.
//   2. GitHub'daki son sürüme bakar; daha yenisi varsa uygulama paketini indirip kurar.
//   3. Node.js ve ffmpeg/ffprobe bilgisayarda yoksa taşınabilir sürümlerini
//      %LOCALAPPDATA%\IPTVPlayer\runtime içine indirir (SHA-256 ile doğrulanır, sisteme kurulmaz).
//   4. Sunucuyu gizli başlatır, portu çıktıdan okur ve varsayılan tarayıcıyı açar.
//   5. Saat yanındaki simgeden "Çıkış" seçilince sunucuyu durdurur.
//
// Klasörler (%LOCALAPPDATA%\IPTVPlayer):
//   app\      kod; güncellemede bütünüyle değiştirilir
//   data\     kullanıcının verisi (servers.json, M3U ve HLS önbelleği); güncellemeler dokunmaz
//   runtime\  indirilen Node.js / ffmpeg
//
// Derleme: launcher\build.ps1  (Windows'la gelen .NET Framework derleyicisi, C# 5)
//
// Test/otomasyon için:
//   --no-browser                   tarayıcıyı açma
//   --quit                         çalışan kopyayı kapat
//   IPTVPLAYER_HOME=<klasör>       ana klasörü değiştir
//   IPTVPLAYER_FORCE_DOWNLOAD=1    sistemdeki Node/ffmpeg'i yok say, indirme yolunu çalıştır
//   IPTVPLAYER_NO_UPDATE=1         güncelleme denetimini atla
//   IPTVPLAYER_UPDATE_URL=<adres>  güncellemeyi başka bir adresten al (version.txt ve app.zip)

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

namespace IptvPlayerLauncher
{
    static class Config
    {
        public const string AppTitle = "Redbul IPTV Player";

        // server.js fs.rmSync vb. kullanıyor; bundan eski bir Node bulunursa taşınabilir sürüm indirilir.
        public const int NodeMinMajor = 18;

        // Sabitlenmiş resmi sürümler. Özetler yayıncının kendi listesinden alınmıştır:
        //   https://nodejs.org/dist/v24.23.0/SHASUMS256.txt
        //   https://github.com/GyanD/codexffmpeg/releases/tag/9.1  (ffmpeg.org'un bağlantı verdiği gyan.dev derlemesi)
        public const string NodeZipUrl = "https://nodejs.org/dist/v24.23.0/node-v24.23.0-win-x64.zip";
        public const string NodeZipSha256 = "7f8cb5585b380e593928948c25f94dedea987f5f5a8d51fbbf3b2a1511cc8772";

        public static Source[] NodeSources()
        {
            return new Source[] { new Source(NodeZipUrl, NodeZipSha256) };
        }

        // ffmpeg: aynı dosyalar iki sunucuda (GitHub ve gyan.dev) ve iki biçimde bulunur.
        // 7z 35 MB, zip 114 MB; başlatıcı hızlarını ölçüp tahmini süresi en kısa olanı indirir,
        // başarısız olursa sıradakine geçer. 7z, Windows'un tar.exe'si açabiliyorsa kullanılır.
        public const string FfmpegRoot = "ffmpeg-9.1-essentials_build";
        const string Ffmpeg7zSha256 = "835b9a733445ba7a56a37a26cf7bde84e2f3ce7da2a8ec984276bb2abb1b922c";
        const string FfmpegZipSha256 = "b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd";

        public static Source[] FfmpegSources()
        {
            return new Source[]
            {
                new Source("https://github.com/GyanD/codexffmpeg/releases/download/9.1/" + FfmpegRoot + ".7z", Ffmpeg7zSha256),
                new Source("https://www.gyan.dev/ffmpeg/builds/packages/" + FfmpegRoot + ".7z", Ffmpeg7zSha256),
                new Source("https://github.com/GyanD/codexffmpeg/releases/download/9.1/" + FfmpegRoot + ".zip", FfmpegZipSha256),
                new Source("https://www.gyan.dev/ffmpeg/builds/packages/" + FfmpegRoot + ".zip", FfmpegZipSha256)
            };
        }

        // Güncellemeler: depoya her gönderimde GitHub Actions yeni bir sürüm yayınlar
        // (.github/workflows/release.yml). Buradan version.txt ve app.zip okunur.
        public const string UpdateBaseUrl = "https://github.com/murbil/iptv-web-player/releases/latest/download/";

        public const int ServerStartTimeoutMs = 120000;
    }

    static class Paths
    {
        public static readonly string Home = ResolveHome();

        static string ResolveHome()
        {
            string env = Environment.GetEnvironmentVariable("IPTVPLAYER_HOME");
            if (!string.IsNullOrEmpty(env)) return Path.GetFullPath(env);
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "IPTVPlayer");
        }

        public static string App { get { return Path.Combine(Home, "app"); } }
        public static string Data { get { return Path.Combine(Home, "data"); } }
        public static string Runtime { get { return Path.Combine(Home, "runtime"); } }
        public static string NodeDir { get { return Path.Combine(Runtime, "node"); } }
        public static string FfmpegDir { get { return Path.Combine(Runtime, "ffmpeg"); } }
        public static string LogFile { get { return Path.Combine(Home, "launcher.log"); } }
        public static string PortFile { get { return Path.Combine(Home, "port.txt"); } }
        public static string HintFile { get { return Path.Combine(Home, ".tray-hint-shown"); } }
    }

    static class Log
    {
        const long MaxBytes = 4 * 1024 * 1024;
        static readonly object Gate = new object();
        static readonly Queue<string> Recent = new Queue<string>();
        static StreamWriter writer;
        static long written;

        public static void Write(string line)
        {
            lock (Gate)
            {
                Recent.Enqueue(line);
                while (Recent.Count > 12) Recent.Dequeue();
                try
                {
                    if (writer == null || written > MaxBytes) Open();
                    string text = DateTime.Now.ToString("HH:mm:ss") + " " + line;
                    writer.WriteLine(text);
                    written += text.Length + 2;
                }
                catch (Exception) { }
            }
        }

        public static string Tail()
        {
            lock (Gate) { return string.Join(Environment.NewLine, Recent.ToArray()); }
        }

        static void Open()
        {
            if (writer != null) writer.Dispose();
            Directory.CreateDirectory(Paths.Home);
            FileStream fs = new FileStream(Paths.LogFile, FileMode.Create, FileAccess.Write, FileShare.ReadWrite);
            writer = new StreamWriter(fs, new UTF8Encoding(false));
            writer.AutoFlush = true;
            written = 0;
        }
    }

    static class Native
    {
        [DllImport("user32.dll")]
        public static extern bool SetProcessDPIAware();

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern IntPtr CreateJobObject(IntPtr attributes, string name);

        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool SetInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint length);

        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool TerminateJobObject(IntPtr job, uint exitCode);

        [StructLayout(LayoutKind.Sequential)]
        struct JOBOBJECT_BASIC_LIMIT_INFORMATION
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        struct IO_COUNTERS
        {
            public ulong ReadOperationCount;
            public ulong WriteOperationCount;
            public ulong OtherOperationCount;
            public ulong ReadTransferCount;
            public ulong WriteTransferCount;
            public ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
            public IO_COUNTERS IoInfo;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }

        const int JobObjectExtendedLimitInformation = 9;
        const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;

        // Başlatıcı nasıl kapanırsa kapansın (çökme dahil) sunucu ve onun başlattığı
        // ffmpeg süreçleri de kapansın diye süreç bir "job" nesnesine bağlanır.
        public static IntPtr CreateKillOnCloseJob()
        {
            IntPtr job = CreateJobObject(IntPtr.Zero, null);
            if (job == IntPtr.Zero) return IntPtr.Zero;

            JOBOBJECT_EXTENDED_LIMIT_INFORMATION info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            int size = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
            IntPtr mem = Marshal.AllocHGlobal(size);
            try
            {
                Marshal.StructureToPtr(info, mem, false);
                if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, mem, (uint)size)) return IntPtr.Zero;
            }
            finally { Marshal.FreeHGlobal(mem); }
            return job;
        }

        public static bool Assign(IntPtr job, Process process)
        {
            return job != IntPtr.Zero && AssignProcessToJobObject(job, process.Handle);
        }
    }

    delegate void ProgressFn(string status, long done, long total);

    static class Util
    {
        public static string Hex(byte[] bytes)
        {
            StringBuilder sb = new StringBuilder(bytes.Length * 2);
            foreach (byte b in bytes) sb.Append(b.ToString("x2"));
            return sb.ToString();
        }

        public static string Sha256Hex(byte[] data)
        {
            using (SHA256 sha = SHA256.Create()) return Hex(sha.ComputeHash(data));
        }

        public static string FindOnPath(string exeName)
        {
            string path = Environment.GetEnvironmentVariable("PATH") ?? "";
            foreach (string raw in path.Split(';'))
            {
                string dir = raw.Trim().Trim('"');
                if (dir.Length == 0) continue;
                try
                {
                    string full = Path.Combine(Environment.ExpandEnvironmentVariables(dir), exeName);
                    if (File.Exists(full)) return full;
                }
                catch (Exception) { }
            }
            return null;
        }
    }

    // Uygulama paketi (app.zip): server.js, public, node_modules ve sürüm numarasını taşıyan build.txt.
    // Aynı paket hem .exe'nin içine gömülüdür hem de GitHub sürümlerinde yayınlanır.
    static class AppFiles
    {
        const string StampName = ".package-sha256";

        // Kurulu paketin sürümü: sayı (GitHub derlemesi), "dev" (yerel derleme) ya da kurulu değilse null.
        public static string InstalledBuild()
        {
            try
            {
                string file = Path.Combine(Paths.App, "build.txt");
                if (File.Exists(file) && File.Exists(Path.Combine(Paths.App, "server.js")))
                    return File.ReadAllText(file).Trim();
            }
            catch (Exception) { }
            return null;
        }

        public static bool IsNumbered(string build, out int number)
        {
            number = 0;
            return build != null && int.TryParse(build, out number) && number >= 0;
        }

        // Gömülü paketi gerekiyorsa kurar: ilk çalıştırma ya da .exe kurulu olandan yeniyse.
        public static void EnsureInstalled()
        {
            byte[] zip = ReadEmbedded();
            string embedded = ReadBuild(zip);
            string installed = InstalledBuild();

            int embeddedNumber, installedNumber;
            bool install;
            if (installed == null) install = true;
            else if (!IsNumbered(embedded, out embeddedNumber)) install = ReadStamp() != Util.Sha256Hex(zip); // yerel derleme: her zaman kendi içeriği
            else if (!IsNumbered(installed, out installedNumber)) install = true;
            else install = embeddedNumber > installedNumber;

            if (!install) return;
            Log.Write("Gömülü uygulama kuruluyor (sürüm " + embedded + "): " + Paths.App);
            Install(zip);
        }

        // Paketi önce yan klasöre açar, sonra app klasörüyle yer değiştirir; yarım kalan kurulum app'i bozmaz.
        public static void Install(byte[] zip)
        {
            string staging = Paths.App + ".new";
            string old = Paths.App + ".old";
            DeleteDir(staging);
            Directory.CreateDirectory(staging);

            string root = Path.GetFullPath(staging).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            using (ZipArchive archive = new ZipArchive(new MemoryStream(zip), ZipArchiveMode.Read))
            {
                foreach (ZipArchiveEntry entry in archive.Entries)
                {
                    string name = entry.FullName.Replace('\\', '/');
                    if (name.Length == 0 || name.EndsWith("/")) continue;

                    string target = Path.GetFullPath(Path.Combine(root, name.Replace('/', Path.DirectorySeparatorChar)));
                    if (!target.StartsWith(root, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException("Paket içinde geçersiz yol: " + name);

                    Directory.CreateDirectory(Path.GetDirectoryName(target));
                    using (Stream source = entry.Open())
                    using (FileStream dest = File.Create(target))
                        source.CopyTo(dest);
                }
            }
            if (!File.Exists(Path.Combine(staging, "server.js")) || !File.Exists(Path.Combine(staging, "build.txt")))
                throw new InvalidDataException("Uygulama paketi geçersiz.");
            File.WriteAllText(Path.Combine(staging, StampName), Util.Sha256Hex(zip));

            DeleteDir(old);
            if (Directory.Exists(Paths.App)) MoveDir(Paths.App, old);
            try
            {
                MoveDir(staging, Paths.App);
            }
            catch (Exception)
            {
                if (Directory.Exists(old) && !Directory.Exists(Paths.App)) Directory.Move(old, Paths.App);
                throw;
            }
            try { DeleteDir(old); } catch (Exception) { }
        }

        // Yeni yazılan dosyaları virüs tarayıcı kısa süre açık tutabilir; taşıma birkaç kez denenir.
        static void MoveDir(string from, string to)
        {
            for (int attempt = 1; ; attempt++)
            {
                try
                {
                    Directory.Move(from, to);
                    return;
                }
                catch (IOException)
                {
                    if (attempt >= 10) throw;
                }
                catch (UnauthorizedAccessException)
                {
                    if (attempt >= 10) throw;
                }
                Thread.Sleep(300);
            }
        }

        public static string ReadBuild(byte[] zip)
        {
            using (ZipArchive archive = new ZipArchive(new MemoryStream(zip), ZipArchiveMode.Read))
            {
                ZipArchiveEntry entry = archive.GetEntry("build.txt");
                if (entry == null) return "dev";
                using (StreamReader reader = new StreamReader(entry.Open())) return reader.ReadToEnd().Trim();
            }
        }

        static byte[] ReadEmbedded()
        {
            using (Stream res = Assembly.GetExecutingAssembly().GetManifestResourceStream("app.zip"))
            {
                if (res == null) throw new InvalidOperationException("Gömülü uygulama paketi bulunamadı.");
                using (MemoryStream ms = new MemoryStream())
                {
                    res.CopyTo(ms);
                    return ms.ToArray();
                }
            }
        }

        static string ReadStamp()
        {
            try { return File.ReadAllText(Path.Combine(Paths.App, StampName)).Trim(); }
            catch (Exception) { return ""; }
        }

        static void DeleteDir(string dir)
        {
            if (Directory.Exists(dir)) Directory.Delete(dir, true);
        }
    }

    // GitHub'daki son sürümü denetler. Her hata sessizce geçilir: internet yoksa kurulu sürüm açılır.
    static class Updater
    {
        public static void TryUpdate()
        {
            if (Environment.GetEnvironmentVariable("IPTVPLAYER_NO_UPDATE") == "1") return;

            int installed;
            if (!AppFiles.IsNumbered(AppFiles.InstalledBuild(), out installed))
            {
                Log.Write("Yerel derleme: güncelleme denetlenmiyor.");
                return;
            }

            string baseUrl = Environment.GetEnvironmentVariable("IPTVPLAYER_UPDATE_URL");
            if (string.IsNullOrEmpty(baseUrl)) baseUrl = Config.UpdateBaseUrl;
            if (!baseUrl.EndsWith("/")) baseUrl += "/";

            try
            {
                string text = Encoding.UTF8.GetString(Get(baseUrl + "version.txt", 8000, 64 * 1024));
                string buildText = Field(text, "build");
                string sha256 = Field(text, "sha256");
                int remote;
                if (sha256 == null || !int.TryParse(buildText, out remote))
                    throw new InvalidDataException("version.txt okunamadı.");

                if (remote <= installed)
                {
                    Log.Write("Uygulama güncel (sürüm " + installed + ").");
                    return;
                }

                Log.Write("Yeni sürüm bulundu: " + installed + " → " + remote);
                byte[] zip = Get(baseUrl + "app.zip", 30000, 64 * 1024 * 1024);
                if (!string.Equals(Util.Sha256Hex(zip), sha256, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("Güncelleme paketi doğrulanamadı (SHA-256 uyuşmuyor).");
                if (AppFiles.ReadBuild(zip) != remote.ToString())
                    throw new InvalidDataException("Güncelleme paketinin sürümü version.txt ile uyuşmuyor.");

                AppFiles.Install(zip);
                Log.Write("Güncellendi: sürüm " + remote);
            }
            catch (Exception ex)
            {
                Log.Write("Güncelleme atlandı: " + ex.Message);
            }
        }

        static string Field(string text, string key)
        {
            foreach (string raw in text.Split('\n'))
            {
                string line = raw.Trim();
                if (line.StartsWith(key + "=", StringComparison.OrdinalIgnoreCase))
                    return line.Substring(key.Length + 1).Trim();
            }
            return null;
        }

        static byte[] Get(string url, int timeoutMs, int maxBytes)
        {
            HttpWebRequest request = (HttpWebRequest)WebRequest.Create(url);
            request.UserAgent = "IPTVPlayerLauncher/1.0";
            request.Timeout = timeoutMs;
            request.ReadWriteTimeout = timeoutMs;
            using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
            using (Stream source = response.GetResponseStream())
            using (MemoryStream buffer = new MemoryStream())
            {
                byte[] chunk = new byte[64 * 1024];
                int read;
                while ((read = source.Read(chunk, 0, chunk.Length)) > 0)
                {
                    buffer.Write(chunk, 0, read);
                    if (buffer.Length > maxBytes) throw new InvalidDataException("Yanıt beklenenden büyük: " + url);
                }
                return buffer.ToArray();
            }
        }
    }

    // Bir indirme kaynağı. Aynı dosya birden fazla sunucuda bulunabilir; özet hepsi için doğrulanır.
    class Source
    {
        public readonly string Url;
        public readonly string Sha256;
        public readonly bool SevenZip;
        public long Size;      // bayt (ölçümde öğrenilir)
        public double Speed;   // bayt/sn, tek bağlantı (ölçümde öğrenilir)
        public bool Ranges;    // sunucu parça parça indirmeyi destekliyor mu

        public Source(string url, string sha256)
        {
            Url = url;
            Sha256 = sha256;
            SevenZip = url.EndsWith(".7z", StringComparison.OrdinalIgnoreCase);
        }

        // Tahmini indirme süresi: küçük dosya + hızlı sunucu kazanır.
        public double Eta { get { return Speed > 0 && Size > 0 ? Size / Speed : double.MaxValue; } }
    }

    // Hız ölçümü ve çok bağlantılı indirme. Bazı ağlarda sunucular bağlantı başına hızı kısıtlar
    // (ör. GitHub ~100 KB/sn); dosya parçalara bölünüp aynı anda indirilince hız bağlantı sayısıyla artar.
    static class Downloader
    {
        const int Connections = 16;
        const int SegmentSize = 2 * 1024 * 1024;
        const int ProbeBytes = 1024 * 1024;

        static HttpWebRequest Create(string url, int timeoutMs)
        {
            HttpWebRequest request = (HttpWebRequest)WebRequest.Create(url);
            request.UserAgent = "IPTVPlayerLauncher/1.0";
            request.Timeout = timeoutMs;
            request.ReadWriteTimeout = timeoutMs;
            return request;
        }

        // Her kaynaktan aynı anda ilk 1 MB'ı indirerek hız ve dosya boyutunu ölçer.
        public static void Probe(Source[] sources)
        {
            List<Thread> threads = new List<Thread>();
            foreach (Source source in sources)
            {
                Source s = source;
                Thread t = new Thread(delegate() { ProbeOne(s); });
                t.IsBackground = true;
                t.Start();
                threads.Add(t);
            }
            // Yanıt vermeyen kaynak beklenmez: ölçüm toplam 6 saniyede biter, geç kalan en sona sıralanır.
            Stopwatch watch = Stopwatch.StartNew();
            foreach (Thread t in threads) t.Join((int)Math.Max(1, 6000 - watch.ElapsedMilliseconds));
        }

        static void ProbeOne(Source s)
        {
            HttpWebRequest request = null;
            try
            {
                request = Create(s.Url, 8000);
                request.AddRange(0L, (long)ProbeBytes - 1);
                Stopwatch watch = Stopwatch.StartNew();
                using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
                using (Stream stream = response.GetResponseStream())
                {
                    bool ranges = response.StatusCode == HttpStatusCode.PartialContent;
                    long size = response.ContentLength;
                    string contentRange = response.Headers["Content-Range"]; // "bytes 0-1048575/36700000"
                    if (ranges && contentRange != null)
                        long.TryParse(contentRange.Substring(contentRange.LastIndexOf('/') + 1), out size);

                    byte[] buffer = new byte[32 * 1024];
                    long got = 0;
                    int read;
                    while (got < ProbeBytes && watch.ElapsedMilliseconds < 5000 && (read = stream.Read(buffer, 0, buffer.Length)) > 0)
                        got += read;

                    s.Size = size;
                    s.Ranges = ranges;
                    s.Speed = got / Math.Max(0.05, watch.Elapsed.TotalSeconds);
                    request.Abort(); // kalan veriyi beklemeden bağlantıyı bırak
                }
            }
            catch (Exception) { }
            finally
            {
                if (request != null) try { request.Abort(); } catch (Exception) { }
            }
        }

        // Dosyayı indirir ve SHA-256 özetini doğrular.
        public static void Fetch(Source s, string dest, string status, ProgressFn progress)
        {
            Log.Write("İndiriliyor: " + s.Url);
            string part = dest + ".part";
            Stopwatch watch = Stopwatch.StartNew();
            if (s.Ranges && s.Size > SegmentSize) Segmented(s, part, status, progress);
            else Single(s, part, status, progress);

            string actual;
            using (FileStream fs = File.OpenRead(part))
            using (SHA256 sha = SHA256.Create())
                actual = Util.Hex(sha.ComputeHash(fs));
            if (!string.Equals(actual, s.Sha256, StringComparison.OrdinalIgnoreCase))
            {
                File.Delete(part);
                throw new InvalidDataException("İndirilen dosya doğrulanamadı (SHA-256 uyuşmuyor).");
            }

            long bytes = new FileInfo(part).Length;
            Log.Write(string.Format("İndirildi: {0:0.0} MB, {1:0.0} sn ({2:0} KB/sn)",
                bytes / 1048576.0, watch.Elapsed.TotalSeconds, bytes / 1024.0 / Math.Max(0.1, watch.Elapsed.TotalSeconds)));
            if (File.Exists(dest)) File.Delete(dest);
            File.Move(part, dest);
        }

        static void Segmented(Source s, string part, string status, ProgressFn progress)
        {
            long size = s.Size;
            int count = (int)((size + SegmentSize - 1) / SegmentSize);
            int next = -1;
            long done = 0;
            Exception error = null;
            object gate = new object();

            using (FileStream file = new FileStream(part, FileMode.Create, FileAccess.Write, FileShare.None))
            {
                file.SetLength(size);

                ThreadStart work = delegate()
                {
                    byte[] buffer = new byte[64 * 1024];
                    while (error == null)
                    {
                        int index = Interlocked.Increment(ref next);
                        if (index >= count) return;
                        long from = (long)index * SegmentSize;
                        long to = Math.Min(size, from + SegmentSize) - 1;

                        for (int attempt = 1; ; attempt++)
                        {
                            long pos = from;
                            HttpWebRequest request = null;
                            try
                            {
                                request = Create(s.Url, 20000);
                                request.AddRange(from, to);
                                using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
                                using (Stream stream = response.GetResponseStream())
                                {
                                    if (response.StatusCode != HttpStatusCode.PartialContent)
                                        throw new IOException("Sunucu parçalı indirmeyi reddetti.");
                                    int read;
                                    while (pos <= to && (read = stream.Read(buffer, 0, (int)Math.Min(buffer.Length, to - pos + 1))) > 0)
                                    {
                                        lock (gate)
                                        {
                                            file.Position = pos;
                                            file.Write(buffer, 0, read);
                                        }
                                        pos += read;
                                        Interlocked.Add(ref done, read);
                                    }
                                }
                                if (pos <= to) throw new IOException("Bağlantı erken kesildi.");
                                break;
                            }
                            catch (Exception ex)
                            {
                                Interlocked.Add(ref done, from - pos); // bu parçanın sayılan baytlarını geri al
                                if (request != null) try { request.Abort(); } catch (Exception) { }
                                if (attempt >= 4) { error = ex; return; }
                                Thread.Sleep(500 * attempt);
                            }
                        }
                    }
                };

                List<Thread> threads = new List<Thread>();
                for (int i = 0; i < Math.Min(Connections, count); i++)
                {
                    Thread t = new Thread(work);
                    t.IsBackground = true;
                    t.Start();
                    threads.Add(t);
                }

                bool running = true;
                while (running)
                {
                    running = false;
                    foreach (Thread t in threads) if (t.IsAlive) { running = true; break; }
                    progress(status, Interlocked.Read(ref done), size);
                    if (running) Thread.Sleep(150);
                }
            }
            if (error != null) throw new IOException("İndirme yarıda kesildi: " + error.Message, error);
        }

        static void Single(Source s, string part, string status, ProgressFn progress)
        {
            progress(status, 0, 0);
            HttpWebRequest request = Create(s.Url, 30000);
            using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
            using (Stream source = response.GetResponseStream())
            using (FileStream target = File.Create(part))
            {
                long total = response.ContentLength;
                long done = 0;
                byte[] buffer = new byte[128 * 1024];
                Stopwatch sinceReport = Stopwatch.StartNew();
                int read;
                while ((read = source.Read(buffer, 0, buffer.Length)) > 0)
                {
                    target.Write(buffer, 0, read);
                    done += read;
                    if (sinceReport.ElapsedMilliseconds >= 100)
                    {
                        progress(status, done, total);
                        sinceReport.Restart();
                    }
                }
                progress(status, done, total);
            }
        }
    }

    // Node.js ve ffmpeg'in bulunması / indirilmesi
    static class Runtime
    {
        static readonly Regex NodeEntry = new Regex(@"^[^/]+/node\.exe$", RegexOptions.IgnoreCase);
        static readonly Regex FfmpegEntry = new Regex(@"^[^/]+/bin/(ffmpeg|ffprobe)\.exe$", RegexOptions.IgnoreCase);

        public static string FindNode(bool ignoreSystem)
        {
            string local = Path.Combine(Paths.NodeDir, "node.exe");
            if (File.Exists(local)) return local;
            if (ignoreSystem) return null;

            string system = Util.FindOnPath("node.exe");
            if (system == null) return null;

            // Sürüm dosyanın kendi bilgisinden okunur; denetim için ayrıca süreç başlatılmaz
            // (güvenlik yazılımları tanımadıkları bir programın art arda süreç açmasını bekletebiliyor).
            int major = 0;
            try { major = FileVersionInfo.GetVersionInfo(system).FileMajorPart; } catch (Exception) { }
            Log.Write("Sistemde Node bulundu: " + system + " (v" + major + ")");
            return major == 0 || major >= Config.NodeMinMajor ? system : null;
        }

        // Dönen değer: PATH'e eklenecek klasör; sistemdeki kullanılacaksa "", bulunamadıysa null.
        public static string FindFfmpegDir(bool ignoreSystem)
        {
            if (File.Exists(Path.Combine(Paths.FfmpegDir, "ffmpeg.exe")) &&
                File.Exists(Path.Combine(Paths.FfmpegDir, "ffprobe.exe")))
                return Paths.FfmpegDir;
            if (ignoreSystem) return null;

            string ffmpeg = Util.FindOnPath("ffmpeg.exe");
            string ffprobe = Util.FindOnPath("ffprobe.exe");
            if (ffmpeg == null || ffprobe == null) return null;
            Log.Write("Sistemde ffmpeg bulundu: " + ffmpeg);
            return "";
        }

        public static string InstallNode(ProgressFn progress)
        {
            Directory.CreateDirectory(Paths.NodeDir);
            InstallFromBest(Config.NodeSources(), "Node.js", "node", progress, delegate(Source source, string file)
            {
                ExtractMatching(file, Paths.NodeDir, NodeEntry, 1);
            });
            return Path.Combine(Paths.NodeDir, "node.exe");
        }

        public static string InstallFfmpeg(ProgressFn progress)
        {
            Directory.CreateDirectory(Paths.FfmpegDir);
            InstallFromBest(Config.FfmpegSources(), "ffmpeg", "ffmpeg", progress, delegate(Source source, string file)
            {
                if (source.SevenZip)
                    Extract7z(file, Paths.FfmpegDir, new string[] { Config.FfmpegRoot + "/bin/ffmpeg.exe", Config.FfmpegRoot + "/bin/ffprobe.exe" });
                else
                    ExtractMatching(file, Paths.FfmpegDir, FfmpegEntry, 2);
            });
            return Paths.FfmpegDir;
        }

        // Kaynakların hızını ölçer, tahmini süresi en kısa olandan başlayarak dener.
        // Biri başarısız olursa (bağlantı, doğrulama, açma) sıradaki kaynağa geçer.
        static void InstallFromBest(Source[] sources, string label, string fileName, ProgressFn progress, Action<Source, string> extract)
        {
            Directory.CreateDirectory(Paths.Runtime);
            progress(label + ": en hızlı kaynak seçiliyor…", 0, 0);
            Downloader.Probe(sources);
            Array.Sort(sources, delegate(Source x, Source y) { return x.Eta.CompareTo(y.Eta); });
            foreach (Source s in sources)
                Log.Write(string.Format("Kaynak: {0:0} KB/sn, {1:0.0} MB, tahmini {2} sn — {3}",
                    s.Speed / 1024, s.Size / 1048576.0, s.Eta > 1e9 ? "?" : ((int)s.Eta).ToString(), s.Url));

            bool sevenZipOk = File.Exists(TarPath);
            Exception last = null;
            foreach (Source s in sources)
            {
                if (s.SevenZip && !sevenZipOk) continue;
                string file = Path.Combine(Paths.Runtime, fileName + (s.SevenZip ? ".7z" : ".zip"));
                try
                {
                    Downloader.Fetch(s, file, label + " indiriliyor…", progress);
                    progress(label + " hazırlanıyor…", 0, 0);
                    try { extract(s, file); }
                    catch (Exception)
                    {
                        if (s.SevenZip) sevenZipOk = false; // bu Windows 7z açamıyor: zip kaynaklarına dön
                        throw;
                    }
                    File.Delete(file);
                    return;
                }
                catch (Exception ex)
                {
                    last = ex;
                    Log.Write("Kaynak başarısız (" + s.Url + "): " + ex.Message);
                    try { File.Delete(file); } catch (Exception) { }
                }
            }
            throw new IOException(label + " indirilemedi." + Environment.NewLine + (last != null ? last.Message : ""), last);
        }

        static string TarPath
        {
            get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "tar.exe"); }
        }

        // 7z arşivleri Windows'un kendi tar.exe'si (libarchive) ile açılır; zip'e göre 3 kat küçük indirme sağlar.
        static void Extract7z(string archive, string destDir, string[] innerPaths)
        {
            string temp = Path.Combine(Paths.Runtime, "extract.tmp");
            if (Directory.Exists(temp)) Directory.Delete(temp, true);
            Directory.CreateDirectory(temp);
            try
            {
                StringBuilder args = new StringBuilder("-xf \"" + archive + "\" -C \"" + temp + "\"");
                foreach (string inner in innerPaths) args.Append(" \"" + inner + "\"");

                int exitCode = -1;
                Exception error = null;
                Thread runner = new Thread(delegate()
                {
                    try
                    {
                        ProcessStartInfo psi = new ProcessStartInfo(TarPath, args.ToString());
                        psi.UseShellExecute = false;
                        psi.CreateNoWindow = true;
                        using (Process p = Process.Start(psi))
                        {
                            if (!p.WaitForExit(180000)) { try { p.Kill(); } catch (Exception) { } return; }
                            exitCode = p.ExitCode;
                        }
                    }
                    catch (Exception ex) { error = ex; }
                });
                runner.IsBackground = true;
                runner.Start();
                if (!runner.Join(200000) || error != null || exitCode != 0)
                    throw new InvalidDataException("7z arşivi açılamadı (tar çıkış kodu " + exitCode + ").");

                foreach (string inner in innerPaths)
                {
                    string from = Path.Combine(temp, inner.Replace('/', Path.DirectorySeparatorChar));
                    if (!File.Exists(from)) throw new InvalidDataException("Arşivde beklenen dosya yok: " + inner);
                    string final = Path.Combine(destDir, Path.GetFileName(from));
                    if (File.Exists(final)) File.Delete(final);
                    File.Move(from, final);
                }
            }
            finally
            {
                try { Directory.Delete(temp, true); } catch (Exception) { }
            }
        }

        static void ExtractMatching(string zipPath, string destDir, Regex pattern, int expected)
        {
            int count = 0;
            using (FileStream fs = File.OpenRead(zipPath))
            using (ZipArchive archive = new ZipArchive(fs, ZipArchiveMode.Read))
            {
                foreach (ZipArchiveEntry entry in archive.Entries)
                {
                    string name = entry.FullName.Replace('\\', '/');
                    if (!pattern.IsMatch(name)) continue;

                    // Yarım kalan bir dosya "kurulu" sayılmasın diye önce geçici ada yazılır.
                    string final = Path.Combine(destDir, Path.GetFileName(name));
                    string temp = final + ".tmp";
                    using (Stream source = entry.Open())
                    using (FileStream target = File.Create(temp))
                        source.CopyTo(target);
                    if (File.Exists(final)) File.Delete(final);
                    File.Move(temp, final);
                    count++;
                }
            }
            if (count != expected)
                throw new InvalidDataException("Arşivde beklenen dosyalar bulunamadı: " + Path.GetFileName(zipPath));
        }
    }

    class SetupForm : Form
    {
        readonly Label status = new Label();
        readonly Label detail = new Label();
        readonly ProgressBar bar = new ProgressBar();
        readonly Button cancelButton = new Button();

        public event EventHandler Cancelled;

        public SetupForm(Icon icon)
        {
            SuspendLayout();
            AutoScaleDimensions = new SizeF(96F, 96F);
            AutoScaleMode = AutoScaleMode.Dpi;
            Text = Config.AppTitle;
            Icon = icon;
            Font = new Font("Segoe UI", 9F);
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(440, 136);

            status.SetBounds(16, 16, 408, 20);
            status.AutoEllipsis = true;
            bar.SetBounds(16, 44, 408, 18);
            bar.Maximum = 1000;
            detail.SetBounds(16, 70, 408, 20);
            detail.ForeColor = SystemColors.GrayText;
            cancelButton.Text = "İptal";
            cancelButton.SetBounds(336, 98, 88, 26);
            cancelButton.Click += delegate { Close(); };

            Controls.Add(status);
            Controls.Add(bar);
            Controls.Add(detail);
            Controls.Add(cancelButton);
            ResumeLayout(false);
        }

        public void SetProgress(string text, long done, long total)
        {
            status.Text = text;
            if (total > 0)
            {
                bar.Style = ProgressBarStyle.Continuous;
                bar.Value = (int)Math.Max(0, Math.Min(1000, done * 1000 / total));
                detail.Text = string.Format("{0:0.0} / {1:0.0} MB — yalnızca ilk çalıştırmada indirilir",
                    done / 1048576.0, total / 1048576.0);
            }
            else
            {
                bar.Style = ProgressBarStyle.Marquee;
                detail.Text = "";
            }
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            base.OnFormClosing(e);
            if (e.CloseReason == CloseReason.UserClosing && Cancelled != null) Cancelled(this, EventArgs.Empty);
        }
    }

    class LauncherContext : ApplicationContext
    {
        readonly bool noBrowser;
        readonly Icon appIcon;
        readonly SetupForm form;
        readonly NotifyIcon tray;
        readonly ToolStripMenuItem openItem;
        readonly ManualResetEvent readyEvent = new ManualResetEvent(false);
        readonly ManualResetEvent exitedEvent = new ManualResetEvent(false);
        readonly EventWaitHandle quitEvent;

        Process server;
        IntPtr job = IntPtr.Zero;
        volatile int port;
        volatile bool exiting;

        public LauncherContext(bool noBrowser, EventWaitHandle quitEvent)
        {
            this.noBrowser = noBrowser;
            this.quitEvent = quitEvent;

            appIcon = LoadIcon();
            form = new SetupForm(appIcon);
            form.Cancelled += delegate { ExitApp(); };
            IntPtr handle = form.Handle; // BeginInvoke için pencere tutamacı (pencere gösterilmez)

            openItem = new ToolStripMenuItem("Oynatıcıyı aç");
            openItem.Font = new Font(openItem.Font, FontStyle.Bold);
            openItem.Enabled = false;
            openItem.Click += delegate { OpenBrowser(); };
            ToolStripMenuItem logItem = new ToolStripMenuItem("Günlüğü göster");
            logItem.Click += delegate { ShowLog(); };
            ToolStripMenuItem exitItem = new ToolStripMenuItem("Çıkış");
            exitItem.Click += delegate { ExitApp(); };

            ContextMenuStrip menu = new ContextMenuStrip();
            menu.Items.Add(openItem);
            menu.Items.Add(logItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(exitItem);

            tray = new NotifyIcon();
            tray.Icon = new Icon(appIcon, SystemInformation.SmallIconSize);
            tray.Text = Config.AppTitle + " — başlatılıyor…";
            tray.ContextMenuStrip = menu;
            tray.MouseClick += delegate(object s, MouseEventArgs e)
            {
                if (e.Button == MouseButtons.Left) OpenBrowser();
            };
            tray.Visible = true;

            Thread worker = new Thread(Bootstrap);
            worker.IsBackground = true;
            worker.Start();

            Thread quitWatcher = new Thread(delegate()
            {
                quitEvent.WaitOne();
                Ui(delegate { ExitApp(); });
            });
            quitWatcher.IsBackground = true;
            quitWatcher.Start();
        }

        static Icon LoadIcon()
        {
            using (Stream res = Assembly.GetExecutingAssembly().GetManifestResourceStream("icon.ico"))
            {
                return res != null ? new Icon(res) : SystemIcons.Application;
            }
        }

        void Ui(MethodInvoker action)
        {
            try
            {
                if (!form.IsDisposed) form.BeginInvoke(action);
            }
            catch (Exception) { }
        }

        void Report(string status, long done, long total)
        {
            Ui(delegate
            {
                if (exiting) return;
                if (!form.Visible) form.Show();
                form.SetProgress(status, done, total);
            });
        }

        // Arka plan iş parçacığı: dosyaları hazırla, eksikleri indir, sunucuyu başlat.
        void Bootstrap()
        {
            try
            {
                Log.Write("Başlatıcı çalışıyor. Ana klasör: " + Paths.Home);
                AppFiles.EnsureInstalled();
                Updater.TryUpdate();

                bool force = Environment.GetEnvironmentVariable("IPTVPLAYER_FORCE_DOWNLOAD") == "1";

                string node = Runtime.FindNode(force);
                if (node == null) node = Runtime.InstallNode(Report);

                string ffmpegDir = Runtime.FindFfmpegDir(force);
                if (ffmpegDir == null) ffmpegDir = Runtime.InstallFfmpeg(Report);

                Ui(delegate { if (form.Visible) form.SetProgress("Sunucu başlatılıyor…", 0, 0); });

                // Süreç ayrı iş parçacığında açılır: Windows süreci açmayı bekletirse (güvenlik yazılımı)
                // başlatıcı sonsuza dek "başlatılıyor" durumunda kalmak yerine hata gösterir.
                Exception startError = null;
                ManualResetEvent started = new ManualResetEvent(false);
                Thread starter = new Thread(delegate()
                {
                    try { StartServer(node, ffmpegDir); }
                    catch (Exception ex) { startError = ex; }
                    finally { started.Set(); }
                });
                starter.IsBackground = true;
                starter.Start();
                if (!started.WaitOne(45000))
                    throw new Exception("Windows sunucu sürecini açmadı. Güvenlik yazılımı yeni programı inceliyor olabilir; biraz bekleyip yeniden deneyin.");
                if (startError != null) throw startError;

                int signalled = WaitHandle.WaitAny(new WaitHandle[] { readyEvent, exitedEvent }, Config.ServerStartTimeoutMs);
                if (signalled == 1) throw new Exception("Sunucu başlatılamadı." + Environment.NewLine + Environment.NewLine + Log.Tail());
                if (signalled != 0) throw new Exception("Sunucu zamanında yanıt vermedi.");

                Ui(delegate { OnReady(); });
            }
            catch (Exception ex)
            {
                if (exiting) return;
                Log.Write("HATA: " + ex);
                string message = ex.Message;
                Ui(delegate { Fail(message); });
            }
        }

        void StartServer(string node, string ffmpegDir)
        {
            Log.Write("Sunucu başlatılıyor: " + node + (ffmpegDir.Length > 0 ? " (ffmpeg: " + ffmpegDir + ")" : " (ffmpeg: sistem)"));

            ProcessStartInfo psi = new ProcessStartInfo(node, "server.js");
            psi.WorkingDirectory = Paths.App;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.RedirectStandardInput = true; // başlatıcının kendi stdin'i miras kalmasın
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            psi.StandardOutputEncoding = Encoding.UTF8;
            psi.StandardErrorEncoding = Encoding.UTF8;
            if (ffmpegDir.Length > 0)
                psi.EnvironmentVariables["PATH"] = ffmpegDir + ";" + psi.EnvironmentVariables["PATH"];
            Directory.CreateDirectory(Paths.Data);
            psi.EnvironmentVariables["IPTV_DATA_DIR"] = Paths.Data;

            Process p = new Process();
            p.StartInfo = psi;
            p.EnableRaisingEvents = true;
            p.OutputDataReceived += delegate(object s, DataReceivedEventArgs e) { OnServerLine(e.Data); };
            p.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e) { OnServerLine(e.Data); };
            p.Exited += delegate { OnServerExited(); };

            job = Native.CreateKillOnCloseJob();
            p.Start();
            server = p;
            if (!Native.Assign(job, p)) Log.Write("Uyarı: süreç job nesnesine bağlanamadı.");
            try { p.StandardInput.Close(); } catch (Exception) { }
            p.BeginOutputReadLine();
            p.BeginErrorReadLine();
        }

        void OnServerLine(string line)
        {
            if (line == null) return;
            // Günlük destek için paylaşılabilir; M3U adresindeki hesap bilgisi gizlenir.
            Log.Write("[sunucu] " + Regex.Replace(line, @"(username|password)=[^&\s]+", "$1=***", RegexOptions.IgnoreCase));
            if (port != 0) return;

            Match m = Regex.Match(line, @"http://localhost:(\d+)");
            if (!m.Success) return;
            port = int.Parse(m.Groups[1].Value);
            try { File.WriteAllText(Paths.PortFile, port.ToString()); } catch (Exception) { }
            readyEvent.Set();
        }

        void OnServerExited()
        {
            Log.Write("Sunucu süreci sona erdi.");
            exitedEvent.Set();
            if (port != 0 && !exiting)
                Ui(delegate { Fail("Sunucu beklenmedik şekilde durdu."); });
        }

        void OnReady()
        {
            if (exiting) return;
            form.Hide();
            openItem.Enabled = true;
            tray.Text = Config.AppTitle + " (sürüm " + AppFiles.InstalledBuild() + ") — localhost:" + port;
            OpenBrowser();

            if (!File.Exists(Paths.HintFile))
            {
                try { File.WriteAllText(Paths.HintFile, ""); } catch (Exception) { }
                tray.ShowBalloonTip(6000, Config.AppTitle + " çalışıyor",
                    "Kapatmak için saat yanındaki simgeye sağ tıklayıp Çıkış'ı seçin.", ToolTipIcon.Info);
            }
        }

        void OpenBrowser()
        {
            if (port == 0 || noBrowser) return;
            Program.OpenUrl(port);
        }

        void ShowLog()
        {
            try { Process.Start("notepad.exe", "\"" + Paths.LogFile + "\""); } catch (Exception) { }
        }

        void Fail(string message)
        {
            if (exiting) return;
            form.Hide();
            MessageBox.Show(message + Environment.NewLine + Environment.NewLine + "Günlük: " + Paths.LogFile,
                Config.AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Error);
            ExitApp();
        }

        void ExitApp()
        {
            if (exiting) return;
            exiting = true;
            try { tray.Visible = false; tray.Dispose(); } catch (Exception) { }
            try { if (job != IntPtr.Zero) Native.TerminateJobObject(job, 0); } catch (Exception) { }
            try { if (server != null && !server.HasExited) server.Kill(); } catch (Exception) { }
            try { File.Delete(Paths.PortFile); } catch (Exception) { }
            ExitThread();
        }
    }

    static class Program
    {
        public static void OpenUrl(int port)
        {
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo("http://localhost:" + port);
                psi.UseShellExecute = true;
                Process.Start(psi);
            }
            catch (Exception ex) { Log.Write("Tarayıcı açılamadı: " + ex.Message); }
        }

        [STAThread]
        static int Main(string[] args)
        {
            bool noBrowser = Array.IndexOf(args, "--no-browser") >= 0;
            bool quit = Array.IndexOf(args, "--quit") >= 0;

            try { Native.SetProcessDPIAware(); } catch (Exception) { }
            try { ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072; } catch (Exception) { } // TLS 1.2
            ServicePointManager.DefaultConnectionLimit = 32; // çok bağlantılı indirme için (varsayılan: sunucu başına 2)

            // Veri klasörü başına tek kopya.
            string id = "IPTVPlayerLauncher_" + Util.Sha256Hex(Encoding.UTF8.GetBytes(Paths.Home.ToLowerInvariant())).Substring(0, 16);
            bool created;
            using (Mutex mutex = new Mutex(true, id, out created))
            {
                if (!created)
                {
                    if (quit) SignalQuit(id + "_quit");
                    else if (!noBrowser) OpenRunningInstance();
                    return 0;
                }
                if (quit) return 0;

                Directory.CreateDirectory(Paths.Home);
                try { File.Delete(Paths.PortFile); } catch (Exception) { }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                using (EventWaitHandle quitEvent = new EventWaitHandle(false, EventResetMode.AutoReset, id + "_quit"))
                {
                    Application.Run(new LauncherContext(noBrowser, quitEvent));
                }
                GC.KeepAlive(mutex);
            }
            return 0;
        }

        // Zaten çalışıyorsa ikinci kez başlatmak yerine tarayıcıyı açar.
        static void OpenRunningInstance()
        {
            try
            {
                int port;
                if (File.Exists(Paths.PortFile) && int.TryParse(File.ReadAllText(Paths.PortFile).Trim(), out port))
                    OpenUrl(port);
            }
            catch (Exception) { }
        }

        static void SignalQuit(string name)
        {
            try
            {
                using (EventWaitHandle handle = EventWaitHandle.OpenExisting(name)) handle.Set();
            }
            catch (Exception) { }
        }
    }
}
