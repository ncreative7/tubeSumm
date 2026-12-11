using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

internal static class Setup {
    const string Host = "org.tubesumm.updater";
    const string Product = "tubeSumm: 유튜브 핵심 요약";
    const string Api = "https://api.github.com/repos/ncreative7/tubeSumm/releases/latest";
    const string Releases = "https://github.com/ncreative7/tubeSumm/releases/download/";
    const int MaxZip = 32 * 1024 * 1024;
    static readonly string Root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"tubeSumm\Windows");
    static readonly string Extension = Path.Combine(Root, "extension");
    static readonly string Exe = Path.Combine(Root, "tubeSumm.exe");
    static readonly string HostFile = Path.Combine(Root, "native-host.json");
    static readonly string Stage = Path.Combine(Root, "staging"), Previous = Path.Combine(Root, "previous");
    static readonly string[] Browsers = { @"Software\Google\Chrome", @"Software\Microsoft\Edge" };
    const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\tubeSumm.Windows";
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);

    static string Origin() {
        byte[] hash;
        using (var sha = SHA256.Create()) hash = sha.ComputeHash(Encoding.Unicode.GetBytes(Extension));
        return "chrome-extension://" + String.Concat(hash.Take(16).Select(b =>
            ((char)('a' + (b >> 4))).ToString() + (char)('a' + (b & 15)))) + "/";
    }
    static Dictionary<string,object> ObjectOf(string text) { return Json.Deserialize<Dictionary<string,object>>(text); }
    static void Require(bool check, string error) { if (!check) throw new InvalidDataException(error); }
    static void NoLinks(string path) {
        for (var dir = new DirectoryInfo(path); dir != null; dir = dir.Parent) {
            if (dir.Exists) Require((dir.Attributes & FileAttributes.ReparsePoint) == 0, "연결된 경로에는 설치할 수 없습니다.");
        }
    }
    static void CheckTree(string dir) {
        NoLinks(dir);
        foreach (var p in Directory.GetFileSystemEntries(dir)) {
            var a = File.GetAttributes(p);
            Require((a & FileAttributes.ReparsePoint) == 0, "설치 폴더에 외부 연결이 있습니다.");
            if ((a & FileAttributes.Directory) != 0) CheckTree(p);
        }
    }
    static void RemoveOwned(string dir) {
        Require(dir == Stage || dir == Previous || dir == Extension, "잘못된 설치 경로입니다.");
        if (Directory.Exists(dir)) { CheckTree(dir); Directory.Delete(dir, true); }
    }
    static void Recover() {
        if (!Directory.Exists(Extension) && Directory.Exists(Previous)) Directory.Move(Previous, Extension);
        RemoveOwned(Previous);
        RemoveOwned(Stage);
    }
    static Version Installed() {
        return new Version((string)ObjectOf(File.ReadAllText(Path.Combine(Extension, "manifest.json")))["version"]);
    }
    static Version Bundled() {
        using (var r = new StreamReader(Assembly.GetExecutingAssembly().GetManifestResourceStream("version.txt"))) return new Version(r.ReadToEnd());
    }
    static void InstallBundle(Version version) {
        using (var input = Assembly.GetExecutingAssembly().GetManifestResourceStream("extension.zip"))
        using (var buf = new MemoryStream()) { input.CopyTo(buf); Place(buf.ToArray(), version); }
    }
    static void Place(byte[] data, Version expected) {
        Directory.CreateDirectory(Stage);
        try {
            using (var zip = new ZipArchive(new MemoryStream(data), ZipArchiveMode.Read)) {
                Require(zip.Entries.Count > 0 && zip.Entries.Count <= 512, "설치 파일 수가 올바르지 않습니다.");
                long total = 0;
                foreach (var entry in zip.Entries) {
                    var parts = entry.FullName.Replace('\\','/').Split('/');
                    Require(parts.All(s => Regex.IsMatch(s, @"^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$") && !s.EndsWith(".") &&
                        !Regex.IsMatch(s, @"^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(\.|$)", RegexOptions.IgnoreCase)), "잘못된 ZIP 경로입니다.");
                    total += entry.Length;
                    Require(total <= MaxZip * 3L, "압축 해제 크기가 너무 큽니다.");
                    string file = Path.Combine(Stage, Path.Combine(parts));
                    Directory.CreateDirectory(Path.GetDirectoryName(file));
                    using (var input = entry.Open()) using (var output = new FileStream(file, FileMode.CreateNew)) input.CopyTo(output);
                }
            }
            string path = Path.Combine(Stage, "manifest.json");
            var m = ObjectOf(File.ReadAllText(path));
            var version = new Version((string)m["version"]);
            Require(Product == (string)m["name"] && (int)m["manifest_version"] == 3 &&
                (expected == null || version == expected) && File.Exists(Path.Combine(Stage,"windows-channel.json")) &&
                (int)ObjectOf(File.ReadAllText(Path.Combine(Stage,"windows-channel.json")))["protocol"] == 1, "Windows 업데이트를 지원하는 tubeSumm 패키지가 아닙니다.");
            var permissions = ((System.Collections.IEnumerable)m["permissions"]).Cast<string>().ToList();
            if (!permissions.Contains("nativeMessaging")) permissions.Add("nativeMessaging");
            m["permissions"] = permissions; m["version_name"] = version + " (Windows)";
            File.WriteAllText(path, Json.Serialize(m), Utf8);
            if (Directory.Exists(Extension)) {
                if (version <= Installed()) return;
                Directory.Move(Extension, Previous);
            }
            try { Directory.Move(Stage, Extension); }
            catch { if (Directory.Exists(Previous)) Directory.Move(Previous, Extension); throw; }
            RemoveOwned(Previous);
        } finally { RemoveOwned(Stage); }
    }
    static byte[] Fetch(string url, int limit) {
        var req = (HttpWebRequest)WebRequest.Create(url);
        req.UserAgent = "tubeSumm-Windows/1";
        req.Timeout = req.ReadWriteTimeout = Timeout.Infinite;
        using (var res = req.GetResponse()) using (var src = res.GetResponseStream()) using (var dst = new MemoryStream()) {
            Require(res.ResponseUri.Scheme == "https" && res.ContentLength <= limit, "배포 파일을 확인할 수 없습니다.");
            var b = new byte[32768]; int n;
            while ((n = src.Read(b,0,b.Length)) > 0) {
                Require(dst.Length + n <= limit, "배포 파일이 너무 큽니다."); dst.Write(b,0,n);
            }
            return dst.ToArray();
        }
    }
    static void Update() {
        // A newer installed Windows helper can finish an interrupted upgrade even offline.
        var bundled = Bundled();
        if (Installed() < bundled) { InstallBundle(bundled); return; }
        var r = ObjectOf(Utf8.GetString(Fetch(Api, 1024*1024)));
        var tag = (string)r["tag_name"];
        Require(Regex.IsMatch(tag, @"^v\d+\.\d+\.\d+(\.\d+)?$"), "잘못된 릴리스 버전입니다.");
        var v = new Version(tag.Substring(1));
        if (v <= Installed()) return;
        string name = "tubeSumm-" + v + ".zip";
        var assets = ((System.Collections.IEnumerable)r["assets"]).Cast<Dictionary<string,object>>();
        var asset = assets.Single(a => (string)a["name"] == name);
        var bytes = Fetch(Releases + tag + "/" + name, MaxZip);
        using (var sha = SHA256.Create()) Require("sha256:" + BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-","").ToLowerInvariant()
            == (string)asset["digest"], "공개 릴리스와 다운로드 파일의 SHA-256이 다릅니다.");
        Place(bytes, v);
    }
    static void Install() {
        if (Directory.Exists(Root) && Directory.EnumerateFileSystemEntries(Root).Any())
            Require(File.Exists(HostFile) && File.Exists(Exe), "기존 폴더의 소유자를 확인할 수 없습니다.");
        Directory.CreateDirectory(Root); CheckTree(Root);
        Recover();
        // Keep an active extension intact. Its next startup/alarm/manual check
        // installs the bundled release through the same updater and reloads it.
        if (!Directory.Exists(Extension)) InstallBundle(Bundled());
        else Require(Bundled() >= Installed(), "설치된 확장보다 이전 버전의 설치 프로그램입니다.");
        string self = Assembly.GetExecutingAssembly().Location;
        if (!String.Equals(self, Exe, StringComparison.OrdinalIgnoreCase)) File.Copy(self, Exe, true);
        File.WriteAllText(HostFile, Json.Serialize(new { name=Host, description="tubeSumm Windows 업데이트", path=Exe, type="stdio", allowed_origins=new[]{Origin()} }), Utf8);
        foreach (var browser in Browsers) using (var k = Registry.CurrentUser.CreateSubKey(browser + @"\NativeMessagingHosts\" + Host)) k.SetValue("",HostFile);
        using (var k = Registry.CurrentUser.CreateSubKey(UninstallKey)) {
            k.SetValue("DisplayName","tubeSumm Windows 업데이트"); k.SetValue("UninstallString","\""+Exe+"\" --uninstall");
        }
    }
    static void Uninstall() {
        Require(File.Exists(HostFile) && File.Exists(Exe) &&
            (string)ObjectOf(File.ReadAllText(HostFile))["path"] == Exe, "tubeSumm 설치 폴더를 확인할 수 없습니다.");
        CheckTree(Root);
        foreach (var browser in Browsers) {
            string key = browser + @"\NativeMessagingHosts\" + Host;
            if ((string)Registry.GetValue(@"HKEY_CURRENT_USER\"+key,"",null) == HostFile) Registry.CurrentUser.DeleteSubKey(key,false);
        }
        Registry.CurrentUser.DeleteSubKey(UninstallKey,false);
        Recover(); RemoveOwned(Extension); File.Delete(HostFile);
        // Windows locks the running image. Let the copy in TEMP finish removing it.
        for (int attempt = 0; ; attempt++) {
            try { File.Delete(Exe); break; }
            catch (IOException) { if (attempt >= 20) throw; Thread.Sleep(100); }
        }
        if (!Directory.EnumerateFileSystemEntries(Root).Any()) Directory.Delete(Root);
    }
    static void Message(object result) {
        var bytes = Utf8.GetBytes(Json.Serialize(result));
        using (var w = new BinaryWriter(Console.OpenStandardOutput())) { w.Write(bytes.Length); w.Write(bytes); }
    }
    [STAThread] static int Main(string[] args) {
        bool native = args.Length > 0 && args[0].StartsWith("chrome-extension://",StringComparison.Ordinal);
        try {
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
            if (native) {
                Require(args[0] == Origin(), "등록되지 않은 확장입니다.");
                using (var reader = new BinaryReader(Console.OpenStandardInput())) {
                    var n = reader.ReadInt32(); Require(n > 0 && n <= 128, "잘못된 요청입니다.");
                    var b = reader.ReadBytes(n); Require(b.Length == n && (string)ObjectOf(Utf8.GetString(b))["action"] == "update", "지원하지 않는 요청입니다.");
                }
            } else if (args.Length == 0 && MessageBox.Show("현재 사용자에게 tubeSumm을 설치합니다. 브라우저가 시작될 때와 12시간마다 Windows 업데이트 프로그램이 공식 GitHub 릴리스를 확인합니다. 계속할까요?", "tubeSumm 설치",MessageBoxButtons.YesNo) != DialogResult.Yes) return 0;
            using (var mutex = new Mutex(false, @"Local\tubeSumm.Windows.Install")) {
                try { Require(mutex.WaitOne(60000), "다른 업데이트가 진행 중입니다."); } catch (AbandonedMutexException) { }
                try {
                    NoLinks(Root);
                    if (native) { CheckTree(Root); Recover(); Update(); Message(new {ok=true,version=Installed().ToString()}); }
                    else if (args.Length == 1 && args[0] == "--uninstall") {
                        if (MessageBox.Show("Windows 업데이트 프로그램과 설치 파일을 제거할까요? 브라우저에서 tubeSumm 확장도 직접 제거할 수 있습니다.","tubeSumm 제거",MessageBoxButtons.YesNo) == DialogResult.Yes) {
                            var temp = Path.Combine(Path.GetTempPath(), "tubeSumm-remove-"+Guid.NewGuid()+".exe");
                            File.Copy(Exe,temp); Process.Start(temp,"--finish-uninstall");
                        }
                    } else if (args.Length == 1 && args[0] == "--finish-uninstall") { Uninstall(); }
                    else {
                        Require(args.Length == 0 || (args.Length == 1 && args[0] == "--install"), "지원하지 않는 설치 옵션입니다.");
                        Install();
                        if (args.Length == 0) MessageBox.Show("설치했습니다. 처음 한 번 chrome://extensions 또는 edge://extensions에서 개발자 모드를 켜고 [압축해제된 확장 프로그램을 로드]로 다음 폴더를 선택하세요. 이후 업데이트에는 폴더 승인이 필요 없습니다.\n\n"+Extension,"tubeSumm");
                    }
                } finally { mutex.ReleaseMutex(); }
            }
            return 0;
        } catch (Exception e) {
            if (native) Message(new {ok=false,error=e.Message}); else if (args.Length==0 || args[0]!="--install") MessageBox.Show(e.Message,"tubeSumm");
            return 1;
        }
    }
}
