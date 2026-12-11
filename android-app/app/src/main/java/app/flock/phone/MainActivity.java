package app.flock.phone;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.res.AssetManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.Environment;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebChromeClient;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

public class MainActivity extends Activity {

  static {
    try { System.loadLibrary("c++_shared"); } catch (UnsatisfiedLinkError ignored) {}
    System.loadLibrary("native-lib");
    System.loadLibrary("node");
  }

  public static boolean _startedNodeAlready = false;

  private WebView web;
  private long pendingDownloadId = -1;
  private String pendingUpdateUrl = null;
  private String pendingUpdateVersion = null;
  private BroadcastReceiver downloadReceiver;

  private static final String PREFS = "NODEJS_MOBILE_PREFS";
  private static final String KEY_RELEASE_UPDATED = "installed_release_updated";
  private static final String RELEASE_URL = "https://api.github.com/repos/syedibraheemshah26-lgtm/flock/releases/tags/phone-app";
  private static final String APK_NAME = "Flock-phone.apk";

  @Override
  protected void onCreate(Bundle saved) {
    super.onCreate(saved);
    web = new WebView(this);
    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(true);
    s.setDomStorageEnabled(true);
    s.setDatabaseEnabled(true);
    s.setUseWideViewPort(true);
    s.setLoadWithOverviewMode(true);
    s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
    web.setWebViewClient(new WebViewClient());
    web.setWebChromeClient(new WebChromeClient());
    web.addJavascriptInterface(new WebBridge(), "FlockNative");
    setContentView(web);

    if (!_startedNodeAlready) {
      _startedNodeAlready = true;
      new Thread(() -> {
        String filesDir = getApplicationContext().getFilesDir().getAbsolutePath();
        String nodeDir = filesDir + "/nodejs-project";
        if (wasAPKUpdated()) {
          File ref = new File(nodeDir);
          if (ref.exists()) deleteFolderRecursively(ref);
          copyAssetFolder(getApplicationContext().getAssets(), "nodejs-project", nodeDir);
          saveLastUpdateTime();
        }
        startNodeWithArguments(new String[]{"node", nodeDir + "/main.js", filesDir});
      }).start();
    }

    // Wait for the local server, then show it.
    new Thread(() -> {
      for (int i = 0; i < 120; i++) {
        try {
          java.net.HttpURLConnection c = (java.net.HttpURLConnection) new java.net.URL("http://127.0.0.1:3000/").openConnection();
          c.setConnectTimeout(500);
          c.connect();
          int code = c.getResponseCode();
          c.disconnect();
          if (code >= 200) break;
        } catch (Exception e) {
          try { Thread.sleep(500); } catch (InterruptedException ignored) {}
        }
      }
      runOnUiThread(() -> web.loadUrl("http://127.0.0.1:3000/"));
    }).start();

    registerDownloadReceiver();
    new Thread(this::checkForUpdate).start();
  }

  @Override
  protected void onDestroy() {
    super.onDestroy();
    if (downloadReceiver != null) {
      try { unregisterReceiver(downloadReceiver); } catch (Exception ignored) {}
    }
  }

  private native int startNodeWithArguments(String[] args);

  // ---- in-app update ----
  public class WebBridge {
    @JavascriptInterface
    public void checkForUpdates() {
      new Thread(MainActivity.this::checkForUpdate).start();
    }

    @JavascriptInterface
    public String getPendingUpdate() {
      if (pendingUpdateUrl == null) return "";
      try {
        JSONObject o = new JSONObject();
        o.put("url", pendingUpdateUrl);
        o.put("version", pendingUpdateVersion == null ? "" : pendingUpdateVersion);
        return o.toString();
      } catch (Exception e) { return ""; }
    }

    @JavascriptInterface
    public void startUpdate(String url) {
      if (url == null || url.isEmpty()) url = pendingUpdateUrl;
      if (url == null || url.isEmpty()) return;
      final String fUrl = url;
      final String fUpdated = pendingUpdateVersion == null ? "" : pendingUpdateVersion;
      runOnUiThread(() -> startDownload(fUrl, fUpdated));
    }

    @JavascriptInterface
    public int getUpdateProgress() {
      if (pendingDownloadId == -1) return -1;
      try {
        DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
        DownloadManager.Query q = new DownloadManager.Query().setFilterById(pendingDownloadId);
        android.database.Cursor cur = dm.query(q);
        int pct = -1;
        if (cur != null && cur.moveToFirst()) {
          int status = cur.getInt(cur.getColumnIndex(DownloadManager.COLUMN_STATUS));
          if (status == DownloadManager.STATUS_SUCCESSFUL) pct = 100;
          else if (status == DownloadManager.STATUS_FAILED) pct = -2;
          else {
            long total = cur.getLong(cur.getColumnIndex(DownloadManager.COLUMN_TOTAL_SIZE_BYTES));
            long sofar = cur.getLong(cur.getColumnIndex(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR));
            if (total > 0) pct = (int) (sofar * 100 / total);
            else pct = 0;
          }
        }
        if (cur != null) cur.close();
        return pct;
      } catch (Exception e) { return -1; }
    }
  }

  private void checkForUpdate() {
    try {
      java.net.HttpURLConnection c = (java.net.HttpURLConnection) new java.net.URL(RELEASE_URL).openConnection();
      c.setRequestProperty("Accept", "application/vnd.github+json");
      c.setConnectTimeout(10000);
      c.setReadTimeout(10000);
      c.connect();
      if (c.getResponseCode() != 200) { c.disconnect(); return; }
      StringBuilder sb = new StringBuilder();
      java.io.BufferedReader br = new java.io.BufferedReader(new java.io.InputStreamReader(c.getInputStream()));
      String line;
      while ((line = br.readLine()) != null) sb.append(line);
      br.close();
      c.disconnect();
      JSONObject rel = new JSONObject(sb.toString());
      JSONArray assets = rel.getJSONArray("assets");
      String url = null;
      String updated = rel.optString("published_at", "");
      for (int i = 0; i < assets.length(); i++) {
        JSONObject a = assets.getJSONObject(i);
        if (APK_NAME.equals(a.optString("name"))) {
          url = a.optString("browser_download_url");
          updated = a.optString("updated_at", updated);
          break;
        }
      }
      if (url == null) return;
      SharedPreferences prefs = getSharedPreferences(PREFS, Context.MODE_PRIVATE);
      String installed = prefs.getString(KEY_RELEASE_UPDATED, "");
      if (!updated.isEmpty() && !updated.equals(installed)) {
        pendingUpdateUrl = url;
        pendingUpdateVersion = updated;
        final String fUrl = url;
        final String fUpdated = updated;
        runOnUiThread(() -> {
          try {
            web.evaluateJavascript("window.dispatchEvent(new CustomEvent('flock-update', {detail:{url:" + JSONObject.quote(fUrl) + ",version:" + JSONObject.quote(fUpdated) + "}}))", null);
          } catch (Exception ignored) {}
        });
      }
    } catch (Exception e) {
      e.printStackTrace();
    }
  }

  private void showUpdateDialog(final String url, final String updated) {
    new AlertDialog.Builder(this)
      .setTitle("Update available")
      .setMessage("A new version of Flock is ready. Update now? The app will restart after install.")
      .setPositiveButton("Update", (d, w) -> startDownload(url, updated))
      .setNegativeButton("Later", null)
      .setCancelable(true)
      .show();
  }

  private void startDownload(String url, String updated) {
    try {
      DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
      req.setTitle("Flock update");
      req.setDescription("Downloading new version");
      req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE);
      req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, APK_NAME);
      DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
      pendingDownloadId = dm.enqueue(req);
      SharedPreferences prefs = getSharedPreferences(PREFS, Context.MODE_PRIVATE);
      // remember target updated string after successful install is handled in receiver
      prefs.edit().putString("pending_release_updated", updated).apply();
    } catch (Exception e) {
      e.printStackTrace();
    }
  }

  private void registerDownloadReceiver() {
    downloadReceiver = new BroadcastReceiver() {
      @Override
      public void onReceive(Context context, Intent intent) {
        long id = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1);
        if (id != pendingDownloadId) return;
        DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
        DownloadManager.Query q = new DownloadManager.Query().setFilterById(id);
        android.database.Cursor cur = dm.query(q);
        if (cur != null && cur.moveToFirst()) {
          int status = cur.getInt(cur.getColumnIndex(DownloadManager.COLUMN_STATUS));
          if (status == DownloadManager.STATUS_SUCCESSFUL) {
            Uri uri = dm.getUriForDownloadedFile(id);
            SharedPreferences prefs = getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            String updated = prefs.getString("pending_release_updated", "");
            if (!updated.isEmpty()) prefs.edit().putString(KEY_RELEASE_UPDATED, updated).apply();
            Intent install = new Intent(Intent.ACTION_VIEW);
            install.setDataAndType(uri, "application/vnd.android.package-archive");
            install.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            install.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivity(install);
          }
          cur.close();
        }
        pendingDownloadId = -1;
      }
    };
    registerReceiver(downloadReceiver, new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE));
  }

  // ---- existing helpers ----
  private boolean wasAPKUpdated() {
    android.content.SharedPreferences prefs = getApplicationContext().getSharedPreferences("NODEJS_MOBILE_PREFS", Context.MODE_PRIVATE);
    long previous = prefs.getLong("NODEJS_MOBILE_APK_LastUpdateTime", 0);
    long last = 1;
    try {
      android.content.pm.PackageInfo pi = getApplicationContext().getPackageManager().getPackageInfo(getApplicationContext().getPackageName(), 0);
      last = pi.lastUpdateTime;
    } catch (android.content.pm.PackageManager.NameNotFoundException e) { e.printStackTrace(); }
    return last != previous;
  }

  private void saveLastUpdateTime() {
    long last = 1;
    try {
      android.content.pm.PackageInfo pi = getApplicationContext().getPackageManager().getPackageInfo(getApplicationContext().getPackageName(), 0);
      last = pi.lastUpdateTime;
    } catch (android.content.pm.PackageManager.NameNotFoundException e) { e.printStackTrace(); }
    android.content.SharedPreferences prefs = getApplicationContext().getSharedPreferences("NODEJS_MOBILE_PREFS", Context.MODE_PRIVATE);
    prefs.edit().putLong("NODEJS_MOBILE_APK_LastUpdateTime", last).commit();
  }

  private static boolean deleteFolderRecursively(File file) {
    try {
      boolean res = true;
      File[] children = file.listFiles();
      if (children != null) for (File child : children) {
        if (child.isDirectory()) res &= deleteFolderRecursively(child);
        else res &= child.delete();
      }
      res &= file.delete();
      return res;
    } catch (Exception e) { e.printStackTrace(); return false; }
  }

  private static boolean copyAssetFolder(AssetManager am, String from, String to) {
    try {
      String[] files = am.list(from);
      boolean res = true;
      if (files == null || files.length == 0) {
        res &= copyAsset(am, from, to);
      } else {
        new File(to).mkdirs();
        for (String f : files) res &= copyAssetFolder(am, from + "/" + f, to + "/" + f);
      }
      return res;
    } catch (Exception e) { e.printStackTrace(); return false; }
  }

  private static boolean copyAsset(AssetManager am, String from, String to) {
    InputStream in = null; OutputStream out = null;
    try {
      in = am.open(from);
      new File(to).createNewFile();
      out = new FileOutputStream(to);
      copyFile(in, out);
      in.close(); in = null;
      out.flush(); out.close(); out = null;
      return true;
    } catch (Exception e) { e.printStackTrace(); return false; }
  }

  private static void copyFile(InputStream in, OutputStream out) throws IOException {
    byte[] buffer = new byte[1024];
    int read;
    while ((read = in.read(buffer)) != -1) out.write(buffer, 0, read);
  }
}
